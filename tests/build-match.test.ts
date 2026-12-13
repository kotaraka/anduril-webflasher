import { describe, expect, it } from 'vitest';
import { flashEquals, matchBuild, type CatalogSource } from '../src/lib/build-match';
import type { EepromLayout, ManifestEntry, ReleaseIndex, ReleaseManifest } from '../src/lib/manifest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseIntelHex } from '../src/lib/ihex';
import { fixture } from './helpers';
import { searchDefaults } from '../src/lib/defaults-match';

const LAYOUT = { schema: 1, eepStart: 0, marker: 0xa5, size: 1, fields: [], defaults: '00', build: { commit: 'x', toolchain: 'y' } } as EepromLayout;

function entry(name: string, version: string, layout?: string): ManifestEntry {
  return { file: `anduril.${name}.hex`, name, vendor: 'v', modelNumber: version.split('.')[0], mcu: 'avr32dd20', flashable: 'updi',
    embeddedVersion: version, embeddedModelNumber: version.split('.')[0], verified: true, sha256: '', ...(layout ? { layout } : {}) };
}
function manifest(tag: string, entries: ManifestEntry[]): ReleaseManifest {
  return { schema: 1, tag, releaseDate: null, zip: '', zipSha256: '', source: { release: '', tree: '', license: '' }, entries, modelsWithoutHex: [], hexWithoutModel: [] };
}

/** Catalog whose hex images are given per release/entry name. */
function source(releases: { m: ReleaseManifest; hex: Record<string, number[]> }[]) {
  const fetched: string[] = [];
  const src: CatalogSource = {
    index: async () => ({ schema: 1, releases: releases.map((r) => ({ tag: r.m.tag, releaseDate: null, hexCount: 0, manifest: r.m.tag })) }),
    layoutIndex: async () => ({ schema: 1, releases: [] }),
    manifest: async (path) => releases.find((r) => r.m.tag === path)!.m,
    hexImage: async (e, m) => { fetched.push(`${m.tag}/${e.name}`); return Uint8Array.from(releases.find((r) => r.m.tag === m.tag)!.hex[e.name]); },
    layout: async () => LAYOUT,
  };
  return { src, fetched };
}

const FLASH = Uint8Array.from([1, 2, 3, 4, 0xff, 0xff, 0xff, 0xff]);

describe('flashEquals', () => {
  it('compares the bytes of the image only', () => {
    expect(flashEquals(FLASH, Uint8Array.from([1, 2, 3, 4]))).toBe(true);
    expect(flashEquals(FLASH, Uint8Array.from([1, 2, 3, 5]))).toBe(false);
    expect(flashEquals(Uint8Array.from([1]), Uint8Array.from([1, 2]))).toBe(false);
  });
});

