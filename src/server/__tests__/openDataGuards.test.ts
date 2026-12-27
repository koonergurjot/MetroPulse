import { afterEach, describe, expect, it, vi } from 'vitest';
import { cache } from '../cache.ts';
import { parseStopsJson } from '../gtfs/stopIndex.ts';
import { placesNear, type PlacesFile } from '../places.ts';
import { toPublicMessage } from '../sources/base.ts';
import { fetchRegionalRoadEvents, roadEventsNear } from '../sources/drivebc.ts';
import { localityAt } from '../sources/geocoder.ts';
import { assertDatasetComplete, fetchBuildingIssues, fetchRoadworks } from '../sources/vancouver.ts';

const centre = { lat: 49.28, lng: -123.12 };
const serve = (reply: (url: URL) => unknown) => {
  const mock = vi.fn(async (input: string | URL | Request) => new Response(JSON.stringify(reply(new URL(String(input)))), { status: 200 }));
  vi.stubGlobal('fetch', mock);
  return mock;
};
afterEach(() => { vi.unstubAllGlobals(); cache.clear(); });

describe('dataset completeness', () => {
  const counts = (live: number) => serve((u) => (u.pathname.endsWith('/records') ? { total_count: live, results: [] } : { metas: { default: { records_count: 1_357_777 } } }));

  it('rejects a dataset the city is part-way through republishing', async () => {
    counts(229_794);
    const err = await assertDatasetComplete('311').catch((e: unknown) => e);
    expect(toPublicMessage(err)).toMatch(/refreshing this dataset/);
  });
  it('accepts a full dataset', async () => {
    counts(1_357_700);
    await expect(assertDatasetComplete('311')).resolves.toBeUndefined();
  });
});

describe('rental lookup for one address', () => {
  // Answers the completeness check, then the lookup itself.
  const serveRentals = (results: unknown[]) =>
    serve((u) => (u.pathname.endsWith('/records') ? { total_count: 194, results } : { metas: { default: { records_count: 194 } } }));

  it('finds a listed building that has no coordinates', async () => {
    serveRentals([{ streetnumber: '508', street: 'EXAMPLE STREET', totaloutstanding: 1, totalunits: 114, geo_point_2d: null, detailurl: 'http://example.test/x' }]);
    const hit = await fetchBuildingIssues('508 Example St, Vancouver, BC', centre);
    expect(hit).toMatchObject({ title: '508 EXAMPLE STREET', detail: '1 outstanding issue · 114 units', url: 'http://example.test/x' });
  });
  it('does not match another street with the same number', async () => {
    serveRentals([{ streetnumber: '508', street: 'OTHER STREET', totaloutstanding: 1 }]);
    await expect(fetchBuildingIssues('508 Example St, Vancouver, BC', centre)).resolves.toBeNull();
  });
});

describe('roads', () => {
  it('drops city roadworks whose completion date has passed', async () => {
    const at = { lat: centre.lat, lon: centre.lng };
    serve(() => ({ results: [
      { project: 'Old', comp_date: '2020-01-01', geo_point_2d: at },
      { project: 'Current', comp_date: '2999-01-01', geo_point_2d: at, url_link: 'javascript:alert(1)' },
    ] }));
    const records = await fetchRoadworks(centre, 500);
    expect(records.map((r) => r.title)).toEqual(['Current']);
    expect(records[0].url).toBeUndefined();
  });
  it('asks DriveBC for the whole region, then filters by distance', async () => {
    const mock = serve(() => ({ events: [
      { id: 'near', geography: { type: 'Point', coordinates: [centre.lng, centre.lat] } },
      { id: 'far', geography: { type: 'Point', coordinates: [-122.5, 49.1] } },
    ] }));
    const events = await fetchRegionalRoadEvents();
    expect(new URL(String(mock.mock.calls[0][0])).searchParams.get('bbox')).toBe('-123.6,48.9,-121.9,49.6');
    expect(roadEventsNear(events, centre, 800).map((r) => r.id)).toEqual(['near']);
  });
});

describe('municipality for a dropped pin', () => {
  const site = (lng: number, lat: number) => serve(() => ({ geometry: { coordinates: [lng, lat] }, properties: { localityName: 'Vancouver' } }));
  it('uses the nearest addressed site', async () => {
    site(-123.1201, 49.2801);
    await expect(localityAt(centre)).resolves.toBe('Vancouver');
  });
  it('gives up when that site is far away', async () => {
    site(-123.3, 49.28);
    await expect(localityAt(centre)).resolves.toBeNull();
  });
});

describe('baked files', () => {
  it('expands route indexes', () => {
    const [stop] = parseStopsJson(JSON.stringify({ generatedAt: '', serviceDate: '', routes: ['R5', 'Expo Line'], stops: [['1', '', 'A', 49.2, -123, 80, [1]]] }));
    expect(stop).toMatchObject({ stopId: '1', code: null, weekdayTrips: 80, routes: ['Expo Line'] });
  });
  it('returns the closest few places of each kind', () => {
    const file: PlacesFile = { generatedAt: '', places: [
      ...[4, 3, 2, 1].map((n) => ['school', `S${n}`, '', centre.lat + n * 0.001, centre.lng] as PlacesFile['places'][number]),
      ['park', 'P', '1 ha', centre.lat, centre.lng],
      ['park', 'Far', '', 49.5, -122],
    ] };
    expect(placesNear(file, centre, 800, 2).map((p) => p.name)).toEqual(['P', 'S1', 'S2']);
  });
});
