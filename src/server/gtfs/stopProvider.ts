/**
 * Loads the baked stop index once per process.
 *
 * The default is the JSON index committed under `public/data`, which carries
 * scheduled service per stop. `STOP_INDEX_PATH` may override it with another
 * file or an https URL (JSON or GTFS-style CSV). It is read once per process.
 */
import { config } from '../config.ts';
import { readAsset } from '../assets.ts';
import { parseStopsCsv, parseStopsJson, StopIndex } from './stopIndex.ts';

let cached: Promise<StopIndex> | null = null;

export function loadStopIndex(): Promise<StopIndex> {
  if (!cached) {
    cached = readAsset(config.stops.path)
      .then((text) => new StopIndex(text.trimStart().startsWith('{') ? parseStopsJson(text) : parseStopsCsv(text)))
      .catch((err) => {
        // Do not memoise a failure; the next request should try again.
        cached = null;
        throw err;
      });
  }
  return cached;
}

/** Test seam: inject a fixture index and skip disk/network entirely. */
export function setStopIndex(index: StopIndex): void {
  cached = Promise.resolve(index);
}

export function resetStopIndex(): void {
  cached = null;
}
