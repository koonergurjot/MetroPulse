import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cache } from '../cache.ts';
import { rentsAt, type RentsFile } from '../rents.ts';
import { fetchPropertyFacts } from '../sources/vancouver.ts';

const serveRows = (results: unknown[]) =>
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const isRecords = new URL(String(input)).pathname.endsWith('/records');
    return new Response(JSON.stringify(isRecords ? { total_count: 100, results } : { metas: { default: { records_count: 100 } } }));
  }));
afterEach(() => { vi.unstubAllGlobals(); cache.clear(); });

describe('fetchPropertyFacts', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    to_civic_number: '100', street_name: 'HASTINGS ST W', year_built: '1959', big_improvement_year: '1959',
    zoning_district: 'RM-4', zoning_classification: 'Residential', report_year: '2026', ...over,
  });

  it('uses only the latest report for the exact street', async () => {
    serveRows([row(), row({ report_year: '2025', year_built: '1901' }), row({ street_name: 'HASTINGS ST E', year_built: '1910' })]);
    await expect(fetchPropertyFacts('100 Hastings St W, Vancouver, BC')).resolves.toEqual({
      yearBuiltFirst: 1959, yearBuiltLast: 1959, improvedYear: null, zoning: 'RM-4', zoningClass: 'Residential', reportYear: 2026,
    });
  });
  it('reports a range for several buildings, and a later improvement', async () => {
    serveRows([row({ year_built: '1955' }), row({ year_built: '1970', big_improvement_year: '1998' })]);
    await expect(fetchPropertyFacts('100 Hastings St W, Vancouver, BC')).resolves.toMatchObject({ yearBuiltFirst: 1955, yearBuiltLast: 1970, improvedYear: 1998 });
  });
  it('returns null when nothing matches or the year is missing', async () => {
    serveRows([row({ street_name: 'POWELL ST' })]);
    await expect(fetchPropertyFacts('100 Hastings St W, Vancouver, BC')).resolves.toBeNull();
    serveRows([row({ year_built: null })]);
    await expect(fetchPropertyFacts('100 Hastings St W, Vancouver, BC')).resolves.toBeNull();
  });
});

describe('committed rents file', () => {
  const file = JSON.parse(readFileSync('public/data/rents.json', 'utf8')) as RentsFile;

  it.each([
    ['1826 Adanac St', 49.277, -123.0697, 'East Hastings'],
    ['West End', 49.2905, -123.139, 'West End/Stanley Park'],
    ['Surrey Centre', 49.1896, -122.8447, 'Surrey'],
    ['Richmond', 49.1664, -123.1364, 'Richmond'],
  ])('places %s in its survey zone', (_name, lat, lng, zone) => {
    expect(rentsAt(file, { lat, lng })?.zone).toBe(zone);
  });
  it('keeps suppressed figures as null, never zero', () => {
    const cells = file.zones.flatMap((z) => [...z.rent, ...z.vacancy]);
    expect(file.zones).toHaveLength(25);
    expect(cells).toHaveLength(200);
    expect(cells.some((c) => c === null)).toBe(true);
    expect(file.zones.flatMap((z) => z.rent).every((c) => c === null || c[0] > 500)).toBe(true);
  });
  it('returns null outside every zone', () => {
    expect(rentsAt(file, { lat: 48.95, lng: -123.5 })).toBeNull();
  });
});
