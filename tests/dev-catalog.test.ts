import { describe, expect, it } from 'vitest';
import { devCatalog, devCatalogMode } from '../src/dev-catalog';
import type { CatalogSource } from '../src/lib/build-match';
import type { ReleaseManifest } from '../src/lib/manifest';

const index = { schema: 1 as const, releases: [{ tag: 'r1', releaseDate: null, hexCount: 1, manifest: 'releases/r1/manifest.json' }] };
const manifest = { tag: 'r1', entries: [{ name: 'a', layout: 'layouts/a.json' }] } as unknown as ReleaseManifest;
const src: CatalogSource = {
  index: async () => index,
  layoutIndex: async () => index,
  manifest: async () => manifest,
  hexImage: async () => new Uint8Array([1]),
  layout: async () => ({}) as never,
  fingerprints: async () => ({}) as never,
};

describe('dev catalog modes (?catalog=)', () => {
  it('leaves the catalog alone without the parameter or with an unknown mode', () => {
    expect(devCatalog(src, '')).toBe(src);
    expect(devCatalog(src, '?catalog=junk')).toBe(src);
    expect(devCatalogMode('?fake=avr32dd20&catalog=nomatch')).toBe('nomatch');
  });

  it('nolayout: manifests lose their layouts, no layout-only releases, layouts fail', async () => {
    const c = devCatalog(src, '?catalog=nolayout');
    expect((await c.manifest('x')).entries[0]).not.toHaveProperty('layout');
    expect((await c.layoutIndex()).releases).toEqual([]);
    expect((await c.index()).releases).toHaveLength(1);
    await expect(c.layout(manifest, 'layouts/a.json')).rejects.toThrow(/404/);
  });

  it('nomatch: no releases and no fingerprints', async () => {
    const c = devCatalog(src, '?catalog=nomatch');
    expect((await c.index()).releases).toEqual([]);
    expect((await c.layoutIndex()).releases).toEqual([]);
    expect(await c.fingerprints!()).toBeNull();
  });

  it('offline: every read fails with HTTP 503', async () => {
    const c = devCatalog(src, '?catalog=offline');
    await expect(c.index()).rejects.toThrow(/HTTP 503/);
    await expect(c.manifest('x')).rejects.toThrow(/HTTP 503/);
  });
});
