/**
 * Reachability and field check for every upstream this service depends on.
 *
 * Endpoint paths and dataset ids in `config.ts` come from each portal's
 * documentation. Portals move things. Run this from a machine with open
 * internet access before a deploy, and after any portal migration notice.
 */
import { config } from '../src/server/config.ts';

interface Check {
  name: string;
  url: string;
  /** Some feeds are protobuf; a JSON parse would fail on a healthy response. */
  binary?: boolean;
  requires?: string | null;
  /** Fields the adapter reads. Missing ones mean the portal changed its schema. */
  fields?: string[];
}

const odsUrl = (dataset: string): string => {
  const url = new URL(`${config.vancouver.base}/catalog/datasets/${dataset}/records`);
  url.searchParams.set('limit', '1');
  return url.toString();
};

const withKey = (base: string): string => {
  const url = new URL(base);
  if (config.translink.apiKey) url.searchParams.set('apikey', config.translink.apiKey);
  return url.toString();
};

const checks: Check[] = [
  {
    name: 'BC Address Geocoder',
    url: `${config.geocoder.base}/addresses.json?addressString=555%20W%20Hastings%20St%20Vancouver%20BC&maxResults=1&outputSRS=4326`,
  },
  {
    name: 'Vancouver 311',
    url: odsUrl(config.vancouver.datasets.serviceRequests),
    fields: ['service_request_type', 'status', 'service_request_open_timestamp', 'address', 'geom'],
  },
  {
    name: 'Vancouver building permits',
    url: odsUrl(config.vancouver.datasets.buildingPermits),
    fields: ['permitnumber', 'issuedate', 'projectvalue', 'typeofwork', 'address', 'geom'],
  },
  {
    name: 'Vancouver rental standards',
    url: odsUrl(config.vancouver.datasets.rentalStandards),
    fields: ['streetnumber', 'street', 'totaloutstanding', 'totalunits', 'detailurl', 'geo_point_2d'],
  },
  {
    name: 'Vancouver street work',
    url: odsUrl(config.vancouver.datasets.roadworks),
    fields: ['project', 'location', 'comp_date', 'url_link', 'geo_point_2d'],
  },
  {
    name: 'Vancouver property tax report',
    url: odsUrl(config.vancouver.datasets.propertyTax),
    fields: ['to_civic_number', 'street_name', 'year_built', 'big_improvement_year', 'zoning_district', 'zoning_classification', 'report_year'],
  },
  {
    name: 'Vancouver floodplain',
    url: odsUrl(config.vancouver.datasets.floodplain),
    fields: ['name', 'description', 'url', 'geom'],
  },
  {
    name: 'DriveBC Open511',
    url: `${config.drivebc.base}/events?bbox=-123.6,48.9,-121.9,49.6&status=ACTIVE&format=json`,
  },
  {
    name: 'TransLink trip updates',
    url: withKey(config.translink.tripUpdates),
    binary: true,
    requires: config.translink.apiKey ? null : 'TRANSLINK_API_KEY',
  },
  {
    name: 'TransLink alerts',
    url: withKey(config.translink.alerts),
    binary: true,
    requires: config.translink.apiKey ? null : 'TRANSLINK_API_KEY',
  },
];

let failures = 0;

for (const check of checks) {
  if (check.requires) {
    console.log(`SKIP  ${check.name.padEnd(30)} needs ${check.requires}`);
    continue;
  }
  const startedAt = Date.now();
  try {
    const res = await fetch(check.url, { signal: AbortSignal.timeout(12_000) });
    const body = await res.arrayBuffer();
    const bytes = body.byteLength;
    const ms = Date.now() - startedAt;
    if (!res.ok) {
      failures++;
      console.log(`FAIL  ${check.name.padEnd(30)} HTTP ${res.status} (${ms} ms)`);
    } else if (bytes === 0) {
      failures++;
      console.log(`FAIL  ${check.name.padEnd(30)} empty response (${ms} ms)`);
    } else if (check.fields) {
      const [row] = (JSON.parse(new TextDecoder().decode(body)) as { results?: Array<Record<string, unknown>> }).results ?? [];
      const missing = row ? check.fields.filter((f) => !(f in row)) : ['any records'];
      if (missing.length > 0) failures++;
      console.log(
        missing.length > 0
          ? `FAIL  ${check.name.padEnd(30)} missing ${missing.join(', ')} (${ms} ms)`
          : `OK    ${check.name.padEnd(30)} ${res.status}, fields match, ${ms} ms`,
      );
    } else {
      console.log(`OK    ${check.name.padEnd(30)} ${res.status}, ${bytes} bytes, ${ms} ms`);
    }
  } catch (err) {
    failures++;
    console.log(`FAIL  ${check.name.padEnd(30)} ${err instanceof Error ? err.message : String(err)}`);
  }
}

console.log(failures === 0 ? '\nAll reachable endpoints passed.' : `\n${failures} endpoint(s) need attention.`);
process.exit(failures === 0 ? 0 : 1);
