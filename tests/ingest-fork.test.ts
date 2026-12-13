import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { forkReport, ingestFork, type ForkIngestOptions, type ForkSource } from '../scripts/fork-lib';
import type { BuildResult, ExtractOutput, ForkLayoutBuilder, ForkRepo, SourceInfo } from '../scripts/layout-build';
import type { EepromLayout, LayoutOnlyManifest, ReleaseIndex } from '../src/lib/manifest';
import { toIntelHex } from '../src/lib/ihex';
import { loadLayoutIndex, loadManifest } from '../src/lib/catalog-source';

const REPO = 'https://example.org/demo/anduril.git';
const MODELS = `Models: 3

Model     MCU         Name
-----     ---         ----
0461      attiny1616  fireflies-lume-x1-40w      (X1S, X1L, etc)
0281      avr32dd20   hank-lume-x1 (40W boost)
0111      attiny85    hank-emisar-d4
`;
const FULL = (c: string) => c.padEnd(40, '0');

/** 20 default bytes, different per target and per commit built. */
function defaults(name: string, builtAt: string): Uint8Array {
  const seed = [...`${name}@${builtAt}`].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) & 0xffff, 7);
  return Uint8Array.from({ length: 20 }, (_, i) => (seed + i * 17) & 0xff);
}
const hexStr = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

/** A flash image holding `defaults` and a version string, as Intel HEX. */
function image(def: Uint8Array, version: string): string {
  const v = new TextEncoder().encode(`${version}\0`);
  const data = new Uint8Array(256).fill(0x11);
  data.set(def, 32);
  data.set(v, 128);
  return toIntelHex(data);
}

function extract(name: string, builtAt: string): ExtractOutput {
  return {
    layout: {
      eepStart: 0, marker: 0xa5, size: 20,
      fields: [{ name: 'ramp_style', offset: 0, type: 'u8', count: 1 }, { name: 'lume_thing', offset: 1, type: 'u8', count: 19 }],
      defaults: hexStr(defaults(name, builtAt)),
      facts: { rampSize: 150 },
    },
  };
}

class StubForkBuilder implements ForkLayoutBuilder {
  builds: { commit: string; names: string[]; repo?: ForkRepo }[] = [];
  infos: string[] = [];
  constructor(private readonly models: Record<string, string> = {}) {}
  async build(commit: string, names: string[], _f?: unknown, repo?: ForkRepo) {
    this.builds.push({ commit, names: [...names].sort(), repo });
    return new Map(names.map((n): [string, BuildResult] => [n, { status: 'ok', hex: image(defaults(n, commit), `0000.0.${commit}`), extract: extract(n, commit) }]));
  }
  async sourceInfo(commit: string, _repo: ForkRepo): Promise<SourceInfo> {
    this.infos.push(commit);
    return { models: this.models[commit] ?? MODELS, commit: FULL(commit), license: 'GPL-3.0\n' };
  }
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let out: string;
let files: Map<string, string>;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), 'fork-'));
  files = new Map();
});
afterEach(() => rmSync(out, { recursive: true, force: true }));

/** A hex published by the fork: built at `builtAt`, reporting `version`. */
function publish(file: string, name: string, builtAt: string, version: string, extra: Partial<ForkSource['hex'][number]> = {}) {
  const text = image(defaults(name, builtAt), version);
  const url = `https://example.org/hex/${file}`;
  files.set(url, text);
  return { url, sha256: sha(text), ...extra };
}

const source = (hex: ForkSource['hex']): ForkSource => ({ id: 'demo', name: 'demo/anduril', repository: REPO, page: 'https://example.org/lume/', hex });

function opts(builder: ForkLayoutBuilder, extra: Partial<ForkIngestOptions> = {}): ForkIngestOptions {
  return {
    outDir: out, sourcePath: 'scripts/forks/demo.json', sourceSha256: 'aa'.repeat(32), builder,
    fetchHex: async (url) => new TextEncoder().encode(files.get(url)!),
    ...extra,
  };
}
const read = <T>(...p: string[]) => JSON.parse(readFileSync(join(out, ...p), 'utf8')) as T;

