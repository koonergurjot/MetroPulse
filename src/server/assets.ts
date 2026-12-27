/**
 * Reads files baked into the deploy (`public/data/*`).
 *
 * Node reads them from disk. Workers have no filesystem, so `worker.ts`
 * installs a reader backed by the static-assets binding. An https URL is
 * fetched directly in either runtime.
 */
import { fetchText } from './http.ts';

type AssetReader = (path: string) => Promise<string>;

let reader: AssetReader | null = null;

export function setAssetReader(next: AssetReader | null): void {
  reader = next;
}

export async function readAsset(path: string): Promise<string> {
  if (/^https?:\/\//.test(path)) return await fetchText(path, { timeoutMs: 8_000, retries: 1 });
  if (reader) return await reader(path.replace(/^public\//, '/'));
  // Dynamic import keeps `node:fs` out of edge bundles, which reject it.
  const { readFile } = await import('node:fs/promises');
  return await readFile(path, 'utf8');
}
