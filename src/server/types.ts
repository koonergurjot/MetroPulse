/**
 * Shared types for the MetroPulse data engine.
 *
 * Every upstream source is wrapped in a `SourceResult` so a single flaky
 * endpoint degrades one card in the UI instead of failing the whole request.
 */

export type SourceStatus = 'ok' | 'stale' | 'error' | 'skipped';

export interface SourceMeta {
  /** Stable id used as the key in the merged response, e.g. `translink.trip_updates`. */
  id: string;
  /** Human label shown in the UI when a source is degraded. */
  label: string;
  /** Attribution string. Most BC open data licences require this be displayed. */
  attribution: string;
  /** Licence identifier, for the /legal page and for audit. */
  licence: string;
}

export interface SourceResult<T> {
  meta: SourceMeta;
  status: SourceStatus;
  /** Null whenever status is `error` or `skipped`. */
  data: T | null;
  /** When the upstream response we served was actually fetched. */
  fetchedAt: string;
  /** Age of the served payload in ms. 0 for a fresh fetch. */
  ageMs: number;
  /** Populated for `error`; safe to show to end users (no URLs, no keys). */
  error?: string;
}

export interface LatLng {
  lat: number;
  lng: number;
}

export interface ResolvedLocation extends LatLng {
  /** Fully qualified address from the BC Address Geocoder, when available. */
  address: string | null;
  /** Municipality, used to pick the municipal adapter (Vancouver, Surrey, ...). */
  locality: string | null;
  /** Geocoder confidence 0-100. Below ~70 we warn the user in the UI. */
  confidence: number | null;
  source: 'geocoder' | 'coordinates';
  /**
   * Slug for `/report/<slug>`, derived deterministically from `address`.
   * Null when there is no address to derive one from (raw-coordinates
   * queries that didn't resolve to a street address).
   */
  slug: string | null;
}

export interface NearbyStop extends LatLng {
  stopId: string;
  code: string | null;
  name: string;
  distanceM: number;
  /** Scheduled departures on a typical weekday, when the index carries a schedule. */
  weekdayTrips?: number;
  routes?: string[];
}

/** A school, park or similar. Shown for context, never scored. */
export interface NearbyPlace extends LatLng {
  kind: 'school' | 'childcare' | 'park' | 'library' | 'community';
  name: string;
  detail: string | null;
  distanceM: number;
}

/**
 * One line of the "Before you sign" brief. `ask` is something to raise with the
 * landlord, `check` something to verify yourself, `good` a point in favour.
 */
export interface BriefItem {
  id: string;
  tone: 'ask' | 'check' | 'good';
  title: string;
  /** The public record behind it, in plain words. */
  evidence: string;
  url?: string;
}

export interface StopDeparture {
  stopId: string;
  stopName: string;
  distanceM: number;
  routeId: string | null;
  tripId: string | null;
  /** Seconds late. Negative means early. Null when the feed gives no prediction. */
  delaySec: number | null;
  /** Predicted departure, ISO-8601. */
  predictedAt: string | null;
}

export interface TransitSnapshot {
  stops: NearbyStop[];
  departures: StopDeparture[];
  /** Median delay across nearby departures, in seconds. Null when no data. */
  medianDelaySec: number | null;
  /** Share of nearby departures running more than 5 minutes late, 0-1. */
  lateShare: number | null;
  alerts: ServiceAlert[];
  feedTimestamp: string | null;
}

export interface ServiceAlert {
  id: string;
  header: string;
  description: string | null;
  routeIds: string[];
  stopIds: string[];
  url: string | null;
}

/** A point-shaped civic record: a 311 case, a permit, a road closure, a park. */
export interface CivicRecord extends LatLng {
  id: string;
  kind: string;
  title: string;
  detail: string | null;
  /** ISO-8601 date the record was opened/issued, when the dataset provides one. */
  date: string | null;
  distanceM: number;
  /** Public page for this record, when the publisher provides one. */
  url?: string;
  /** Free-form extras kept for the detail drawer; never used for scoring. */
  extra?: Record<string, unknown>;
}

export interface ScoreComponent {
  key: string;
  label: string;
  /** 0-100. */
  score: number;
  /** Relative weight within the composite. */
  weight: number;
  /** One sentence the UI shows verbatim, so the score is never a black box. */
  reason: string;
  /** False when the underlying source failed; the component is then excluded. */
  available: boolean;
}

export interface PulseScore {
  /** 0-100 composite, or null when too few components were available. */
  value: number | null;
  components: ScoreComponent[];
  /** Fraction of total weight that was actually available, 0-1. */
  coverage: number;
}

/** From the city's property tax report. Assessed values are deliberately left out. */
export interface PropertyFacts {
  /** Differs from `yearBuiltLast` only when the address has several buildings. */
  yearBuiltFirst: number;
  yearBuiltLast: number;
  /** Year of the last major improvement, when later than construction. */
  improvedYear: number | null;
  /** District code, e.g. "RM-4". */
  zoning: string | null;
  zoningClass: string | null;
  reportYear: number;
}

/** Null cells were suppressed by CMHC as too unreliable to publish. */
export interface AreaRents {
  zone: string;
  surveyDate: string;
  units: Array<{
    type: string;
    rent: { value: number; useWithCaution: boolean } | null;
    vacancy: { value: number; useWithCaution: boolean } | null;
  }>;
}

export interface PulseResponse {
  location: ResolvedLocation;
  radiusM: number;
  score: PulseScore;
  transit: TransitSnapshot | null;
  civic: {
    serviceRequests: CivicRecord[];
    permits: CivicRecord[];
    rentalIssues: CivicRecord[];
    roadEvents: CivicRecord[];
  };
  /** Mapped flood-hazard area containing this point. Null when none, or when not checked (see `sources`). */
  floodplain: { name: string; description: string | null; url: string | null } | null;
  /** City property record for this exact address. Null when none was found or it was not checked (see `sources`). */
  property: PropertyFacts | null;
  /** CMHC averages for the survey zone around this point. Never scored. */
  rents: AreaRents | null;
  nearby: NearbyPlace[];
  brief: BriefItem[];
  sources: Array<Omit<SourceResult<unknown>, 'data'>>;
  generatedAt: string;
  /** Wall-clock ms spent building this response. */
  tookMs: number;
}
