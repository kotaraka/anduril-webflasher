/**
 * Fetching the catalog (`releases.json`, manifests, hex files, layouts) from a base URL
 * (add-embeddable-widget D2). The page passes its own directory (`./`); the widget passes the
 * site it was loaded from, or a mirror. No DOM, no storage.
 */
import { parseIntelHex } from './ihex';
import { sha256Hex } from './hash';
import type { EepromLayout, ManifestEntry, ReleaseIndex, ReleaseManifest } from './manifest';
import type { CatalogSource } from './build-match';
import type { FingerprintIndex } from './fingerprints';

/** The page's own catalog: relative to the page. */
export const PAGE_BASE = './';

/** `path` (relative to the site root) below `base`; `base` may be relative or absolute. */
export function catalogUrl(base: string, path: string): string {
  return base.endsWith('/') ? `${base}${path}` : `${base}/${path}`;
}

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

const encodePath = (p: string) => p.split('/').map(encodeURIComponent).join('/');

/** Release directory, relative to the site root. */
export const releaseDir = (m: Pick<ReleaseManifest, 'tag'>) => `releases/${encodeURIComponent(m.tag)}`;
export const hexUrl = (m: ReleaseManifest, file: string, base = PAGE_BASE) =>
  catalogUrl(base, `${releaseDir(m)}/hex/${encodeURIComponent(file)}`);
export const readmeUrl = (m: ReleaseManifest, readme: string, base = PAGE_BASE) =>
  catalogUrl(base, `${releaseDir(m)}/${encodePath(readme)}`);

export const loadIndex = (base = PAGE_BASE) => getJson<ReleaseIndex>(catalogUrl(base, 'releases.json'));

/** `layout-releases.json` (add-defaults-match D3); a catalog without one (HTTP 404) has no layout-only releases. */
export async function loadLayoutIndex(base = PAGE_BASE): Promise<ReleaseIndex> {
  const url = catalogUrl(base, 'layout-releases.json');
  const res = await fetch(url, { cache: 'no-cache' });
  if (res.status === 404) return { schema: 1, releases: [] };
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as ReleaseIndex;
}
/** `fingerprints.json` (add-defaults-match D8); null for a catalog without one (HTTP 404). */
export async function loadFingerprints(base = PAGE_BASE): Promise<FingerprintIndex | null> {
  const url = catalogUrl(base, 'fingerprints.json');
  const res = await fetch(url, { cache: 'no-cache' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return (await res.json()) as FingerprintIndex;
}
/** `path` as the index gives it: relative to the site root. */
export const loadManifest = (path: string, base = PAGE_BASE) => getJson<ReleaseManifest>(catalogUrl(base, path));

/** Fetch a catalog hex, check its SHA-256 against the manifest, return the flash image from offset 0. */
export async function loadHexImage(entry: ManifestEntry, m: ReleaseManifest, base = PAGE_BASE): Promise<Uint8Array> {
  const res = await fetch(hexUrl(m, entry.file, base));
  if (!res.ok) throw new Error(`${entry.file}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const sum = await sha256Hex(bytes);
  if (sum !== entry.sha256) throw new Error(`${entry.file} does not match the catalog checksum; not flashing.`);
  const img = parseIntelHex(new TextDecoder().decode(bytes));
  if (img.address !== 0) throw new Error(`${entry.file} does not start at address 0.`);
  return img.data;
}

/** Layout of a catalog entry (add-eeprom-editor D3); `path` is relative to the release directory. */
export const loadLayout = (m: Pick<ReleaseManifest, 'tag'>, path: string, base = PAGE_BASE) =>
  getJson<EepromLayout>(catalogUrl(base, `${releaseDir(m)}/${encodePath(path)}`));

/** How long an index is used before it is read again: a new release shows up on a page that stays open. */
export const INDEX_MAX_AGE_MS = 10 * 60_000;

/**
 * Answers kept in memory by key. A failed one is not kept: whoever waited for it asks once more, and so does the next call.
 */
function keeper<T>(maxAge = Infinity) {
  const kept = new Map<string, { answer: Promise<T>; at: number }>();
  const ask = (key: string, load: () => Promise<T>): Promise<T> => {
    const c = { answer: load(), at: Date.now() };
    kept.set(key, c);
    c.answer.catch(() => { if (kept.get(key) === c) kept.delete(key); });
    return c.answer;
  };
  return {
    ask,
    get: (key: string, load: () => Promise<T>): Promise<T> => {
      const c = kept.get(key);
      if (!c || Date.now() - c.at > maxAge) return ask(key, load);
      return c.answer.catch(() => kept.get(key)?.answer ?? ask(key, load));
    },
  };
}

/**
 * The catalog below `base` as the build matcher reads it. Manifests and layouts are kept per path, the indexes for
 * `INDEX_MAX_AGE_MS`; `preload()` gets the indexes anew, and the manifests not here yet.
 */
export function catalogSource(base: string): CatalogSource {
  const indexes = keeper<ReleaseIndex>(INDEX_MAX_AGE_MS);
  const manifests = keeper<ReleaseManifest>();
  const layouts = keeper<EepromLayout>();
  const full = () => loadIndex(base);
  const layoutOnly = () => loadLayoutIndex(base);
  const manifest = (path: string) => manifests.get(path, () => loadManifest(path, base));
  const all = async (index: Promise<ReleaseIndex>) => {
    try {
      await Promise.all((await index).releases.map((r) => manifest(r.manifest).catch(() => undefined)));
    } catch { /* read again when needed */ }
  };
  return {
    index: () => indexes.get('full', full),
    layoutIndex: () => indexes.get('layouts', layoutOnly),
    manifest,
    hexImage: (entry, m) => loadHexImage(entry, m, base),
    // a copy for everyone: hosts get the layout with what was read
    layout: async (m, path) => JSON.parse(JSON.stringify(await layouts.get(`${m.tag}/${path}`, () => loadLayout(m, path, base)))) as EepromLayout,
    fingerprints: () => loadFingerprints(base),
    preload: async () => { await Promise.all([all(indexes.ask('full', full)), all(indexes.ask('layouts', layoutOnly))]); },
  };
}
