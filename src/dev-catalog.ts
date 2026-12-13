/**
 * Development only (never in the production build): `?catalog=<mode>` on the page changes what the
 * build match sees of the catalog, so real or fake lights can be made "unknown" for testing
 * (add-host-layout-write 5.1). Flashing, the release list and `?fake=` lights still use the real
 * catalog.
 *
 *   ?catalog=nolayout  every build loses its settings layout: a light running a catalog hex is
 *                      `no-layout` (identified as the catalog build), others `no-match`;
 *                      no layout-only releases, so no match by default values either
 *   ?catalog=nomatch   the catalog has no releases at all: every light is `no-match`, identified
 *                      by its version string only
 *   ?catalog=offline   every catalog read fails with HTTP 503 (catalog error)
 *
 * Works on the main page and on `<anduril-light>` (examples/widget.html), e.g.
 * `examples/widget.html?catalog=nolayout` with a real adapter, or with
 * `&fake=avr32dd20&hex=hank-lume-x1&settings=saved`.
 */
import type { CatalogSource } from './lib/build-match';
import type { ReleaseManifest } from './lib/manifest';

export const DEV_CATALOG_MODES = ['nolayout', 'nomatch', 'offline'] as const;
export type DevCatalogMode = (typeof DEV_CATALOG_MODES)[number];

export function devCatalogMode(search: string): DevCatalogMode | null {
  const v = new URLSearchParams(search).get('catalog');
  return (DEV_CATALOG_MODES as readonly string[]).includes(v ?? '') ? (v as DevCatalogMode) : null;
}

/** `src` as `?catalog=` says, or `src` itself without the parameter. */
export function devCatalog(src: CatalogSource, search: string): CatalogSource {
  const mode = devCatalogMode(search);
  if (!mode) return src;
  // eslint-disable-next-line no-console
  console.info(`dev: catalog mode ${mode} (?catalog=)`);
  const empty = async () => ({ schema: 1 as const, releases: [] });
  switch (mode) {
    case 'nolayout':
      return {
        ...src,
        layoutIndex: empty,
        manifest: async (path) => {
          const m = await src.manifest(path);
          return { ...m, entries: m.entries.map(({ layout: _layout, ...e }) => e) } as ReleaseManifest;
        },
        layout: async () => { throw new Error('HTTP 404 (dev: ?catalog=nolayout)'); },
      };
    case 'nomatch':
      return { ...src, index: empty, layoutIndex: empty, fingerprints: async () => null };
    case 'offline': {
      const fail = async (): Promise<never> => { throw new Error('HTTP 503 (dev: ?catalog=offline)'); };
      return { index: fail, layoutIndex: fail, manifest: fail, hexImage: fail, layout: fail, fingerprints: fail };
    }
  }
}
