/**
 * City of Vancouver Open Data, via the Opendatasoft Explore API v2.1.
 *
 * One adapter covers four datasets because Opendatasoft gives every dataset
 * the same query surface, including a server-side `distance()` geo filter —
 * so the radius search happens upstream and we never page through a city's
 * worth of records. New Westminster and Richmond run the same platform, so
 * this adapter is reused for them by swapping the base URL.
 */
import { addressKey } from '../address.ts';
import { requireCollection } from './validation.ts';
import { config } from '../config.ts';
import { fetchJson, UpstreamError } from '../http.ts';
import { haversineM } from '../geo.ts';
import { cache } from '../cache.ts';
import type { CivicRecord, LatLng, PropertyFacts, SourceMeta } from '../types.ts';

export const VANCOUVER_META: SourceMeta = {
  id: 'vancouver.opendata',
  label: 'City of Vancouver Open Data',
  attribution: config.vancouver.attribution,
  licence: config.vancouver.licence,
};

interface OdsResponse {
  total_count?: number;
  results?: Array<Record<string, unknown>>;
}

const asString = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return null;
};

/**
 * Opendatasoft returns geo fields in more than one shape depending on the
 * dataset: a `{lat, lon}` object, a GeoJSON geometry, or bare columns.
 */
function extractPoint(record: Record<string, unknown>): LatLng | null {
  for (const key of ['geom', 'geo_point_2d', 'point', 'geo_local_area_point']) {
    const value = record[key];
    if (!value) continue;
    if (typeof value === 'object') {
      const obj = value as Record<string, unknown>;
      if (typeof obj.lat === 'number' && typeof obj.lon === 'number') {
        return { lat: obj.lat, lng: obj.lon };
      }
      const geometry = (obj.geometry ?? obj) as Record<string, unknown>;
      const coords = geometry.coordinates;
      if (Array.isArray(coords) && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
        return { lng: coords[0], lat: coords[1] };
      }
    }
    if (Array.isArray(value) && typeof value[0] === 'number' && typeof value[1] === 'number') {
      // ODS v1 emitted [lat, lon] for geo_point_2d.
      return { lat: value[0], lng: value[1] };
    }
  }
  const lat = record.latitude ?? record.lat;
  const lng = record.longitude ?? record.lon ?? record.long;
  if (typeof lat === 'number' && typeof lng === 'number') return { lat, lng };
  return null;
}

/** First key present on the record whose value is a non-empty string. */
const pick = (record: Record<string, unknown>, keys: string[]): string | null => {
  for (const key of keys) {
    const value = asString(record[key]);
    if (value && value.trim().length > 0) return value.trim();
  }
  return null;
};

export interface OdsQuery {
  dataset: string;
  centre: LatLng;
  radiusM: number;
  /** Extra ODQL appended with AND, e.g. a recency filter. */
  where?: string;
  limit?: number;
  orderBy?: string;
  geoField?: string;
  signal?: AbortSignal;
  base?: string;
}

export async function queryOds(query: OdsQuery): Promise<Array<Record<string, unknown>>> {
  const base = query.base ?? config.vancouver.base;
  const url = new URL(`${base}/catalog/datasets/${encodeURIComponent(query.dataset)}/records`);
  const geoField = query.geoField ?? 'geom';
  const clauses = [
    `distance(${geoField}, geom'POINT(${query.centre.lng} ${query.centre.lat})', ${Math.round(query.radiusM)}m)`,
  ];
  if (query.where) clauses.push(`(${query.where})`);

  url.searchParams.set('where', clauses.join(' AND '));
  url.searchParams.set('limit', String(Math.min(query.limit ?? config.limits.maxRecordsPerSource, 100)));
  if (query.orderBy) url.searchParams.set('order_by', query.orderBy);

  const body = await fetchJson<OdsResponse>(url.toString(), { signal: query.signal, timeoutMs: 4_000 });
  return requireCollection(body, 'results');
}

function toRecords(
  raw: Array<Record<string, unknown>>,
  centre: LatLng,
  kind: string,
  titleKeys: string[],
  detailKeys: string[],
  dateKeys: string[],
  idKeys: string[],
): CivicRecord[] {
  const out: CivicRecord[] = [];
  raw.forEach((record, i) => {
    const point = extractPoint(record);
    if (!point) return;
    out.push({
      id: pick(record, idKeys) ?? `${kind}:${i}`,
      kind,
      title: pick(record, titleKeys) ?? kind,
      detail: pick(record, detailKeys),
      date: pick(record, dateKeys),
      distanceM: Math.round(haversineM(centre, point)),
      lat: point.lat,
      lng: point.lng,
    });
  });
  return out.sort((a, b) => a.distanceM - b.distanceM);
}

/** `YYYY-MM-DD`, `days` before today. */
const daysAgo = (days: number): string => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);

/** How far back "open" 311 cases and "recent" permits reach. The UI states both windows. */
export const REQUEST_WINDOW_DAYS = 180;
export const PERMIT_WINDOW_DAYS = 365;

