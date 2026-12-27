/**
 * Address normalization shared by request validation and the geocoder cache
 * key.
 *
 * Without this, "  Main  St " and "Main St" geocode identically but land in
 * separate cache entries and burn two calls against a rate-limited upstream.
 */

/** ASCII control characters, excluding the whitespace ones `normalizeAddress` collapses (tab, LF, VT, FF, CR). */
const CONTROL_CHARS = /[\u0000-\u0008\u000E-\u001F\u007F]/;

export function hasControlCharacters(raw: string): boolean {
  return CONTROL_CHARS.test(raw);
}

/** Collapses any run of whitespace (including tabs/newlines) to a single space and trims the ends. */
export function normalizeAddress(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

const STREET_WORDS = new Set([
  'ST', 'STREET', 'AV', 'AVE', 'AVENUE', 'RD', 'ROAD', 'DR', 'DRIVE', 'BLVD', 'BOULEVARD', 'PL', 'PLACE', 'CRES',
  'CRESCENT', 'LANE', 'LN', 'WAY', 'COURT', 'CRT', 'CT', 'HWY', 'HIGHWAY', 'PKWY', 'PARKWAY', 'SQ', 'SQUARE',
]);
const DIRECTIONS: Record<string, string> = { EAST: 'E', WEST: 'W', NORTH: 'N', SOUTH: 'S' };

/** "UNIT 5 -- 1826 Adanac St, Vancouver, BC" and "1826 ADANAC STREET" both become "1826 ADANAC". */
export function addressKey(address: string): string | null {
  const street = address.split(' -- ').at(-1)!.split(',')[0].toUpperCase();
  const words = street.replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length < 2 || !/^\d/.test(words[0])) return null;
  const [number, ...rest] = words;
  // Sorted because the geocoder writes "Hastings St W" where the city writes "W HASTINGS ST".
  const name = rest.filter((w) => !STREET_WORDS.has(w)).map((w) => DIRECTIONS[w] ?? w).sort();
  return name.length > 0 ? `${number} ${name.join(' ')}` : null;
}
