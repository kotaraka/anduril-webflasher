import type { Flashable } from './mcu';

/** One hex file of a release (design D4). */
export interface ManifestEntry {
  file: string;
  name: string;
  vendor: string;
  modelNumber: string;
  mcu: string;
  flashable: Flashable;
  /** Version string as stored in the hex, e.g. `0453.2026-10-26`; null if none/ambiguous. */
  embeddedVersion: string | null;
  /** Decoded model number from the embedded version string. */
  embeddedModelNumber: string | null;
  /** Embedded model number equals the MODELS model number. */
  verified: boolean;
  sha256: string;
  /** Path relative to the release directory, e.g. `readme/readme.fireflies-lume10.md`. */
  readme?: string;
  note?: string;
  /** EEPROM settings layout, path relative to the release directory (add-eeprom-editor D3). */
  layout?: string;
  /** Why the entry has no layout (build differs, build failed, unsupported field, ...). */
  layoutNote?: string;
}

export type FieldType = 'u8' | 'i8' | 'u16';

export interface LayoutField {
  /** C member name of Anduril's `Config`, e.g. `ramp_ceils`. */
  name: string;
  /** Byte offset in the struct; the EEPROM address is `eepStart + 1 + offset`. */
  offset: number;
  type: FieldType;
  /** Element count; 1 for scalars. */
  count: number;
  /** Combined layout only: how many builds have the field (add-favourite-settings D1). */
  builds?: number;
}

/** One enumerator of a build, as the build spells it (`lightning_storm_e`, `CM_CH1`). */
export interface BuildFactItem {
  name: string;
  value: number;
  /** Combined layout only: how many builds have the entry (add-favourite-settings D1). */
  builds?: number;
}

/**
 * Facts of a build that give settings their meaning (add-settings-semantics D1, D2). Read from
 * the build's debug info at ingest; a list the build does not have is absent.
 */
export interface BuildFacts {
  /** Number of ramp levels (`pwm1_levels` count). */
  rampSize: number;
  /** `enum channel_modes_e`, without `NUM_CHANNEL_MODES`. */
  channelModes?: BuildFactItem[];
  /** The strobe enum (with `strobe_mode_END`), in build order, without the sentinel. */
  strobeModes?: BuildFactItem[];
  /** The aux pattern enum (with `aux_num_modes_e`), without the sentinel. */
  auxPatterns?: BuildFactItem[];
  /** The aux RGB colour enum (with `aux_rgb_num_colors_e`), without the sentinel. */
  auxColours?: BuildFactItem[];
}

/** `layouts/<name>.json` of a release (add-eeprom-editor D3; schema 2 adds `facts`). */
export interface EepromLayout {
  schema: 1 | 2;
  /** EEPROM offset of the marker byte; the struct follows it. */
  eepStart: number;
  /** Anduril's EEP_MARKER (0xA5). */
  marker: number;
  /** sizeof(Config). */
  size: number;
  fields: LayoutField[];
  /** The build's defaults (the `cfg` initializer) as lowercase hex, `size` bytes. */
  defaults: string;
  build: { commit: string; toolchain: string };
  /** Schema 2: the build's facts. Without them the page shows raw values (D2). */
  facts?: BuildFacts;
  /**
   * The combined layout of a release (add-favourite-settings D1): stands for all builds, is never
   * matched to a light and never written. Its offsets and fact numbers are synthetic.
   */
  combined?: true;
  /** Combined layout only: the number of builds it combines. */
  builds?: number;
  /**
   * How the layout was tied to its hex (add-defaults-match D1): `identical` when the build
   * reproduces the published hex, `defaults` when only the build's defaults occur once in it.
   * Missing on layouts written before; read it with `layoutEvidence`.
   */
  evidence?: LayoutEvidence;
}

export type LayoutEvidence = 'identical' | 'defaults';

/** A layout's evidence level; layouts without the field were written under the identical rule. */
export function layoutEvidence(l: Pick<EepromLayout, 'evidence'>): LayoutEvidence {
  return l.evidence ?? 'identical';
}

export interface UnmatchedHex {
  file: string;
  embeddedVersion: string | null;
  embeddedModelNumber: string | null;
  sha256: string;
}

export interface ModelWithoutHex {
  modelNumber: string;
  mcu: string;
  name: string;
  vendor: string;
  note?: string;
}

export interface ReleaseManifest {
  schema: 1;
  tag: string;
  releaseDate: string | null;
  zip: string;
  zipSha256: string;
  source: {
    release: string;
    tree: string;
    /** Upstream LICENSE copied next to the manifest. */
    license: string;
  };
  entries: ManifestEntry[];
  /** Combined settings layout of all entry layouts, path relative to the release directory (add-favourite-settings D1). */
  settingsCombined?: string;
  modelsWithoutHex: ModelWithoutHex[];
  hexWithoutModel: UnmatchedHex[];
  /** Never set on a full release; see `LayoutOnlyManifest`. */
  layoutOnly?: undefined;
}

/** Entry of a layout-only release: no hex file, checksum or readme is kept (add-defaults-match D3). */
export type LayoutOnlyEntry = Omit<ManifestEntry, 'file' | 'sha256' | 'readme'>;

/**
 * Manifest of a layout-only release (add-defaults-match D3): an older release kept for its
 * layouts only, listed in `layout-releases.json`, never offered for flashing.
 */
export interface LayoutOnlyManifest extends Omit<ReleaseManifest, 'entries' | 'layoutOnly'> {
  layoutOnly: true;
  entries: LayoutOnlyEntry[];
  /**
   * Set when the layouts come from a fork of Anduril (add-fork-layouts D4): `commit` is the commit
   * the version strings of its hex files name. `releaseDate` is then null, and `zip` /
   * `zipSha256` hold the path and SHA-256 of the fork's source definition.
   */
  fork?: ForkOrigin;
}

/** The fork a layout-only set was built from (add-fork-layouts D4). */
export interface ForkOrigin {
  /** Source definition id, e.g. `loneoceans`. */
  id: string;
  /** Human name, e.g. `loneoceans/anduril`. */
  name: string;
  /** Abbreviated commit as in the version strings, e.g. `7b19a51`. */
  commit: string;
}

export type AnyReleaseManifest = ReleaseManifest | LayoutOnlyManifest;

/**
 * What a match names as its source (add-fork-layouts D5): "release r2026-12-11", or for a fork set
 * "loneoceans/anduril, commit 7b19a51".
 */
export function sourceLabel(m: { tag: string; fork?: ForkOrigin }): string {
  return m.fork ? `${m.fork.name}, commit ${m.fork.commit}` : `release ${m.tag}`;
}

export interface ReleaseIndexEntry {
  tag: string;
  releaseDate: string | null;
  hexCount: number;
  /** Path relative to the site root. */
  manifest: string;
}

export interface ReleaseIndex {
  schema: 1;
  /** Newest first. */
  releases: ReleaseIndexEntry[];
}

/** The browser flashes only entries that pass both checks (design D4). */
export function isBrowserFlashable(e: ManifestEntry): boolean {
  return e.verified && (e.flashable === 'updi' || e.flashable === 'isp');
}

export function sortReleasesNewestFirst(list: ReleaseIndexEntry[]): ReleaseIndexEntry[] {
  return [...list].sort((a, b) => {
    const da = a.releaseDate ?? '';
    const db = b.releaseDate ?? '';
    if (da !== db) return da < db ? 1 : -1;
    return a.tag < b.tag ? 1 : a.tag > b.tag ? -1 : 0;
  });
}
