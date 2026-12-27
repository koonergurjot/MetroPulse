/**
 * Bakes CMHC average rents and vacancy by survey zone. No API key.
 *
 * Annual: CMHC publishes each October survey in December under a new URL, so
 * this is run by hand once a year rather than by `refresh-data.yml`.
 *
 *   curl -fL https://assets.cmhc-schl.gc.ca/sites/cmhc/professional/housing-markets-data-and-research/housing-data-tables/rental-market/rental-market-report-data-tables/2026/rmr-vancouver-2026-en.xlsx -o /tmp/rmr.xlsx
 *   unzip -o -d /tmp/rmr /tmp/rmr.xlsx
 *   npm run build:rents /tmp/rmr
 *
 * Then update the reference date in `RENTS_META` (src/server/rents.ts).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { RentCell, RentsFile } from '../src/server/rents.ts';

const [, , dir, output = 'public/data/rents.json'] = process.argv;
if (!dir) {
  console.error('usage: build-rents.ts <unzipped-xlsx-dir> [output.json]');
  process.exit(1);
}

const xml = (path: string): Promise<string> => readFile(join(dir, 'xl', path), 'utf8');
const decode = (s: string): string =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const textOf = (fragment: string): string => decode([...fragment.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(''));
const attr = (tag: string, name: string): string => tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? '';

// Some editions store text inline and have no shared-strings part.
const shared = [...(await xml('sharedStrings.xml').catch(() => '')).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
const rels = new Map([...(await xml('_rels/workbook.xml.rels')).matchAll(/<Relationship [^>]*>/g)].map((m) => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
const sheets = new Map([...(await xml('workbook.xml')).matchAll(/<sheet [^>]*>/g)].map((m) => [decode(attr(m[0], 'name')), rels.get(attr(m[0], 'r:id'))!]));

const column = (ref: string): number => [...ref.replace(/\d+/, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;

async function table(name: string, title: RegExp): Promise<string[][]> {
  const target = sheets.get(name);
  if (!target) throw new Error(`the workbook has no sheet called ${name}`);
  const body = await xml(target.replace(/^\/?xl\//, ''));
  const rows = [...body.matchAll(/<row [^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)].map((row) => {
    const cells: string[] = [];
    for (const [, tag, inner = ''] of (row[1] ?? '').matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const raw = inner.match(/<v>([^<]*)<\/v>/)?.[1] ?? '';
      cells[column(attr(tag, 'r'))] = attr(tag, 't') === 's' ? shared[Number(raw)] : attr(tag, 't') === 'inlineStr' ? textOf(inner) : raw;
    }
    return Array.from(cells, (c) => (c ?? '').trim());
  });
  if (!rows.some((r) => r.some((c) => title.test(c)))) throw new Error(`${name} is not the expected table`);
  return rows;
}

/** Zone code -> latest-survey cells for studio, 1, 2 and 3+ bedrooms. */
function latestByZone(rows: string[][]): { survey: string; zones: Map<string, RentCell[]> } {
  const header = rows.find((r) => r[0] === 'Zone');
  if (!header) throw new Error('no "Zone" header row');
  const survey = header.filter((c) => /^Oct-\d\d$/.test(c)).sort().at(-1)!;
  const columns = header.flatMap((c, i) => (c === survey ? [i] : [])).slice(0, 4);
  if (columns.length !== 4) throw new Error('expected four bedroom columns');
  const zones = new Map<string, RentCell[]>();
  for (const row of rows) {
    const code = row[0]?.match(/^Zone (\d+) - /)?.[1];
    if (!code) continue;
    zones.set(
      code.padStart(2, '0'),
      columns.map((c) => {
        const value = Number((row[c] ?? '').replace(/,/g, ''));
        return row[c] && row[c] !== '**' && Number.isFinite(value) ? [value, row[c + 1] ?? ''] : null;
      }),
    );
  }
  return { survey, zones };
}

const rent = latestByZone(await table('Table 1.1.2', /Private Apartment Average Rents/));
const vacancy = latestByZone(await table('Table 1.1.1', /Private Apartment Vacancy Rates/));
if (rent.survey !== vacancy.survey) throw new Error('rent and vacancy tables are from different surveys');

// 2410 is CMHC's code for the Vancouver metropolitan area.
const url = new URL('https://geospatial.cmhc-schl.gc.ca/server/rest/services/CMHC_APPS/SMA/MapServer/3/query');
url.search = new URLSearchParams({
  where: "MET_CODE='2410'",
  outFields: 'RENTAL_ZONE,NAME_EN',
  outSR: '4326',
  geometryPrecision: '5',
  maxAllowableOffset: '0.00005',
  f: 'geojson',
}).toString();
const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
if (!res.ok) throw new Error(`zone boundaries: HTTP ${res.status}`);
const features = ((await res.json()) as { features: any[] }).features;

const zones: RentsFile['zones'] = features
  .map((f) => {
    const code: string = f.properties.RENTAL_ZONE;
    const rents = rent.zones.get(code);
    const vacancies = vacancy.zones.get(code);
    if (!rents || !vacancies) throw new Error(`zone ${code} has a boundary but no survey row`);
    const polygons = f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates];
    return { code, name: f.properties.NAME_EN as string, rent: rents, vacancy: vacancies, rings: polygons.flat() };
  })
  .sort((a, b) => a.code.localeCompare(b.code));
if (zones.length !== rent.zones.size) throw new Error(`${zones.length} boundaries for ${rent.zones.size} survey zones`);

const file: RentsFile = { surveyDate: `October 20${rent.survey.slice(-2)}`, zones };
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(file), 'utf8');
console.log(`wrote ${zones.length} zones, ${file.surveyDate}, to ${output}`);
