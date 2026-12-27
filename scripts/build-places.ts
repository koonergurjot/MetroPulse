/**
 * Bakes everyday places (schools, group child care, parks, libraries and
 * community centres) into `public/data/places.json`. No API keys.
 *
 * Baked rather than fetched per request because the provincial child care
 * layer can take 20+ seconds to answer. Home-based child care is left out on
 * purpose: those records can be a private person's name and home address.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { config } from '../src/server/config.ts';
import { METRO_VANCOUVER_BBOX as B, withinBBox } from '../src/server/geo.ts';
import type { PlaceKind, PlacesFile } from '../src/server/places.ts';

const output = process.argv[2] ?? 'public/data/places.json';
const places: PlacesFile['places'] = [];
const round = (n: number): number => Math.round(n * 1e5) / 1e5;

async function getJson(url: URL): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt === 3) throw new Error(`${url.host}${url.pathname}: ${err instanceof Error ? err.message : String(err)}`);
      await new Promise((r) => setTimeout(r, attempt * 3_000));
    }
  }
}

function add(kind: PlaceKind, name: unknown, detail: unknown, lat: unknown, lng: unknown): void {
  if (typeof name !== 'string' || !name.trim() || typeof lat !== 'number' || typeof lng !== 'number') return;
  if (!withinBBox({ lat, lng }, B)) return;
  places.push([kind, name.trim(), typeof detail === 'string' ? detail.trim() : '', round(lat), round(lng)]);
}

async function bcLayer(layer: string): Promise<Array<{ p: Record<string, unknown>; lat: number; lng: number }>> {
  const url = new URL('https://openmaps.gov.bc.ca/geo/pub/ows');
  url.search = new URLSearchParams({
    service: 'WFS',
    version: '2.0.0',
    request: 'GetFeature',
    outputFormat: 'json',
    srsName: 'EPSG:4326',
    typeNames: `pub:WHSE_IMAGERY_AND_BASE_MAPS.${layer}`,
    CQL_FILTER: `BBOX(SHAPE,${B.minLng},${B.minLat},${B.maxLng},${B.maxLat},'EPSG:4326')`,
  }).toString();
  const body = await getJson(url);
  return (body.features as any[])
    .filter((f) => f.geometry?.type === 'Point')
    .map((f) => ({ p: f.properties, lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }));
}

async function vancouver(dataset: string): Promise<Array<Record<string, any>>> {
  const out: Array<Record<string, any>> = [];
  for (let offset = 0; ; offset += 100) {
    const url = new URL(`${config.vancouver.base}/catalog/datasets/${dataset}/records`);
    url.search = new URLSearchParams({ limit: '100', offset: String(offset) }).toString();
    const body = await getJson(url);
    out.push(...body.results);
    if (out.length >= body.total_count || body.results.length === 0) return out;
  }
}

for (const { p, lat, lng } of await bcLayer('GSR_SCHOOLS_K_TO_12_SVW')) {
  add('school', p.OCCUPANT_NAME, [p.SCHOOL_EDUCATION_LEVEL, p.SCHOOL_CATEGORY].filter(Boolean).join(' · '), lat, lng);
}
for (const { p, lat, lng } of await bcLayer('GSR_CHILD_CARE_PROVIDERS_SVW')) {
  if (p.SERVICE_TYPE_DESC === 'Licensed Group') add('childcare', p.OCCUPANT_NAME, 'Licensed group child care', lat, lng);
}
for (const r of await vancouver(config.vancouver.datasets.parks)) {
  add('park', r.name, r.hectare ? `${r.hectare} ha` : '', r.googlemapdest?.lat, r.googlemapdest?.lon);
}
for (const r of await vancouver('libraries')) add('library', `${r.name} library`, r.address, r.geo_point_2d?.lat, r.geo_point_2d?.lon);
for (const r of await vancouver('community-centres')) {
  add('community', `${r.name} community centre`, r.address, r.geo_point_2d?.lat, r.geo_point_2d?.lon);
}

const counts: Record<string, number> = {};
for (const [kind] of places) counts[kind] = (counts[kind] ?? 0) + 1;
for (const [kind, min] of Object.entries({ school: 300, childcare: 300, park: 150, library: 15, community: 15 })) {
  if ((counts[kind] ?? 0) < min) throw new Error(`only ${counts[kind] ?? 0} ${kind} records; refusing to publish a thin file`);
}
const file: PlacesFile = { generatedAt: new Date().toISOString().slice(0, 10), places };
await mkdir('public/data', { recursive: true });
await writeFile(output, JSON.stringify(file), 'utf8');
console.log(`wrote ${places.length} places to ${output}`, counts);