describe('matchBuild', () => {
  const newer = manifest('r2', [entry('a', '0281.2026-10-26', 'layouts/a.json'), entry('b', '0453.2026-10-26', 'layouts/b.json')]);
  const older = manifest('r1', [entry('a', '0281.2026-09-12', 'layouts/a.json'), entry('c', '0281.2026-09-12')]);

  it('matches the hex whose bytes equal the flash', async () => {
    const { src, fetched } = source([{ m: newer, hex: { a: [1, 2, 3, 4], b: [9] } }]);
    const r = await matchBuild({ flash: FLASH, versionString: '0281.2026-10-26', mcu: 'avr32dd20' }, src);
    expect(r).toMatchObject({ kind: 'matched', entry: { name: 'a' }, manifest: { tag: 'r2' }, layout: LAYOUT });
    expect(fetched).toEqual(['r2/a']);
  });

  it('treats the same version string with other flash as unknown', async () => {
    const { src } = source([{ m: newer, hex: { a: [1, 2, 3, 9], b: [9] } }]);
    expect(await matchBuild({ flash: FLASH, versionString: '0281.2026-10-26', mcu: 'avr32dd20' }, src)).toEqual({ kind: 'unknown', reason: 'no-match' });
  });

  it('finds a match in a release other than the newest', async () => {
    const { src } = source([{ m: newer, hex: { a: [7], b: [9] } }, { m: older, hex: { a: [1, 2, 3, 4], c: [1] } }]);
    expect(await matchBuild({ flash: FLASH, versionString: '0281.2026-09-12', mcu: 'avr32dd20' }, src)).toMatchObject({ kind: 'matched', manifest: { tag: 'r1' } });
  });

  it('reports an equal hex without layout as unknown', async () => {
    const { src } = source([{ m: older, hex: { a: [5], c: [1, 2, 3, 4] } }]);
    expect(await matchBuild({ flash: FLASH, versionString: '0281.2026-09-12', mcu: 'avr32dd20' }, src)).toMatchObject({ kind: 'unknown', reason: 'no-layout', entry: { name: 'c' } });
  });

  it('is unknown without a version string and fetches nothing', async () => {
    const { src, fetched } = source([{ m: newer, hex: { a: [1, 2, 3, 4], b: [] } }]);
    expect(await matchBuild({ flash: FLASH, versionString: null, mcu: 'avr32dd20' }, src)).toEqual({ kind: 'unknown', reason: 'no-version' });
    expect(fetched).toEqual([]);
  });

  it('never matches the combined layout (add-favourite-settings 1.3)', async () => {
    const m = { ...manifest('r2', [entry('a', '0281.2026-10-26', 'settings-combined.json')]), settingsCombined: 'settings-combined.json' };
    const src: CatalogSource = {
      ...source([{ m, hex: { a: [1, 2, 3, 4] } }]).src,
      layout: async () => ({ ...LAYOUT, combined: true }),
    };
    expect(await matchBuild({ flash: FLASH, versionString: '0281.2026-10-26', mcu: 'avr32dd20' }, src)).toMatchObject({ kind: 'unknown', reason: 'no-layout', entry: { name: 'a' } });
  });

  it('ignores settingsCombined of a release when matching entries', async () => {
    const m = { ...newer, settingsCombined: 'settings-combined.json' };
    const loaded: string[] = [];
    const src: CatalogSource = { ...source([{ m, hex: { a: [1, 2, 3, 4], b: [9] } }]).src, layout: async (_m, p) => { loaded.push(p); return LAYOUT; } };
    expect(await matchBuild({ flash: FLASH, versionString: '0281.2026-10-26', mcu: 'avr32dd20' }, src)).toMatchObject({ kind: 'matched', entry: { name: 'a' } });
    expect(loaded).toEqual(['layouts/a.json']);
  });
});

