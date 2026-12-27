/**
 * The orchestrator: one address in, one merged JSON document out.
 *
 * The whole point of the service is here — five public APIs from four
 * different levels of government, each with its own shape, auth model and
 * reliability, fanned out concurrently behind a single request budget and
 * merged into something a frontend can render without knowing any of that.
 */
import { hasControlCharacters, normalizeAddress } from './address.ts';
import { cache } from './cache.ts';
import { config } from './config.ts';
import { isValidLatLng, METRO_VANCOUVER_BBOX, withinBBox } from './geo.ts';
import { loadStopIndex } from './gtfs/stopProvider.ts';
import { computePulseScore } from './score.ts';
import { addressQueryFromSlug, slugifyAddress } from './slug.ts';
import { buildBrief } from './brief.ts';
import { addressKey } from './address.ts';
import { loadPlaces, PLACES_META, placesNear } from './places.ts';
import { loadRents, RENTS_META, rentsAt } from './rents.ts';
import { BURNABY_META, SURREY_META } from './sources/arcgis.ts';
import { DRIVEBC_META, fetchRegionalRoadEvents, roadEventsNear } from './sources/drivebc.ts';
import { GEOCODER_META, geocodeAddress, localityAt } from './sources/geocoder.ts';
import { runSource, skippedSource, toPublicMessage } from './sources/base.ts';
import { fetchAlerts, fetchTripUpdates, summariseNearby, TRANSLINK_META } from './sources/translink.ts';
import type { RtFeed } from './gtfs/realtime.ts';
import {
  fetchBuildingIssues,
  fetchBuildingPermits,
  fetchFloodplain,
  fetchPropertyFacts,
  fetchRentalIssues,
  fetchRoadworks,
  fetchServiceRequests,
  VANCOUVER_META,
} from './sources/vancouver.ts';
import type {
  CivicRecord,
  LatLng,
  PropertyFacts,
  PulseResponse,
  ResolvedLocation,
  SourceMeta,
  SourceResult,
  TransitSnapshot,
} from './types.ts';

/** Stands in for the realtime feed when it is unreachable. */
const EMPTY_FEED: RtFeed = { version: null, timestamp: null, entities: [] };

export class BadRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadRequestError';
  }
}

export interface PulseQuery {
  address?: string;
  lat?: number;
  lng?: number;
  radiusM?: number;
  /** `/report/<slug>` deep links resolve through this instead of `address`. */
  slug?: string;
  /**
   * Municipality hint for coordinate queries (map clicks, listing pins). Only
   * honoured when it names a municipality with a registered adapter, so a
   * caller cannot point a query at an arbitrary dataset.
   */
  locality?: string;
}

/** Cache policies, tuned to how fast each feed actually changes. */
const POLICY = {
  realtime: { ttlMs: 20_000, staleMs: 60_000 },
  alerts: { ttlMs: 120_000, staleMs: 300_000 },
  /** Civic datasets refresh daily at best; a rounded key makes them shareable. */
  civic: { ttlMs: 15 * 60_000, staleMs: 60 * 60_000 },
  roads: { ttlMs: 3 * 60_000, staleMs: 15 * 60_000 },
  geocode: { ttlMs: 24 * 60 * 60_000, staleMs: 7 * 24 * 60 * 60_000 },
} as const;

/**
 * Rounds a point to ~100 m so nearby users share a cache entry. This is the
 * single biggest lever on upstream request volume for the civic datasets.
 */
const geoKey = (lat: number, lng: number, radiusM: number): string =>
  `${lat.toFixed(3)},${lng.toFixed(3)},${radiusM}`;

/** The three civic dataset shapes `PulseResponse.civic` exposes; every municipal adapter maps into these. */
export type CivicCategory = 'serviceRequests' | 'permits' | 'rentalIssues';

type CategoryLoader = (centre: LatLng, radiusM: number, signal?: AbortSignal) => Promise<CivicRecord[]>;

export interface LocalityEntry {
  /** Human name used in labels and skip reasons, e.g. "Vancouver". */
  cityLabel: string;
  /** Attribution/licence for this municipality's portal. */
  base: SourceMeta;
  /** Cache-key and source-id prefix, e.g. "van". */
  cachePrefix: string;
  categories: Partial<Record<CivicCategory, CategoryLoader>>;
}

const CATEGORY_SUFFIX: Record<CivicCategory, string> = {
  serviceRequests: '311',
  permits: 'permits',
  rentalIssues: 'rental',
};

