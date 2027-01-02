// The catalog's lists: loaded at the same time in the background, kept in memory, and never a reason to fail (Reforge 2.15).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { INDEX_MAX_AGE_MS, catalogSource } from '../src/lib/catalog-source';
import { matchBuild } from '../src/lib/build-match';
import type { ReleaseIndex, ReleaseManifest } from '../src/lib/manifest';

const PUBLIC = join(__dirname, '..', 'public');
const BASE = 'https://catalog.example/';
const read = (p: string) => readFileSync(join(PUBLIC, p), 'utf8');
const index = JSON.parse(read('releases.json')) as ReleaseIndex;
const layoutIndex = existsSync(join(PUBLIC, 'layout-releases.json')) ? JSON.parse(read('layout-releases.json')) as ReleaseIndex : { schema: 1, releases: [] };

/** Serves `public/`; an answer waits until `release()` when `hold` is on, and `down` answers nothing. */
let urls: string[] = [];
let waiting: (() => void)[] = [];
let hold = false;
let down: RegExp | null = null;
let failOnce = '';
let most = 0;
const count = (re: RegExp) => urls.filter((u) => re.test(u)).length;
const release = () => { const w = waiting; waiting = []; w.forEach((f) => f()); };
const settle = () => new Promise((r) => setTimeout(r, 5));

beforeEach(() => {
  urls = []; waiting = []; hold = false; down = null; failOnce = ''; most = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url.slice(BASE.length));
    if (hold) { await new Promise<void>((r) => { waiting.push(r); most = Math.max(most, waiting.length); }); }
    if (down?.test(url)) throw new TypeError('Failed to fetch');
    if (failOnce && url.endsWith(failOnce)) { failOnce = ''; throw new TypeError('Failed to fetch'); }
    try { return new Response(readFileSync(join(PUBLIC, decodeURIComponent(url.slice(BASE.length))))); } catch { return new Response('', { status: 404 }); }
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('preload', () => {
  it('asks for all manifests at the same time, and nothing is asked for again', async () => {
    const src = catalogSource(BASE);
    hold = true;
    const done = src.preload!();
    await settle(); release();                       // both indexes
    await settle();
    expect(most).toBe(index.releases.length + layoutIndex.releases.length);
    hold = false; release();
    await done;
    const n = urls.length;
    await src.index(); await src.layoutIndex();
    for (const r of [...index.releases, ...layoutIndex.releases]) await src.manifest(r.manifest);
    expect(urls).toHaveLength(n);
  });
  it('again: only the indexes, so a new release shows up', async () => {
    const src = catalogSource(BASE);
    await src.preload!();
    urls = [];
    await src.preload!();
    expect([...urls].sort()).toEqual(['layout-releases.json', 'releases.json']);
  });
  it('a reader that comes while it runs waits for the same answer', async () => {
    const src = catalogSource(BASE);
    hold = true;
    const done = src.preload!(), got = src.index();
    await settle(); hold = false; release();
    expect((await got).releases.length).toBe(index.releases.length);
    await done;
    expect(count(/^releases\.json$/)).toBe(1);
  });
  it('without a connection it fails silently, and the lists are read when they are needed', async () => {
    const src = catalogSource(BASE);
    down = /./;
    await expect(src.preload!()).resolves.toBeUndefined();
    await expect(src.index()).rejects.toThrow();
    down = null;
    expect((await src.index()).releases.length).toBe(index.releases.length);
    expect((await src.manifest(index.releases[0].manifest)).tag).toBe(index.releases[0].tag);
  });
  it('a manifest that fails in the background is asked for once more by whoever waits for it', async () => {
    const src = catalogSource(BASE);
    const path = index.releases[0].manifest;
    hold = true;
    const done = src.preload!();
    await settle(); release(); await settle();       // the manifests are under way
    const got = src.manifest(path);
    hold = false; failOnce = path; release();
    expect((await got).tag).toBe(index.releases[0].tag);
    await done;
    expect(urls.filter((u) => u === path)).toHaveLength(2);
  });
});

describe('what is kept in memory', () => {
  it('an index for 10 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const src = catalogSource(BASE);
    await src.index(); await src.index();
    expect(urls).toHaveLength(1);
    vi.setSystemTime(Date.now() + INDEX_MAX_AGE_MS + 1);
    await src.index();
    expect(urls).toHaveLength(2);
  });
  it('a layout, handed out as a copy', async () => {
    const src = catalogSource(BASE);
    const m = await src.manifest(index.releases[0].manifest);
    const e = m.entries.find((x) => x.layout)!;
    const a = await src.layout(m, e.layout!);
    const fields = a.fields.length;
    a.fields.length = 0;
    expect((await src.layout(m, e.layout!)).fields).toHaveLength(fields);
    expect(count(/layouts\//)).toBe(1);
  });
});

describe('the answer stays the same', () => {
  it('matching with and without the lists in memory', async () => {
    const warm = catalogSource(BASE);
    await warm.preload!();
    // the oldest release whose firmware is in this checkout
    const all = await Promise.all(index.releases.map((r) => warm.manifest(r.manifest)));
    const here = (m: ReleaseManifest) => m.entries.find((x) => x.layout && existsSync(join(PUBLIC, 'releases', m.tag, 'hex', x.file)));
    const m = all.filter(here).at(-1)!;
    const e = here(m)!;
    const flash = await warm.hexImage(e, m);
    const other = flash.slice(); other[other.length - 1] ^= 1;                // no catalog hex any more: by its defaults
    for (const f of [flash, other]) {
      const facts = { flash: f, versionString: e.embeddedVersion!, mcu: e.mcu };
      const a = await matchBuild(facts, catalogSource(BASE)), b = await matchBuild(facts, warm);
      expect(b).toEqual(a);
      expect(a.kind).toBe('matched');
    }
  });
});
