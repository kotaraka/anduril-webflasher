/**
 * Which catalog build runs on a light.
 *
 * 1. Identical (add-eeprom-editor D4): the light's flash equals a catalog hex over every byte the
 *    hex defines. A matching version string only picks the candidates; it is never enough.
 * 2. Defaults (add-defaults-match D4, D5): otherwise the default bytes of a layout with the light's
 *    model number and MCU, from full and layout-only releases, occur exactly once in the flash.
 */
import { searchDefaults } from './defaults-match';
import type { FingerprintIndex } from './fingerprints';
import {
  layoutEvidence,
  type AnyReleaseManifest,
  type EepromLayout,
  type LayoutEvidence,
  type LayoutOnlyEntry,
  type ManifestEntry,
  type ReleaseIndex,
  type ReleaseManifest,
} from './manifest';
import { isDateBuild, parseVersionString } from './version';

export interface CatalogSource {
  index(): Promise<ReleaseIndex>;
  /** `layout-releases.json`: releases kept for their layouts only; empty when the catalog has none (add-defaults-match D4). */
  layoutIndex(): Promise<ReleaseIndex>;
  /** A manifest by its index path; for a path from `layoutIndex` it is a `LayoutOnlyManifest`. */
  manifest(path: string): Promise<ReleaseManifest>;
  /** The hex as a flash image from address 0 (gaps 0xFF), checksum-checked. */
  hexImage(entry: ManifestEntry, manifest: ReleaseManifest): Promise<Uint8Array>;
  layout(manifest: Pick<ReleaseManifest, 'tag'>, path: string): Promise<EepromLayout>;
  /**
   * Load the lists (both indexes and every manifest) in the background, all at the same time, so that matching a light
   * waits for none of them. The indexes are read anew on every call. Never rejects: what fails is read again when needed.
   */
  preload?(): Promise<void>;
  /** `fingerprints.json` (add-defaults-match D8); null when the catalog has none. Read only for unknown builds. */
  fingerprints?(): Promise<FingerprintIndex | null>;
}

export type BuildMatch =
  | {
    kind: 'matched';
    /** `identical`: the flash is the entry's hex and the layout an identical build; `defaults` otherwise. */
    evidence: LayoutEvidence;
    /** A layout-only entry (no hex) when the match is by defaults from a layout-only release. */
    entry: ManifestEntry | LayoutOnlyEntry;
    manifest: AnyReleaseManifest;
    layout: EepromLayout;
  }
  /**
   * `no-version`: no version string in flash; `no-match`: no catalog hex equals the flash and no
   * layout's defaults are found; `no-layout`: a hex equals it, without layout, and no defaults are
   * found; `ambiguous`: the defaults of several layouts that disagree are found.
   */
  | { kind: 'unknown'; reason: 'no-version' | 'no-match' | 'no-layout' | 'ambiguous'; entry?: ManifestEntry; manifest?: ReleaseManifest };

export interface FlashFacts {
  flash: Uint8Array;
  versionString: string | null;
  /** The light's MCU (from its signature); without it no match by defaults is tried. */
  mcu: string | null;
}

/** Every byte of `image` equals `flash` at the same address (flash may be longer). */
export function flashEquals(flash: Uint8Array, image: Uint8Array): boolean {
  if (image.length > flash.length) return false;
  for (let i = 0; i < image.length; i++) if (flash[i] !== image[i]) return false;
  return true;
}

interface Candidate {
  entry: ManifestEntry | LayoutOnlyEntry;
  manifest: AnyReleaseManifest;
  layout: EepromLayout;
}

/** Same start, size and fields (name, offset, type, count): the bytes mean the same (D4). */
export function sameStruct(a: EepromLayout, b: EepromLayout): boolean {
  if (a.eepStart !== b.eepStart || a.size !== b.size || a.fields.length !== b.fields.length) return false;
  return a.fields.every((f, i) => {
    const g = b.fields[i];
    return f.name === g.name && f.offset === g.offset && f.type === g.type && f.count === g.count;
  });
}

const days = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/**
 * The candidate whose release date is nearest to `buildDate`; ties go to the newer release. A
 * build without a date (`0.<hash>`) takes the newest release; the candidates share one struct.
 */
function nearest(cands: Candidate[], buildDate: string): Candidate {
  const d = isDateBuild(buildDate) ? days(buildDate) : Infinity;
  const dist = (c: Candidate) => (c.manifest.releaseDate ? Math.abs(days(c.manifest.releaseDate) - d) : Infinity);
  return [...cands].sort((a, b) => dist(a) - dist(b) || (b.manifest.releaseDate ?? '').localeCompare(a.manifest.releaseDate ?? ''))[0];
}

export async function matchBuild(facts: FlashFacts, src: CatalogSource): Promise<BuildMatch> {
  if (!facts.versionString) return { kind: 'unknown', reason: 'no-version' };
  const index = await src.index();
  const manifests: ReleaseManifest[] = [];
  let equalWithoutLayout: { entry: ManifestEntry; manifest: ReleaseManifest } | null = null;
  for (const r of index.releases) {
    const manifest = await src.manifest(r.manifest);
    manifests.push(manifest);
    for (const entry of manifest.entries) {
      if (entry.embeddedVersion !== facts.versionString) continue;
      if (!flashEquals(facts.flash, await src.hexImage(entry, manifest))) continue;
      if (entry.layout) {
        const layout = await src.layout(manifest, entry.layout);
        // the combined layout of a release stands for all builds and never matches a light (add-favourite-settings D1)
        if (!layout.combined) return { kind: 'matched', evidence: layoutEvidence(layout), entry, manifest, layout };
      }
      equalWithoutLayout ??= { entry, manifest };
    }
  }

  const byDefaults = await matchByDefaults(facts, src, manifests);
  if (byDefaults) return byDefaults;
  return equalWithoutLayout
    ? { kind: 'unknown', reason: 'no-layout', ...equalWithoutLayout }
    : { kind: 'unknown', reason: 'no-match' };
}

/** Step 2 (D4): null when no layout's defaults are found. */
async function matchByDefaults(facts: FlashFacts, src: CatalogSource, full: ReleaseManifest[]): Promise<BuildMatch | null> {
  const version = facts.versionString ? parseVersionString(facts.versionString) : null;
  if (!version || !facts.mcu) return null;
  const layoutOnly = await Promise.all((await src.layoutIndex()).releases.map((r) => src.manifest(r.manifest)));
  const all: AnyReleaseManifest[] = [...full, ...(layoutOnly as unknown as AnyReleaseManifest[])];

  // the light's model in every release: their layouts are loaded at the same time, and looked at in this order
  const candidates = await Promise.all(all.flatMap((manifest) => (manifest.entries as (ManifestEntry | LayoutOnlyEntry)[])
    .filter((entry) => entry.modelNumber === version.modelNumber && entry.mcu === facts.mcu && entry.layout)
    .map(async (entry): Promise<Candidate> => ({ entry, manifest, layout: await src.layout(manifest, entry.layout!) }))));
  const found = new Map<string, boolean>();
  const counting: Candidate[] = [];
  for (const c of candidates) {
    if (c.layout.combined) continue;
    let once = found.get(c.layout.defaults);
    if (once === undefined) found.set(c.layout.defaults, (once = searchDefaults(facts.flash, c.layout.defaults).kind === 'once'));
    if (once) counting.push(c);
  }
  if (!counting.length) return null;
  if (!counting.every((c) => sameStruct(c.layout, counting[0].layout))) return { kind: 'unknown', reason: 'ambiguous' };
  return { kind: 'matched', evidence: 'defaults', ...nearest(counting, version.buildDate) };
}