/**
 * Fails when the city is part-way through republishing a dataset.
 *
 * During a refresh the portal answers normally but over a fraction of the rows
 * (seen live: 229,794 of 1,357,777), which would read as "nothing happening
 * here". The catalogue still advertises the full count, so compare the two.
 */
export async function assertDatasetComplete(dataset: string, signal?: AbortSignal): Promise<void> {
  const { value: complete } = await cache.resolve(`ods-complete:${dataset}`, { ttlMs: 10 * 60_000, staleMs: 0 }, async () => {
    const url = `${config.vancouver.base}/catalog/datasets/${encodeURIComponent(dataset)}`;
    const policy = { signal, timeoutMs: 4_000 };
    const [meta, live] = await Promise.all([
      fetchJson<{ metas?: { default?: { records_count?: number } } }>(url, policy),
      fetchJson<OdsResponse>(`${url}/records?limit=1`, policy),
    ]);
    const expected = meta.metas?.default?.records_count;
    if (typeof expected !== 'number' || typeof live.total_count !== 'number') {
      throw new UpstreamError('unexpected response shape', 200, false);
    }
    return live.total_count >= expected * 0.95;
  });
  if (!complete) throw new UpstreamError('dataset is being refreshed', null, false);
}

/** 311 cases still open near a point, newest first. */
export async function fetchServiceRequests(centre: LatLng, radiusM: number, signal?: AbortSignal): Promise<CivicRecord[]> {
  const dataset = config.vancouver.datasets.serviceRequests;
  await assertDatasetComplete(dataset, signal);
  const raw = await queryOds({
    dataset,
    centre,
    radiusM,
    where: `status = 'Open' AND service_request_open_timestamp >= date'${daysAgo(REQUEST_WINDOW_DAYS)}'`,
    limit: 100,
    orderBy: 'service_request_open_timestamp DESC',
    signal,
  });
  return toRecords(
    raw,
    centre,
    '311',
    ['service_request_type', 'servicerequesttype', 'type'],
    ['address', 'department'],
    ['service_request_open_timestamp', 'opendate', 'date'],
    ['service_request_id', 'id'],
  );
}

/**
 * Major building permits issued in the last year: new buildings, demolitions
 * and projects of $1M or more. Small interior renovations are left out, since
 * downtown they outnumber everything a neighbour would actually notice.
 */
export async function fetchBuildingPermits(centre: LatLng, radiusM: number, signal?: AbortSignal): Promise<CivicRecord[]> {
  await assertDatasetComplete(config.vancouver.datasets.buildingPermits, signal);
  const raw = await queryOds({
    dataset: config.vancouver.datasets.buildingPermits,
    centre,
    radiusM,
    where:
      `issuedate >= date'${daysAgo(PERMIT_WINDOW_DAYS)}' AND ` +
      `(typeofwork = 'New Building' OR typeofwork = 'Demolition / Deconstruction' OR projectvalue >= 1000000)`,
    limit: 100,
    orderBy: 'issuedate DESC',
    signal,
  });
  return toRecords(
    raw,
    centre,
    'permit',
    ['typeofwork', 'projectvalue', 'permitnumber'],
    ['address', 'specificusecategory', 'propertyuse'],
    ['issuedate', 'permitelapseddays'],
    ['permitnumber', 'id'],
  );
}

/**
 * Rental Standards open issues: outstanding bylaw violations on rental
 * buildings. Small dataset, disproportionately useful — this is the one
 * signal a listing will never tell a renter.
 */
export async function fetchRentalIssues(centre: LatLng, radiusM: number, signal?: AbortSignal): Promise<CivicRecord[]> {
  await assertDatasetComplete(config.vancouver.datasets.rentalStandards, signal);
  const raw = await queryOds({
    dataset: config.vancouver.datasets.rentalStandards,
    centre,
    radiusM,
    limit: 100,
    signal,
  });
  return raw
    .flatMap((record) => {
      const point = extractPoint(record);
      return point ? [rentalRecord(record, centre, point)] : [];
    })
    .sort((a, b) => a.distanceM - b.distanceM);
}

function rentalRecord(record: Record<string, unknown>, centre: LatLng, point: LatLng): CivicRecord {
  const address = [pick(record, ['streetnumber']), pick(record, ['street'])].filter(Boolean).join(' ');
  const issues = Number(record.totaloutstanding) || 0;
  const units = Number(record.totalunits) || 0;
  return {
    id: `rental:${address}`,
    kind: 'rental-issue',
    title: address || 'Rental building',
    detail: `${issues} outstanding ${issues === 1 ? 'issue' : 'issues'}${units ? ` · ${units} units` : ''}`,
    date: null,
    distanceM: Math.round(haversineM(centre, point)),
    lat: point.lat,
    lng: point.lng,
    url: safeUrl(record.detailurl),
  };
}

/**
 * The listed building at this exact address, or null when it is not listed.
 * Looked up by street number, not radius: some listed buildings have no
 * coordinates, and a radius search would wrongly report them as clear.
 */
