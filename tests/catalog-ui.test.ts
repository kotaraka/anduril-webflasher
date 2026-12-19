import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { catalogRows, entryStatus, filterRows, statusText } from '../src/ui/catalog-model';
import { sortReleasesNewestFirst, type ManifestEntry, type ReleaseManifest } from '../src/lib/manifest';
import { blinkCounts } from '../src/ui/blink';
import { catalogSource, loadIndex } from '../src/lib/catalog-source';
import { identify } from '../src/workflow/identify';
import { extractVersion } from '../src/lib/version';

const manifest = JSON.parse(readFileSync(join(__dirname, '..', 'public/releases/r2026-10-26/manifest.json'), 'utf8')) as ReleaseManifest;
const rows = catalogRows(manifest);

describe('catalog filter (5.2)', () => {
  it('filtering 0453 leaves one entry', () => {
    const r = filterRows(rows, { query: '0453', mcu: '' });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ modelNumber: '0453', mcu: 'avr32dd20', name: 'fireflies-lume10', vendor: 'fireflies' });
  });

  it('matches model numbers anywhere, so "281" finds 0281 (like "d4" finds d4s)', () => {
    const nums = filterRows(rows, { query: '281', mcu: '' }).map((r) => r.modelNumber);
    expect(nums).toContain('0281');
    expect(nums.every((n) => n.includes('281'))).toBe(true);
  });

  it('filters by name, vendor and MCU, case-insensitive, all terms must match', () => {
    expect(filterRows(rows, { query: 'LUME10', mcu: '' }).map((r) => r.modelNumber)).toEqual(['0453']);
    expect(filterRows(rows, { query: 'wurkkos', mcu: '' }).every((r) => r.vendor === 'wurkkos')).toBe(true);
    expect(filterRows(rows, { query: 'wurkkos', mcu: '' })).toHaveLength(7);
    expect(filterRows(rows, { query: '', mcu: 'avr32dd20' })).toHaveLength(10);
    expect(filterRows(rows, { query: 'hank avr32dd20', mcu: '' })).toHaveLength(6);
    expect(filterRows(rows, { query: 'sofirn', mcu: 'attiny85' }).map((r) => r.modelNumber)).toEqual(['0611', '0612', '0621']);
    expect(filterRows(rows, { query: 'nothing-like-this', mcu: '' })).toEqual([]);
  });

  it('keeps 1632dd20 searchable by its full model number', () => {
    expect(filterRows(rows, { query: '1632dd', mcu: '' }).map((r) => r.modelNumber)).toEqual(['1632dd20']);
  });
});

describe('catalog states (5.3)', () => {
  it('lists every hex plus models without hex', () => {
    expect(rows).toHaveLength(89 + 3);
    expect(rows.filter((r) => r.status === 'no-hex').map((r) => r.name).sort()).toEqual([
      'noctigon-k9.3-tintramp-219', 'noctigon-k9.3-tintramp-fet', 'noctigon-k9.3-tintramp-nofet',
    ]);
  });

  it('classifies UPDI and ISP entries', () => {
    const st = (n: string) => rows.find((r) => r.modelNumber === n)!.status;
    expect(st('0631')).toBe('flashable');      // attiny1616
    expect(st('0453')).toBe('flashable');      // avr32dd20: confirmed on hardware (task 1.3, Emisar DA1K)
    expect(st('0111')).toBe('experimental');   // attiny85 over a USBasp (add-isp-flashing)
    expect(st('0113')).toBe('experimental');   // attiny1634 over a USBasp
  });

  it('says that a flashable ISP entry needs a USBasp, and marks it experimental', () => {
    const row = rows.find((r) => r.modelNumber === '0111')!;
    expect(statusText(row).label).toBe('Flash in browser (experimental)');
    expect(statusText(row).detail).toMatch(/^ISP light: needs a USBasp\. .*not yet been confirmed on real hardware/);
    expect(statusText(rows.find((r) => r.modelNumber === '0631')!).detail).toMatch(/^UPDI light/);
  });

  it('keeps entries the manifest marks download-only as download only', () => {
    const e = manifest.entries.find((x) => x.mcu === 'attiny85')!;
    expect(entryStatus({ ...e, flashable: 'download-only' })).toBe('isp');
  });

  it('marks unverified entries and unknown models', () => {
    const e = manifest.entries[0];
    const bad: ManifestEntry = { ...e, verified: false, embeddedModelNumber: '9999' };
    expect(entryStatus(bad)).toBe('not-verified');
    const m: ReleaseManifest = {
      ...manifest,
      entries: [bad],
      modelsWithoutHex: [],
      hexWithoutModel: [{ file: 'anduril.r2026-10-26.mystery-x1.hex', embeddedVersion: '0999.2026-10-26', embeddedModelNumber: '0999', sha256: 'x' }],
    };
    const r = catalogRows(m);
    expect(r).toHaveLength(2);
    expect(r.find((x) => x.status === 'unknown-model')).toMatchObject({ name: 'mystery-x1', modelNumber: '0999', file: 'anduril.r2026-10-26.mystery-x1.hex' });
    expect(r.find((x) => x.status === 'not-verified')).toBeDefined();
  });

  it('names unknown-model rows from numbered hex names, and falls back to the file name', () => {
    const m: ReleaseManifest = {
      ...manifest,
      entries: [],
      modelsWithoutHex: [],
      hexWithoutModel: [
        { file: 'anduril.m0999.r2026-12-11.acme-x1.hex', embeddedVersion: '0999.2026-12-11', embeddedModelNumber: '0999', sha256: 'x' },
        { file: 'odd-name.hex', embeddedVersion: null, embeddedModelNumber: null, sha256: 'y' },
      ],
    };
    const r = catalogRows(m);
    expect(r.find((x) => x.key === 'anduril.m0999.r2026-12-11.acme-x1.hex')).toMatchObject({ name: 'acme-x1', vendor: 'acme', modelNumber: '0999', status: 'unknown-model' });
    expect(r.find((x) => x.key === 'odd-name.hex')).toMatchObject({ name: 'odd-name', modelNumber: '?', status: 'unknown-model' });
  });

  it('orders releases newest first (default = newest)', () => {
    const list = sortReleasesNewestFirst([
      { tag: 'r2026-08-12', releaseDate: '2026-08-12', hexCount: 1, manifest: 'a' },
      { tag: 'r2026-10-26', releaseDate: '2026-10-26', hexCount: 1, manifest: 'b' },
      { tag: 'r2026-09-12+1', releaseDate: '2026-09-12', hexCount: 1, manifest: 'c' },
    ]);
    expect(list.map((r) => r.tag)).toEqual(['r2026-10-26', 'r2026-09-12+1', 'r2026-08-12']);
  });
});