const CATEGORY_LABEL: Record<CivicCategory, string> = {
  serviceRequests: '311 service requests',
  permits: 'building permits',
  rentalIssues: 'rental standards',
};

/**
 * One entry per municipality this app has an adapter for. A locality with no
 * entry here, or an entry missing a category, still produces a `skipped`
 * `SourceResult` with a clear reason — never a silent empty array, which
 * reads to a user as "nothing is happening here".
 */
const LOCALITY_REGISTRY: LocalityEntry[] = [
  {
    cityLabel: 'Vancouver',
    base: VANCOUVER_META,
    cachePrefix: 'van',
    categories: {
      serviceRequests: fetchServiceRequests,
      permits: fetchBuildingPermits,
      rentalIssues: fetchRentalIssues,
    },
  },
  {
    cityLabel: 'Surrey',
    base: SURREY_META,
    cachePrefix: 'surrey',
    // Surrey publishes issued permits without coordinates, so they cannot be placed near an address yet.
    categories: {},
  },
  {
    cityLabel: 'Burnaby',
    base: BURNABY_META,
    cachePrefix: 'burnaby',
    // Burnaby has no permit layer in its open-data services.
    categories: {},
  },
];

export function findLocalityEntry(locality: string | null): LocalityEntry | undefined {
  const normalized = locality?.trim().toLowerCase();
  if (!normalized) return undefined;
  return LOCALITY_REGISTRY.find((entry) => entry.cityLabel.toLowerCase() === normalized);
}

function categoryMeta(entry: LocalityEntry | undefined, category: CivicCategory): SourceMeta {
  if (!entry) {
    return { id: `civic.${CATEGORY_SUFFIX[category]}`, label: CATEGORY_LABEL[category], attribution: '', licence: '' };
  }
  return {
    ...entry.base,
    id: `${entry.cachePrefix}.${CATEGORY_SUFFIX[category]}`,
    label: `${entry.cityLabel} ${CATEGORY_LABEL[category]}`,
  };
}

/** Runs a municipal adapter's category through `runSource`, or produces a `skipped` result with a clear reason. */
export function categoryResult(
  entry: LocalityEntry | undefined,
  category: CivicCategory,
  centre: LatLng,
  radiusM: number,
  key: string,
  locality: string | null,
  signal?: AbortSignal,
): Promise<SourceResult<CivicRecord[]>> {
  const meta = categoryMeta(entry, category);
  const loader = entry?.categories[category];
  if (!loader) {
    const reason = entry
      ? `${entry.cityLabel} does not publish mapped ${CATEGORY_LABEL[category]}.`
      : locality
        ? `Not yet wired up for ${locality}.`
        : 'Municipality unknown for this location; only coordinates were provided.';
    return Promise.resolve(skippedSource<CivicRecord[]>(meta, reason));
  }
  return runSource(meta, `${entry!.cachePrefix}:${CATEGORY_SUFFIX[category]}:${key}`, POLICY.civic, () =>
    loader(centre, radiusM, signal),
  );
}

async function resolveLocation(query: PulseQuery, signal?: AbortSignal): Promise<ResolvedLocation> {
  if (isValidLatLng({ lat: query.lat, lng: query.lng })) {
    const point = { lat: query.lat as number, lng: query.lng as number };
    if (!withinBBox(point, METRO_VANCOUVER_BBOX)) {
      throw new BadRequestError('MetroPulse only covers Metro Vancouver right now.');
    }
    const hinted = query.locality ? findLocalityEntry(query.locality) : undefined;
    // Without a hint, ask the geocoder which city the pin is in. Failing that
    // is not fatal: the report still runs, with city datasets skipped.
    const locality =
      hinted?.cityLabel ??
      (await cache
        .resolve(`locality:${point.lat.toFixed(4)},${point.lng.toFixed(4)}`, POLICY.geocode, () => localityAt(point, signal))
        .then((hit) => hit.value)
        .catch(() => null));
    return {
      ...point,
      address: null,
      locality,
      confidence: null,
      source: 'coordinates',
      slug: null,
    };
  }

  // A `/report/<slug>` deep link carries no address of its own — the slug
  // *is* the address, hyphenated. Turn it back into a search string and feed
  // it through the exact same geocoding path as a typed address, so a slug
  // and the address it came from always resolve identically.
  const rawAddress = query.address ?? (query.slug ? addressQueryFromSlug(query.slug) : undefined);
  if (!rawAddress || !rawAddress.trim()) throw new BadRequestError('Provide either an address or lat/lng.');
  if (hasControlCharacters(rawAddress)) throw new BadRequestError('Address contains invalid characters.');

  // Collapse whitespace before it reaches the cache key so "  Main  St " and
  // "Main St" share one entry instead of two upstream geocoder calls.
  const address = normalizeAddress(rawAddress);
  if (!address) throw new BadRequestError('Provide either an address or lat/lng.');
  if (address.length > 200) throw new BadRequestError('That address is too long.');

  // Addresses are re-typed constantly (autocomplete, shared links, refreshes)
  // and the geocoder answer for a given string never changes, so cache hard.
  const hit = await cache.resolve(`geocode:${address.toLowerCase()}`, POLICY.geocode, () =>
    geocodeAddress(address, signal),
  );
  const resolved = hit.value;
  if (!withinBBox(resolved, METRO_VANCOUVER_BBOX)) {
    throw new BadRequestError('That address is outside Metro Vancouver.');
  }
  // Slugify the *canonical* geocoder address, not whatever the caller typed,
  // so "555 w hastings st" and "555 West Hastings Street, Vancouver" land on
  // the same shareable URL.
  return { ...resolved, slug: resolved.address ? slugifyAddress(resolved.address) : null };
}

