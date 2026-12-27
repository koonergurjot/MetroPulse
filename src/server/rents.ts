/**
 * Average rents and vacancy by survey zone, from the file baked by `npm run build:rents`.
 *
 * CMHC's licence requires the notice in `RENTS_META` and otherwise forbids
 * using its name or marks on the product, so keep the name out of UI copy.
 */
import { readAsset } from './assets.ts';
import type { AreaRents, LatLng, SourceMeta } from './types.ts';

export const UNIT_TYPES = ['Studio', '1 bedroom', '2 bedroom', '3 bedroom or more'] as const;

/** Value and CMHC's reliability grade (a best, d "use with caution"). Null when CMHC suppressed it. */
export type RentCell = [value: number, quality: string] | null;

export interface RentsFile {
  /** e.g. "October 2026". */
  surveyDate: string;
  zones: Array<{
    code: string;
    name: string;
    /** Same order as `UNIT_TYPES`. */
    rent: RentCell[];
    vacancy: RentCell[];
    /** Every ring of the zone boundary, [lng, lat]. */
    rings: Array<Array<[number, number]>>;
  }>;
}

export const RENTS_META: SourceMeta = {
  id: 'cmhc.rents',
  label: 'Area rents and vacancy',
  attribution:
    'Adapted from Canada Mortgage and Housing Corporation, Rental Market Survey, October 2026. This does not constitute an endorsement by Canada Mortgage and Housing Corporation of this product.',
  licence: 'CMHC licence agreement for the use of data',
};

let cached: Promise<RentsFile> | null = null;

export function loadRents(): Promise<RentsFile> {
  cached ??= readAsset('public/data/rents.json')
    .then((text) => {
      const file = JSON.parse(text) as RentsFile;
      if (!Array.isArray(file.zones)) throw new Error('rents file has an unexpected shape');
      return file;
    })
    .catch((err) => {
      cached = null;
      throw err;
    });
  return cached;
}

/** Even-odd test across all rings, so holes and multi-part zones both work. */
function insideRings({ lat, lng }: LatLng, rings: Array<Array<[number, number]>>): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

export function rentsAt(file: RentsFile, point: LatLng): AreaRents | null {
  const zone = file.zones.find((z) => insideRings(point, z.rings));
  if (!zone) return null;
  const cell = (c: RentCell | undefined) => (c ? { value: c[0], useWithCaution: c[1] === 'd' } : null);
  return {
    zone: zone.name,
    surveyDate: file.surveyDate,
    units: UNIT_TYPES.map((type, i) => ({ type, rent: cell(zone.rent[i]), vacancy: cell(zone.vacancy[i]) })),
  };
}