describe('matchBuild by defaults (add-defaults-match 4.2)', () => {
  const D = Array.from({ length: 20 }, (_, i) => (i * 29 + 7) & 0xff);
  const hexOf = (b: number[]) => b.map((x) => x.toString(16).padStart(2, '0')).join('');
  const layoutWith = (defaults: number[], extra: Partial<EepromLayout> = {}): EepromLayout => ({
    schema: 2, eepStart: 0, marker: 0xa5, size: defaults.length, defaults: hexOf(defaults), build: { commit: 'x', toolchain: 'y' },
    fields: [{ name: 'ramp_style', offset: 0, type: 'u8', count: defaults.length }], ...extra,
  });
  /** Vendor-like flash: version string `0281.2025-11-02`, the defaults `times` times, no catalog hex. */
  const vendorFlash = (defaults: number[], times = 1) => {
    const bytes = [...new TextEncoder().encode('xx0281.2025-11-02xx')];
    for (let t = 0; t < times; t++) bytes.push(0x11, ...defaults, 0x22);
    return Uint8Array.from([...bytes, ...Array(16).fill(0xff)]);
  };
  const dated = (tag: string, date: string, entries: ManifestEntry[]) => ({ ...manifest(tag, entries), releaseDate: date });

  /** Full and layout-only releases; layouts per `<tag>/<path>`. */
  function catalog(full: ReleaseManifest[], layoutOnly: ReleaseManifest[], layouts: Record<string, EepromLayout>, hex: Record<string, number[]> = {}) {
    const loaded: string[] = [];
    const idx = (ms: ReleaseManifest[]) => ({ schema: 1 as const, releases: ms.map((m) => ({ tag: m.tag, releaseDate: m.releaseDate, hexCount: 0, manifest: m.tag })) });
    const src: CatalogSource = {
      index: async () => idx(full),
      layoutIndex: async () => idx(layoutOnly),
      manifest: async (p) => [...full, ...layoutOnly].find((m) => m.tag === p)!,
      hexImage: async (e, m) => Uint8Array.from(hex[`${m.tag}/${e.name}`] ?? [0x99]),
      layout: async (m, p) => { loaded.push(`${m.tag}/${p}`); return layouts[`${m.tag}/${p}`]; },
    };
    return { src, loaded };
  }
  const lume = (version: string, mcu = 'avr32dd20') => ({ ...entry('lume', version, 'layouts/lume.json'), mcu });

  it('matches vendor firmware by a layout\'s defaults, from a layout-only release', async () => {
    const old = dated('r2025-07-07', '2025-07-07', [lume('0281.2025-07-07')]);
    const { src } = catalog([], [old], { 'r2025-07-07/layouts/lume.json': layoutWith(D) });
    const r = await matchBuild({ flash: vendorFlash(D), versionString: '0281.2025-11-02', mcu: 'avr32dd20' }, src);
    expect(r).toMatchObject({ kind: 'matched', evidence: 'defaults', entry: { name: 'lume' }, manifest: { tag: 'r2025-07-07' } });
  });

  it('does not use layouts of another model number or MCU', async () => {
    const other = dated('r1', '2025-07-07', [{ ...lume('0453.2025-07-07'), modelNumber: '0453' }, { ...lume('0281.2025-07-07', 'attiny1616'), name: 'lume-1616', layout: 'layouts/lume-1616.json' }]);
    const { src } = catalog([other], [], { 'r1/layouts/lume.json': layoutWith(D), 'r1/layouts/lume-1616.json': layoutWith(D) });
    expect(await matchBuild({ flash: vendorFlash(D), versionString: '0281.2025-11-02', mcu: 'avr32dd20' }, src)).toEqual({ kind: 'unknown', reason: 'no-match' });
  });

  it('does not use defaults found twice', async () => {
    const { src } = catalog([dated('r1', '2025-07-07', [lume('0281.2025-07-07')])], [], { 'r1/layouts/lume.json': layoutWith(D) });
    expect(await matchBuild({ flash: vendorFlash(D, 2), versionString: '0281.2025-11-02', mcu: 'avr32dd20' }, src)).toEqual({ kind: 'unknown', reason: 'no-match' });
  });

  it('of several agreeing layouts takes the release nearest to the build date (ties: newer)', async () => {
    const D2 = [...D.slice(0, 19), 0x55]; // other defaults, same struct
    const flash = Uint8Array.from([...vendorFlash(D), 0x33, ...D2, 0x33]);
    const a = dated('r2025-07-07', '2025-07-07', [lume('0281.2025-07-07')]);
    const b = dated('r2026-09-12', '2026-09-12', [lume('0281.2026-09-12')]);
    const layouts = { 'r2025-07-07/layouts/lume.json': layoutWith(D), 'r2026-09-12/layouts/lume.json': layoutWith(D2) };
    const near = await matchBuild({ flash, versionString: '0281.2025-11-02', mcu: 'avr32dd20' }, catalog([b], [a], layouts).src);
    expect(near).toMatchObject({ kind: 'matched', evidence: 'defaults', manifest: { tag: 'r2025-07-07' } });
    const later = await matchBuild({ flash, versionString: '0281.2026-08-01', mcu: 'avr32dd20' }, catalog([b], [a], layouts).src);
    expect(later).toMatchObject({ manifest: { tag: 'r2026-09-12' } });
    // equally far from both: the newer release
    const tie = await matchBuild({ flash, versionString: '0281.2026-02-08', mcu: 'avr32dd20' }, catalog([b], [a], layouts).src);
    expect(tie).toMatchObject({ manifest: { tag: 'r2026-09-12' } });
  });

  it('matches a build without release tags (MODEL.0.<hash>) by defaults, newest release first', async () => {
    const bytes = [...new TextEncoder().encode('xx0461.0.7b19a51\0'), 0x11, ...D, 0x22, ...Array(16).fill(0xff)];
    const a = dated('r-old', '2026-02-26', [{ ...lume('0461.2026-02-26', 'attiny1616'), modelNumber: '0461' }]);
    const b = dated('loneoceans', '2026-10-22', [{ ...lume('0461.2026-10-22', 'attiny1616'), modelNumber: '0461' }]);
    const layouts = { 'r-old/layouts/lume.json': layoutWith(D), 'loneoceans/layouts/lume.json': layoutWith(D) };
    const r = await matchBuild({ flash: Uint8Array.from(bytes), versionString: '0461.0.7b19a51', mcu: 'attiny1616' }, catalog([], [a, b], layouts).src);
    expect(r).toMatchObject({ kind: 'matched', evidence: 'defaults', manifest: { tag: 'loneoceans' } });
  });

  it('is ambiguous when the found layouts disagree', async () => {
    const D2 = [...D.slice(0, 19), 0x55];
    const flash = Uint8Array.from([...vendorFlash(D), 0x33, ...D2, 0x33]);
    const a = dated('r1', '2025-07-07', [lume('0281.2025-07-07')]);
    const b = dated('r2', '2026-09-12', [lume('0281.2026-09-12')]);
    const shifted = layoutWith(D2, { fields: [{ name: 'ramp_style', offset: 0, type: 'u8', count: 19 }, { name: 'x', offset: 19, type: 'u8', count: 1 }] });
    const { src } = catalog([a, b], [], { 'r1/layouts/lume.json': layoutWith(D), 'r2/layouts/lume.json': shifted });
    expect(await matchBuild({ flash, versionString: '0281.2025-11-02', mcu: 'avr32dd20' }, src)).toEqual({ kind: 'unknown', reason: 'ambiguous' });
  });

  it('a release hex whose layout is a defaults match gives evidence defaults', async () => {
    const m = dated('r2026-09-12', '2026-09-12', [lume('0281.2026-09-12')]);
    const { src } = catalog([m], [], { 'r2026-09-12/layouts/lume.json': layoutWith(D, { evidence: 'defaults' }) }, { 'r2026-09-12/lume': [1, 2, 3, 4] });
    expect(await matchBuild({ flash: FLASH, versionString: '0281.2026-09-12', mcu: 'avr32dd20' }, src))
      .toMatchObject({ kind: 'matched', evidence: 'defaults', entry: { name: 'lume' } });
    const { src: src2 } = catalog([m], [], { 'r2026-09-12/layouts/lume.json': layoutWith(D) }, { 'r2026-09-12/lume': [1, 2, 3, 4] });
    expect(await matchBuild({ flash: FLASH, versionString: '0281.2026-09-12', mcu: 'avr32dd20' }, src2)).toMatchObject({ evidence: 'identical' });
  });

  it('tries no defaults search without a version string or MCU', async () => {
    const { src, loaded } = catalog([dated('r1', '2025-07-07', [lume('0281.2025-07-07')])], [], { 'r1/layouts/lume.json': layoutWith(D) });
    expect(await matchBuild({ flash: vendorFlash(D), versionString: null, mcu: 'avr32dd20' }, src)).toEqual({ kind: 'unknown', reason: 'no-version' });
    expect(await matchBuild({ flash: vendorFlash(D), versionString: 'garbage', mcu: 'avr32dd20' }, src)).toEqual({ kind: 'unknown', reason: 'no-match' });
    expect(await matchBuild({ flash: vendorFlash(D), versionString: '0281.2025-11-02', mcu: null }, src)).toEqual({ kind: 'unknown', reason: 'no-match' });
    expect(loaded).toEqual([]);
  });

  it('keeps no-layout for an equal hex without layout when no defaults are found', async () => {
    const m = dated('r1', '2025-07-07', [entry('c', '0281.2025-07-07')]);
    const { src } = catalog([m], [], {}, { 'r1/c': [1, 2, 3, 4] });
    expect(await matchBuild({ flash: FLASH, versionString: '0281.2025-07-07', mcu: 'avr32dd20' }, src)).toMatchObject({ kind: 'unknown', reason: 'no-layout', entry: { name: 'c' } });
  });
});