export async function buildPulse(query: PulseQuery, signal?: AbortSignal): Promise<PulseResponse> {
  const startedAt = Date.now();

  const radiusM = Math.min(
    Math.max(Number(query.radiusM) || config.limits.defaultRadiusM, 100),
    config.limits.maxRadiusM,
  );

  const location = await resolveLocation(query, signal);
  const centre = { lat: location.lat, lng: location.lng };
  const key = geoKey(centre.lat, centre.lng, radiusM);

  // One budget for the whole fan-out, so a single slow portal cannot hold the
  // response open past what a user will wait for.
  const budget = new AbortController();
  const budgetTimer = setTimeout(() => budget.abort(new Error('fanout budget exceeded')), config.limits.fanoutBudgetMs);
  const fanoutSignal = signal
    ? ((AbortSignal as { any?: (s: AbortSignal[]) => AbortSignal }).any?.([budget.signal, signal]) ?? budget.signal)
    : budget.signal;

  // Null when the municipality could not be determined; `categoryResult`
  // reports that as a clear skip reason.
  const localityEntry = findLocalityEntry(location.locality);
  const inVancouver = localityEntry?.cachePrefix === 'van';
  const vancouverOnly = <T>(id: string, label: string, cacheKey: string, load: () => Promise<T>): Promise<SourceResult<T>> => {
    const meta = { ...VANCOUVER_META, id, label };
    return inVancouver
      ? runSource(meta, cacheKey, POLICY.civic, load)
      : Promise.resolve(skippedSource<T>(meta, 'Only published for the City of Vancouver.'));
  };
  const needsKey = <T>(meta: SourceMeta, reason: string, run: () => Promise<SourceResult<T>>): Promise<SourceResult<T>> =>
    config.translink.apiKey ? run() : Promise.resolve(skippedSource<T>(meta, reason));
  const alertsMeta = { ...TRANSLINK_META, id: 'translink.alerts', label: 'TransLink service alerts' };
  const buildingKey = location.address ? addressKey(location.address) : null;

  try {
    const [
      tripUpdates, alerts, serviceRequests, permits, rentalIssues, regionalRoads, roadworks, floodplain, building, property, places, rentsFile,
    ] = await Promise.all([
      needsKey(TRANSLINK_META, 'Live predictions are not switched on; showing the published schedule.', () =>
        runSource(TRANSLINK_META, 'translink:trip-updates', POLICY.realtime, () => fetchTripUpdates(fanoutSignal)),
      ),
      needsKey(alertsMeta, 'Live alerts are not switched on.', () =>
        runSource(alertsMeta, 'translink:alerts', POLICY.alerts, () => fetchAlerts(fanoutSignal)),
      ),
      categoryResult(localityEntry, 'serviceRequests', centre, radiusM, key, location.locality, fanoutSignal),
      categoryResult(localityEntry, 'permits', centre, radiusM, key, location.locality, fanoutSignal),
      categoryResult(localityEntry, 'rentalIssues', centre, radiusM, key, location.locality, fanoutSignal),
      runSource(DRIVEBC_META, 'drivebc:region', POLICY.roads, () => fetchRegionalRoadEvents(fanoutSignal)),
      vancouverOnly('van.roadworks', 'Vancouver street work', `van:roadworks:${key}`, () => fetchRoadworks(centre, radiusM, fanoutSignal)),
      vancouverOnly('van.floodplain', 'Vancouver designated floodplain', `van:flood:${centre.lat.toFixed(5)},${centre.lng.toFixed(5)}`, () =>
        fetchFloodplain(centre, fanoutSignal),
      ),
      buildingKey
        ? vancouverOnly('van.building', 'Rental standards for this address', `van:building:${buildingKey}`, () =>
            fetchBuildingIssues(location.address!, centre, fanoutSignal),
          )
        : Promise.resolve(
            skippedSource<CivicRecord | null>(
              { ...VANCOUVER_META, id: 'van.building', label: 'Rental standards for this address' },
              'Search a street address to check a specific building.',
            ),
          ),
      buildingKey
        ? vancouverOnly('van.property', 'Year built and zoning', `van:property:${buildingKey}`, () =>
            fetchPropertyFacts(location.address!, fanoutSignal),
          )
        : Promise.resolve(
            skippedSource<PropertyFacts | null>(
              { ...VANCOUVER_META, id: 'van.property', label: 'Year built and zoning' },
              'Search a street address to check a specific building.',
            ),
          ),
      runSource(PLACES_META, 'places', POLICY.geocode, loadPlaces),
      runSource(RENTS_META, 'rents', POLICY.geocode, loadRents),
    ]);

    const usable = (r: SourceResult<unknown>): boolean => r.status === 'ok' || r.status === 'stale';
    const roadEvents = [...roadEventsNear(regionalRoads.data ?? [], centre, radiusM), ...(roadworks.data ?? [])].sort(
      (a, b) => a.distanceM - b.distanceM,
    );
    const nearby = places.data ? placesNear(places.data, centre, Math.max(radiusM, 1_200)) : [];

    const rents = rentsFile.data ? rentsAt(rentsFile.data, centre) : null;

    let transit: TransitSnapshot | null = null;
    let transitResult: SourceResult<unknown> = tripUpdates;
    try {
      const stopIndex = await loadStopIndex();
      // The stop index is local, so even with the realtime feed down we can
      // still answer "what serves this address" — an empty feed yields stops
      // with null delays rather than no transit section at all.
      transit = summariseNearby(
        tripUpdates.data ?? EMPTY_FEED,
        alerts.data,
        stopIndex,
        centre,
        radiusM,
      );
    } catch (err) {
      // The stop index itself is unusable; that is a real outage on our side.
      transitResult = { ...tripUpdates, status: 'error', error: toPublicMessage(err) };
    }

    const score = computePulseScore({
      transit,
      serviceRequests: serviceRequests.data ?? [],
      permits: permits.data ?? [],
      rentalIssues: rentalIssues.data ?? [],
      roadEvents,
      availability: {
        // In Vancouver the city feed covers local streets; elsewhere DriveBC is the only road source.
        roads: usable(inVancouver ? roadworks : regionalRoads),
        civic: usable(serviceRequests),
        permits: usable(permits),
        rental: usable(rentalIssues),
      },
    });

    const sources = [
      geocoderSourceResult(location),
      transitResult,
      alerts,
      serviceRequests,
      permits,
      rentalIssues,
      building,
      property,
      regionalRoads,
      roadworks,
      floodplain,
      places,
      rentsFile,
    ].map(({ data: _data, ...rest }) => rest);

    return {
      location,
      radiusM,
      score,
      transit,
      civic: {
        serviceRequests: serviceRequests.data ?? [],
        permits: permits.data ?? [],
        rentalIssues: rentalIssues.data ?? [],
        roadEvents,
      },
      floodplain: floodplain.data,
      property: property.data,
      rents,
      nearby,
      brief: buildBrief({
        building: { checked: usable(building), record: building.data },
        property: property.data,
        rents,
        permits: permits.data,
        roadEvents,
        floodplain: floodplain.data,
        transit,
        nearby,
      }),
      sources,
      generatedAt: new Date().toISOString(),
      tookMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(budgetTimer);
  }
}

/** The geocoder has already succeeded by the time we get here, by construction. */
function geocoderSourceResult(location: ResolvedLocation): SourceResult<null> {
  return {
    meta: GEOCODER_META,
    status: location.source === 'geocoder' ? 'ok' : 'skipped',
    data: null,
    fetchedAt: new Date().toISOString(),
    ageMs: 0,
    error: location.source === 'coordinates' ? 'Coordinates supplied directly; geocoder not called.' : undefined,
  };
}
