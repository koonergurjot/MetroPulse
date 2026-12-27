/**
 * Bakes the runtime stop index from TransLink's static GTFS feed. No API key.
 *
 *   curl -fL https://gtfs-static.translink.ca/gtfs/google_transit.zip -o /tmp/gtfs.zip
 *   unzip -o -d /tmp/gtfs /tmp/gtfs.zip
 *   npm run build:stops /tmp/gtfs
 *
 * Besides stop positions this counts scheduled departures per stop on one
 * representative weekday, so a report can say how much service a stop gets
 * even when the realtime feed is unavailable. `refresh-data.yml` runs weekly.
 */
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { METRO_VANCOUVER_BBOX, withinBBox } from '../src/server/geo.ts';
import { parseStopsCsv, splitCsvRecords, splitCsvRow, type StopsFile } from '../src/server/gtfs/stopIndex.ts';

const [, , dir, output = 'public/data/stops.json'] = process.argv;
if (!dir) {
  console.error('usage: build-stops.ts <unzipped-gtfs-dir> [output.json]');
  process.exit(1);
}

const split = (line: string): string[] => (line.includes('"') ? splitCsvRow(line) : line.split(','));

async function* rows(file: string): AsyncGenerator<(name: string) => string> {
  let header: Map<string, number> | null = null;
  for await (const line of createInterface({ input: createReadStream(join(dir, file)), crlfDelay: Infinity })) {
    if (!line) continue;
    const cells = split(header ? line : line.replace(/^\uFEFF/, ''));
    if (!header) {
      header = new Map(cells.map((h, i) => [h.trim(), i]));
      continue;
    }
    const cols = header;
    yield (name) => cells[cols.get(name) ?? -1] ?? '';
  }
}

// Which services run on each date, from calendar.txt plus its exceptions.
const services: Array<{ id: string; start: string; end: string; wednesday: boolean }> = [];
for await (const r of rows('calendar.txt')) {
  services.push({ id: r('service_id'), start: r('start_date'), end: r('end_date'), wednesday: r('wednesday') === '1' });
}
const added = new Map<string, Set<string>>();
const removed = new Map<string, Set<string>>();
for await (const r of rows('calendar_dates.txt')) {
  const target = r('exception_type') === '1' ? added : removed;
  const set = target.get(r('date')) ?? new Set<string>();
  set.add(r('service_id'));
  target.set(r('date'), set);
}
const activeOn = (date: string): Set<string> => {
  const active = new Set(added.get(date) ?? []);
  for (const s of services) {
    if (s.wednesday && s.start <= date && date <= s.end && !removed.get(date)?.has(s.id)) active.add(s.id);
  }
  return active;
};

const tripService = new Map<string, { service: string; route: string }>();
const tripsPerService = new Map<string, number>();
for await (const r of rows('trips.txt')) {
  const service = r('service_id');
  tripService.set(r('trip_id'), { service, route: r('route_id') });
  tripsPerService.set(service, (tripsPerService.get(service) ?? 0) + 1);
}

// First upcoming Wednesday with at least median service: skips holidays.
const lastDate = services.map((s) => s.end).sort().at(-1) ?? '';
const wednesdays: Array<{ date: string; trips: number }> = [];
const day = new Date();
day.setUTCHours(12, 0, 0, 0);
while (day.getUTCDay() !== 3) day.setUTCDate(day.getUTCDate() + 1);
for (; ; day.setUTCDate(day.getUTCDate() + 7)) {
  const date = day.toISOString().slice(0, 10).replaceAll('-', '');
  if (date > lastDate) break;
  const trips = [...activeOn(date)].reduce((n, id) => n + (tripsPerService.get(id) ?? 0), 0);
  if (trips > 0) wednesdays.push({ date, trips });
}
if (wednesdays.length === 0) throw new Error('the feed has no upcoming weekday service');
const median = [...wednesdays].sort((a, b) => a.trips - b.trips)[Math.floor(wednesdays.length / 2)].trips;
const chosen = wednesdays.find((w) => w.trips >= median)!;
const active = activeOn(chosen.date);

const routeName = new Map<string, string>();
for await (const r of rows('routes.txt')) {
  routeName.set(r('route_id'), (r('route_short_name') || r('route_long_name')).trim().replace(/^0+(?=\d)/, ''));
}

const tripCount = new Map<string, number>();
const stopRoutes = new Map<string, Set<string>>();
for await (const r of rows('stop_times.txt')) {
  const trip = tripService.get(r('trip_id'));
  if (!trip || !active.has(trip.service) || r('pickup_type') === '1') continue;
  const stop = r('stop_id');
  tripCount.set(stop, (tripCount.get(stop) ?? 0) + 1);
  const set = stopRoutes.get(stop) ?? new Set<string>();
  const name = routeName.get(trip.route);
  if (name) set.add(name);
  stopRoutes.set(stop, set);
}

// Only boardable stops: stations and entrances (location_type 1/2) have no trips.
const stopsTxt = await readFile(join(dir, 'stops.txt'), 'utf8');
if (splitCsvRecords(stopsTxt).length < 2) throw new Error('stops.txt is empty');
const stops = parseStopsCsv(stopsTxt).filter((s) => withinBBox(s, METRO_VANCOUVER_BBOX) && (tripCount.get(s.stopId) ?? 0) > 0);
if (stops.length < 1_000) throw new Error(`only ${stops.length} served stops; refusing to publish a thin index`);

const names = [...new Set(stops.flatMap((s) => [...(stopRoutes.get(s.stopId) ?? [])]))].sort((a, b) =>
  a.localeCompare(b, 'en', { numeric: true }),
);
const nameIndex = new Map(names.map((n, i) => [n, i]));
const round = (n: number): number => Math.round(n * 1e5) / 1e5;

const file: StopsFile = {
  generatedAt: new Date().toISOString().slice(0, 10),
  serviceDate: `${chosen.date.slice(0, 4)}-${chosen.date.slice(4, 6)}-${chosen.date.slice(6)}`,
  routes: names,
  stops: stops.map((s) => [
    s.stopId,
    s.code ?? '',
    s.name,
    round(s.lat),
    round(s.lng),
    tripCount.get(s.stopId)!,
    [...stopRoutes.get(s.stopId)!].map((n) => nameIndex.get(n)!).sort((a, b) => a - b),
  ]),
};
await mkdir(dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(file), 'utf8');
console.log(`wrote ${stops.length} stops, ${names.length} routes, service day ${file.serviceDate}, to ${output}`);