export async function fetchBuildingIssues(address: string, centre: LatLng, signal?: AbortSignal): Promise<CivicRecord | null> {
  const key = addressKey(address);
  if (!key) return null;
  await assertDatasetComplete(config.vancouver.datasets.rentalStandards, signal);
  const url = new URL(`${config.vancouver.base}/catalog/datasets/${config.vancouver.datasets.rentalStandards}/records`);
  url.searchParams.set('where', `streetnumber = '${key.split(' ')[0]}'`);
  url.searchParams.set('limit', '100');
  const body = await fetchJson<OdsResponse>(url.toString(), { signal, timeoutMs: 4_000 });
  const records = requireCollection(body, 'results') as Array<Record<string, unknown>>;
  return records.map((r) => rentalRecord(r, centre, extractPoint(r) ?? centre)).find((r) => addressKey(r.title) === key) ?? null;
}

/** City road closures and street work under way now. */
export async function fetchRoadworks(centre: LatLng, radiusM: number, signal?: AbortSignal): Promise<CivicRecord[]> {
  const today = daysAgo(0);
  const raw = await queryOds({ dataset: config.vancouver.datasets.roadworks, centre, radiusM, limit: 100, signal });
  const out: CivicRecord[] = [];
  raw.forEach((record, i) => {
    const point = extractPoint({ geo_point_2d: record.geo_point_2d });
    if (!point) return;
    const until = pick(record, ['comp_date']);
    // The city leaves finished projects in the feed; their completion date has passed.
    if (until && until < today) return;
    out.push({
      id: pick(record, ['url_link']) ?? `roadworks:${i}`,
      kind: 'city-construction',
      title: pick(record, ['project', 'location']) ?? 'City street work',
      detail: until ? `Expected to finish ${until}` : null,
      date: null,
      distanceM: Math.round(haversineM(centre, point)),
      lat: point.lat,
      lng: point.lng,
      url: safeUrl(record.url_link),
    });
  });
  return out.sort((a, b) => a.distanceM - b.distanceM);
}

/**
 * Year built and zoning for this exact address, from the latest tax report.
 * A strata building has one row per unit, all sharing the building's number.
 */
export async function fetchPropertyFacts(address: string, signal?: AbortSignal): Promise<PropertyFacts | null> {
  const key = addressKey(address);
  if (!key) return null;
  const dataset = config.vancouver.datasets.propertyTax;
  await assertDatasetComplete(dataset, signal);
  // The longest word of the street name narrows the query; `addressKey` then decides.
  const word = key.split(' ').slice(1).sort((a, b) => b.length - a.length)[0];
  const url = new URL(`${config.vancouver.base}/catalog/datasets/${dataset}/records`);
  url.searchParams.set('where', `to_civic_number = '${key.split(' ')[0]}' AND street_name LIKE '${word}'`);
  url.searchParams.set('select', 'to_civic_number,street_name,year_built,big_improvement_year,zoning_district,zoning_classification,report_year');
  url.searchParams.set('order_by', 'report_year DESC');
  url.searchParams.set('limit', '100');
  const body = await fetchJson<OdsResponse>(url.toString(), { signal, timeoutMs: 4_000 });
  const rows = (requireCollection(body, 'results') as Array<Record<string, unknown>>).filter(
    (r) => addressKey(`${pick(r, ['to_civic_number'])} ${pick(r, ['street_name'])}`) === key,
  );
  const reportYear = Math.max(...rows.map((r) => Number(r.report_year)));
  const latest = rows.filter((r) => Number(r.report_year) === reportYear);
  const years = (field: string): number[] => latest.map((r) => Number(r[field])).filter((y) => y > 1800);
  const built = years('year_built');
  if (built.length === 0) return null;
  const yearBuiltLast = Math.max(...built);
  const improved = Math.max(0, ...years('big_improvement_year'));
  return {
    yearBuiltFirst: Math.min(...built),
    yearBuiltLast,
    improvedYear: improved > yearBuiltLast ? improved : null,
    zoning: pick(latest[0], ['zoning_district']),
    zoningClass: pick(latest[0], ['zoning_classification']),
    reportYear,
  };
}

export interface Floodplain {
  name: string;
  description: string | null;
  url: string | null;
}

/** The designated floodplain polygon containing this point, if any. */
export async function fetchFloodplain(centre: LatLng, signal?: AbortSignal): Promise<Floodplain | null> {
  const url = new URL(`${config.vancouver.base}/catalog/datasets/${config.vancouver.datasets.floodplain}/records`);
  url.searchParams.set('where', `intersects(geom, geom'POINT(${centre.lng} ${centre.lat})')`);
  url.searchParams.set('select', 'name,description,url');
  url.searchParams.set('limit', '1');
  const body = await fetchJson<OdsResponse>(url.toString(), { signal, timeoutMs: 4_000 });
  const [hit] = requireCollection(body, 'results') as Array<Record<string, unknown>>;
  if (!hit) return null;
  return {
    name: pick(hit, ['name']) ?? 'Designated floodplain',
    description: pick(hit, ['description']),
    url: safeUrl(hit.url) ?? null,
  };
}

/** Upstream links are rendered as anchors, so only http(s) gets through. */
function safeUrl(value: unknown): string | undefined {
  return typeof value === 'string' && /^https?:\/\//i.test(value) ? value : undefined;
}