describe('ingestFork', () => {
  it('writes one layout-only set per version commit with fork, no release date and the fork source', async () => {
    const b = new StubForkBuilder();
    const r = await ingestFork(source([
      publish('a.hex', 'fireflies-lume-x1-40w', '584d524', '0461.0.584d524'),
      publish('b.hex', 'hank-lume-x1', '584d524', '0281.0.584d524'),
    ]), opts(b));
    expect(r.tags).toEqual(['demo-584d524']);
    expect(b.builds).toEqual([{ commit: '584d524', names: ['fireflies-lume-x1-40w', 'hank-lume-x1'], repo: { id: 'demo', url: REPO } }]);

    const m = read<LayoutOnlyManifest>('releases', 'demo-584d524', 'manifest.json');
    expect(m).toMatchObject({
      tag: 'demo-584d524', releaseDate: null, layoutOnly: true,
      zip: 'scripts/forks/demo.json', zipSha256: 'aa'.repeat(32),
      fork: { id: 'demo', name: 'demo/anduril', commit: '584d524' },
      source: { release: 'https://example.org/lume/', tree: `https://example.org/demo/anduril/tree/${FULL('584d524')}`, license: 'LICENSE' },
    });
    expect(m.entries.find((e) => e.modelNumber === '0461')).toMatchObject({
      name: 'fireflies-lume-x1-40w', mcu: 'attiny1616', vendor: 'fireflies', embeddedVersion: '0461.0.584d524', layout: 'layouts/fireflies-lume-x1-40w.json',
    });
    const l = read<EepromLayout>('releases', 'demo-584d524', 'layouts', 'fireflies-lume-x1-40w.json');
    expect(l).toMatchObject({ evidence: 'defaults', build: { commit: '584d524' } });
    expect(readFileSync(join(out, 'releases', 'demo-584d524', 'LICENSE'), 'utf8')).toBe('GPL-3.0\n');
    expect(existsSync(join(out, 'releases', 'demo-584d524', 'hex'))).toBe(false);

    const idx = read<ReleaseIndex>('layout-releases.json');
    expect(idx.releases).toEqual([{ tag: 'demo-584d524', releaseDate: null, hexCount: 2, manifest: 'releases/demo-584d524/manifest.json' }]);
    expect(existsSync(join(out, 'releases.json'))).toBe(false);
    expect(r.withoutMeaning).toEqual([{ field: 'lume_thing', entries: ['fireflies-lume-x1-40w', 'hank-lume-x1'] }]);
  });

  it('Version string without a commit: skipped with the reason, the others ingested', async () => {
    const r = await ingestFork(source([
      publish('dated.hex', 'fireflies-lume-x1-40w', '584d524', '0461.2026-12-11'),
      publish('none.hex', 'fireflies-lume-x1-40w', '584d524', 'nothing'),
      publish('ok.hex', 'hank-lume-x1', '584d524', '0281.0.584d524'),
    ]), opts(new StubForkBuilder()));
    expect(r.hex.find((h) => h.file === 'dated.hex')).toMatchObject({ result: 'skipped', note: 'version string 0461.2026-12-11 has no commit' });
    expect(r.hex.find((h) => h.file === 'none.hex')).toMatchObject({ result: 'skipped', note: expect.stringMatching(/^no version string/) });
    expect(r.hex.find((h) => h.file === 'ok.hex')).toMatchObject({ result: 'defaults', name: 'hank-lume-x1' });
    expect(forkReport(source([]), r).join('\n')).toContain('dated.hex: 0461.2026-12-11: skipped: version string 0461.2026-12-11 has no commit');
  });

  it('Checksum differs: stops without writing anything and names the file', async () => {
    const good = publish('ok.hex', 'hank-lume-x1', '584d524', '0281.0.584d524');
    const bad = { ...publish('bad.hex', 'fireflies-lume-x1-40w', '584d524', '0461.0.584d524'), sha256: 'cd'.repeat(32) };
    const b = new StubForkBuilder();
    await expect(ingestFork(source([good, bad]), opts(b))).rejects.toThrow(/^bad\.hex: SHA-256 .* differs/);
    expect(b.builds).toEqual([]);
    expect(existsSync(join(out, 'layout-releases.json'))).toBe(false);
    expect(existsSync(join(out, 'releases'))).toBe(false);
  });

  it("Model not in the fork's MODELS: no layout, named with the reason, kept under hexWithoutModel", async () => {
    const r = await ingestFork(source([
      publish('x.hex', 'fireflies-x', '584d524', '0499.0.584d524'),
      publish('ok.hex', 'hank-lume-x1', '584d524', '0281.0.584d524'),
    ]), opts(new StubForkBuilder()));
    expect(r.hex.find((h) => h.file === 'x.hex')).toMatchObject({ result: 'skipped', note: 'no target for model 0499 in MODELS at 584d524' });
    const m = read<LayoutOnlyManifest>('releases', 'demo-584d524', 'manifest.json');
    expect(m.hexWithoutModel).toEqual([{ file: 'x.hex', embeddedVersion: '0499.0.584d524', embeddedModelNumber: '0499', sha256: files.has('https://example.org/hex/x.hex') ? sha(files.get('https://example.org/hex/x.hex')!) : '' }]);
    expect(m.entries.map((e) => e.name)).toEqual(['hank-lume-x1']);
  });

  it('Hex built from an uncommitted tree: built at the pinned commit, listed under the version commit', async () => {
    const b = new StubForkBuilder();
    const r = await ingestFork(source([
      publish('x1.hex', 'fireflies-lume-x1-40w', 'e1917f5', '0461.0.7b19a51', { buildCommit: 'e1917f5', reason: 'dirty tree' }),
      publish('hank.hex', 'hank-lume-x1', 'e1917f5', '0281.0.7b19a51', { buildCommit: 'e1917f5', reason: 'dirty tree' }),
      publish('6af.hex', 'hank-lume-x1', 'e1917f5', '0281.0.e1917f5'),
    ]), opts(b));
    // MODELS read at the version commits; one build per distinct build commit
    expect(b.infos.sort()).toEqual(['7b19a51', 'e1917f5']);
    expect(b.builds.map((x) => x.commit)).toEqual(['e1917f5']);
    expect(r.tags.sort()).toEqual(['demo-7b19a51', 'demo-e1917f5']);
    const m = read<LayoutOnlyManifest>('releases', 'demo-7b19a51', 'manifest.json');
    expect(m.fork).toEqual({ id: 'demo', name: 'demo/anduril', commit: '7b19a51' });
    expect(m.entries.map((e) => e.embeddedVersion).sort()).toEqual(['0281.0.7b19a51', '0461.0.7b19a51']);
    expect(read<EepromLayout>('releases', 'demo-7b19a51', 'layouts', 'fireflies-lume-x1-40w.json').build.commit).toBe('e1917f5');
    expect(forkReport(source([]), r).join('\n')).toContain('x1.hex: 0461.0.7b19a51 fireflies-lume-x1-40w (built at e1917f5): defaults at 0x20');
  });

  it('Pinned build commit does not match: no layout, named with the reason', async () => {
    const r = await ingestFork(source([
      // built at 7b19a51 really, but pinned to e1917f5: the e1917f5 defaults are not in it
      publish('x1.hex', 'fireflies-lume-x1-40w', '7b19a51', '0461.0.7b19a51', { buildCommit: 'e1917f5', reason: 'wrong guess' }),
    ]), opts(new StubForkBuilder()));
    expect(r.hex[0]).toMatchObject({ result: 'skipped', note: 'no layout: build differs, defaults not found (built at pinned commit e1917f5)' });
    const m = read<LayoutOnlyManifest>('releases', 'demo-7b19a51', 'manifest.json');
    expect(m.entries[0]).toMatchObject({ name: 'fireflies-lume-x1-40w', layoutNote: 'no layout: build differs, defaults not found (built at pinned commit e1917f5)' });
    expect(m.entries[0].layout).toBeUndefined();
  });

  it('does nothing when the sets were made from the same definition, and drops commits the definition no longer names', async () => {
    const a = publish('a.hex', 'hank-lume-x1', '584d524', '0281.0.584d524');
    const c = publish('c.hex', 'hank-lume-x1', '7b19a51', '0281.0.7b19a51');
    await ingestFork(source([a, c]), opts(new StubForkBuilder()));

    const again = new StubForkBuilder();
    let fetched = 0;
    const r = await ingestFork(source([a, c]), opts(again, { fetchHex: async () => { fetched++; return new Uint8Array(); } }));
    expect(r).toMatchObject({ changed: false });
    expect(r.tags.sort()).toEqual(['demo-584d524', 'demo-7b19a51']);
    expect(fetched).toBe(0);
    expect(again.builds).toEqual([]);
    expect(forkReport(source([]), r)[0]).toMatch(/nothing to do/);

    const r2 = await ingestFork(source([a]), opts(new StubForkBuilder(), { sourceSha256: 'bb'.repeat(32) }));
    expect(r2).toMatchObject({ changed: true, tags: ['demo-584d524'], removed: ['demo-7b19a51'] });
    expect(read<ReleaseIndex>('layout-releases.json').releases.map((x) => x.tag)).toEqual(['demo-584d524']);
    expect(existsSync(join(out, 'releases', 'demo-7b19a51'))).toBe(false);
  });

  it('keeps other layout-only releases in the index', async () => {
    writeFileSync(join(out, 'layout-releases.json'), JSON.stringify({ schema: 1, releases: [{ tag: 'r2025-07-07', releaseDate: '2025-07-07', hexCount: 1, manifest: 'releases/r2025-07-07/manifest.json' }] }));
    await ingestFork(source([publish('a.hex', 'hank-lume-x1', '584d524', '0281.0.584d524')]), opts(new StubForkBuilder()));
    expect(read<ReleaseIndex>('layout-releases.json').releases.map((x) => x.tag)).toEqual(['r2025-07-07', 'demo-584d524']);
  });
});

describe('fork manifest round trip (add-fork-layouts 3.2)', () => {
  it('reads back through the page loaders with fork, null release date and the source definition as zip', async () => {
    await ingestFork(source([publish('a.hex', 'hank-lume-x1', '584d524', '0281.0.584d524')]), opts(new StubForkBuilder()));
    vi.stubGlobal('fetch', async (url: string) => {
      const p = join(out, new URL(url).pathname);
      return existsSync(p) ? new Response(readFileSync(p, 'utf8')) : new Response('', { status: 404 });
    });
    try {
      const idx = await loadLayoutIndex('http://site/');
      expect(idx.releases).toEqual([{ tag: 'demo-584d524', releaseDate: null, hexCount: 1, manifest: 'releases/demo-584d524/manifest.json' }]);
      const m = (await loadManifest(idx.releases[0].manifest, 'http://site/')) as unknown as LayoutOnlyManifest;
      expect(m).toEqual(read<LayoutOnlyManifest>('releases', 'demo-584d524', 'manifest.json'));
      expect(m).toMatchObject({ layoutOnly: true, releaseDate: null, fork: { id: 'demo', name: 'demo/anduril', commit: '584d524' }, zip: 'scripts/forks/demo.json' });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