describe('matchBuild: loneoceans builds against the catalog with the fork sets (add-fork-layouts 4.1)', () => {
  const ROOT = join(import.meta.dirname, '..', 'public');
  const json = <T>(p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8')) as T;
  const real: CatalogSource = {
    index: async () => json<ReleaseIndex>('releases.json'),
    layoutIndex: async () => json<ReleaseIndex>('layout-releases.json'),
    manifest: async (p) => json<ReleaseManifest>(p),
    hexImage: async (e, m) => parseIntelHex(readFileSync(join(ROOT, 'releases', m.tag, 'hex', e.file), 'utf8')).data,
    layout: async (m, p) => json<EepromLayout>(`releases/${m.tag}/${p}`),
  };
  const FLASH_SIZE: Record<string, number> = { attiny1616: 16384, avr32dd20: 32768, attiny85: 8192 };
  const flashOf = (hex: string, mcu: string) => {
    const flash = new Uint8Array(FLASH_SIZE[mcu]).fill(0xff);
    flash.set(parseIntelHex(hex).data);
    return flash;
  };

  it.each([
    ['anduril.fireflies-lume-x1-40w-2026-02-18.hex', '0461.0.7b19a51', 'attiny1616', 'fireflies-lume-x1-40w', '7b19a51'],
    ['anduril.fireflies-lume-x1-avr32dd20-2026-02-18.hex', '0462.0.7b19a51', 'avr32dd20', 'fireflies-lume-x1-avr32dd20', '7b19a51'],
    ['anduril.fireflies-e12c-2024-01-20.hex', '0445.0.fb58c40', 'attiny85', 'fireflies-e12c', 'fb58c40'],
  ])('%s is matched by defaults with the fork layout', async (file, versionString, mcu, name, commit) => {
    const r = await matchBuild({ flash: flashOf(fixture('loneoceans', file), mcu), versionString, mcu }, real);
    expect(r).toMatchObject({
      kind: 'matched', evidence: 'defaults', entry: { name, embeddedVersion: versionString },
      manifest: { tag: `loneoceans-${commit}`, releaseDate: null, fork: { id: 'loneoceans', name: 'loneoceans/anduril', commit } },
    });
  });

  it.each([
    ['anduril.m0461.r2026-12-11.fireflies-lume-x1-attiny1616.hex', '0461.2026-12-11', 'attiny1616', 'fireflies-lume-x1-attiny1616', 'fireflies-lume-x1-40w'],
    ['anduril.m0462.r2026-12-11.fireflies-lume-x1-avr32dd20.hex', '0462.2026-12-11', 'avr32dd20', 'fireflies-lume-x1-avr32dd20', 'fireflies-lume-x1-avr32dd20'],
    ['anduril.m0281.r2026-12-11.hank-lume-x1.hex', '0281.2026-12-11', 'avr32dd20', 'hank-lume-x1', 'hank-lume-x1'],
  ])('upstream %s still matches its upstream layout, and the fork defaults are not in it', async (file, versionString, mcu, name, forkName) => {
    const flash = flashOf(readFileSync(join(ROOT, 'releases', 'r2026-12-11', 'hex', file), 'utf8'), mcu);
    const r = await matchBuild({ flash, versionString, mcu }, real);
    expect(r).toMatchObject({ kind: 'matched', evidence: 'identical', entry: { name }, manifest: { tag: 'r2026-12-11' } });
    expect((r as { manifest: { fork?: unknown } }).manifest.fork).toBeUndefined();
    const fork = json<EepromLayout>(`releases/loneoceans-7b19a51/layouts/${forkName}.json`);
    expect(searchDefaults(flash, fork.defaults)).toEqual({ kind: 'none' });
  });
});