describe('Version Check blinks', () => {
  it('maps digits, zero and hex letters', () => {
    expect(blinkCounts('0453')).toEqual([0, 4, 5, 3]);
    expect(blinkCounts('1632dd20')).toEqual([1, 6, 3, 2, 13, 13, 2, 0]);
  });
});

describe('layout-only releases are never listed (add-defaults-match 3.4)', () => {
  const base = 'https://catalog.example/';
  const LAYOUT_ONLY = { schema: 1, releases: [{ tag: 'r2025-07-07', releaseDate: '2025-07-07', hexCount: 77, manifest: 'releases/r2025-07-07/manifest.json' }] };
  afterEach(() => vi.unstubAllGlobals());

  it('page and widget read the release list from releases.json only', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      if (url === `${base}layout-releases.json`) return new Response(JSON.stringify(LAYOUT_ONLY));
      if (url === `${base}releases.json`) return new Response(readFileSync(join(__dirname, '..', 'public', 'releases.json')));
      return new Response('', { status: 404 });
    });
    const page = await loadIndex(base);
    const widget = await catalogSource(base).index();
    for (const index of [page, widget]) {
      expect(index.releases.length).toBeGreaterThan(0);
      // r2025-07-07 has firmware on this branch (reforge-2025-releases); a loneoceans set stays layout-only
      expect(index.releases.map((r) => r.tag)).not.toContain('loneoceans-fb58c40');
    }
    expect(urls).not.toContain(`${base}layout-releases.json`);
  });
});

describe('fork sets are never listed or offered (add-fork-layouts 4.3)', () => {
  const base = 'https://catalog.example/';
  const PUBLIC = join(__dirname, '..', 'public');
  afterEach(() => vi.unstubAllGlobals());

  it('release selection, catalog rows and update offers come from releases.json only, though layout-releases.json holds fork sets', async () => {
    vi.stubGlobal('fetch', async (url: string) => {
      const p = join(PUBLIC, url.slice(base.length));
      return existsSync(p) ? new Response(readFileSync(p)) : new Response('', { status: 404 });
    });
    const src = catalogSource(base);
    const forkTags = (await src.layoutIndex()).releases.map((r) => r.tag).filter((t) => t.startsWith('loneoceans-'));
    expect(forkTags.sort()).toEqual(['loneoceans-584d524', 'loneoceans-721ca98', 'loneoceans-7b19a51', 'loneoceans-e1917f5', 'loneoceans-fb58c40']);

    for (const index of [await loadIndex(base), await src.index()]) {
      expect(index.releases.length).toBeGreaterThan(0);
      for (const r of index.releases) {
        expect(forkTags).not.toContain(r.tag);
        const m = (await src.manifest(r.manifest)) as ReleaseManifest & { fork?: unknown };
        expect(m.fork).toBeUndefined();
        expect(m.layoutOnly).toBeUndefined();
        // catalog view: every row is a hex of this upstream release
        const files = new Set([...m.entries.map((e) => e.file), ...m.hexWithoutModel.map((h) => h.file)]);
        expect(catalogRows(m).filter((row) => row.file).every((row) => files.has(row.file!))).toBe(true);
        expect(catalogRows(m).map((row) => row.name)).not.toContain('fireflies-lume-x1-40w');
        // update offer for loneoceans' Lume X1 build: only this release's own hex, never a fork entry
        const id = identify('attiny1616', extractVersion(new TextEncoder().encode('\x000461.0.7b19a51\x00')), m);
        if (id.kind === 'identified') expect(files.has(id.entry.file)).toBe(true);
      }
    }
  });
});
