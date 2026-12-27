/** Everyday places near a point, from the file baked by `npm run build:places`. */
import { readAsset } from './assets.ts';
import { bboxAround, haversineM, withinBBox } from './geo.ts';
import type { LatLng, NearbyPlace, SourceMeta } from './types.ts';

export type PlaceKind = 'school' | 'childcare' | 'park' | 'library' | 'community';

export interface PlacesFile {
  generatedAt: string;
  places: Array<[kind: PlaceKind, name: string, detail: string, lat: number, lng: number]>;
}

export const PLACES_META: SourceMeta = {
  id: 'places.baked',
  label: 'Schools, child care, parks and libraries',
  attribution:
    'Contains information licensed under the Open Government Licence – British Columbia and the Open Government Licence – Vancouver',
  licence: 'OGL-BC-2.0, OGL-Vancouver',
};

/** Parks, libraries and community centres are only published here for Vancouver. */
export const VANCOUVER_ONLY_KINDS: readonly PlaceKind[] = ['park', 'library', 'community'];

let cached: Promise<PlacesFile> | null = null;

export function loadPlaces(): Promise<PlacesFile> {
  cached ??= readAsset('public/data/places.json')
    .then((text) => {
      const file = JSON.parse(text) as PlacesFile;
      if (!Array.isArray(file.places)) throw new Error('places file has an unexpected shape');
      return file;
    })
    .catch((err) => {
      cached = null;
      throw err;
    });
  return cached;
}

export function placesNear(file: PlacesFile, centre: LatLng, radiusM: number, perKind = 3): NearbyPlace[] {
  const box = bboxAround(centre, radiusM);
  const found: NearbyPlace[] = [];
  for (const [kind, name, detail, lat, lng] of file.places) {
    if (!withinBBox({ lat, lng }, box)) continue;
    const distanceM = Math.round(haversineM(centre, { lat, lng }));
    if (distanceM <= radiusM) found.push({ kind, name, detail: detail || null, distanceM, lat, lng });
  }
  found.sort((a, b) => a.distanceM - b.distanceM);
  const seen = new Map<string, number>();
  const unique = new Set<string>();
  return found.filter((p) => {
    // The provincial layer lists a facility once per licence.
    const id = `${p.kind}:${p.name}:${p.lat}:${p.lng}`;
    if (unique.has(id)) return false;
    unique.add(id);
    const n = (seen.get(p.kind) ?? 0) + 1;
    seen.set(p.kind, n);
    return n <= perKind;
  });
}
