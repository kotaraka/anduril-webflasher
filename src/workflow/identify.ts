import { isBrowserFlashable, type ManifestEntry, type ReleaseManifest } from '../lib/manifest';
import { isDateBuild, type VersionInfo, type VersionResult } from '../lib/version';

export type Identification =
  /**
   * Model found in the release with a matching MCU. `age-unknown`: a build without a date
   * (`0.<hash>`) cannot be compared with the release date.
   */
  | { kind: 'identified'; version: VersionInfo; entry: ManifestEntry; status: 'update' | 'up-to-date' | 'age-unknown' }
  /** Model found in the release, but the entry is not offered for browser flashing (e.g. not verified). */
  | { kind: 'not-flashable'; version: VersionInfo; entry: ManifestEntry }
  /** Model number has no hex in the selected release. */
  | { kind: 'not-in-release'; version: VersionInfo }
  /** Fall back to manual selection. */
  | { kind: 'manual'; reason: 'none' | 'empty' | 'ambiguous'; candidates: VersionInfo[] }
  | { kind: 'manual'; reason: 'mcu-mismatch'; version: VersionInfo; catalogMcu: string; candidates: VersionInfo[] };

export function identify(detectedMcu: string, version: VersionResult, manifest: ReleaseManifest): Identification {
  if (version.status === 'none') return { kind: 'manual', reason: 'none', candidates: [] };
  if (version.status === 'empty') return { kind: 'manual', reason: 'empty', candidates: [] };
  if (version.status === 'ambiguous') return { kind: 'manual', reason: 'ambiguous', candidates: version.candidates };

  const v = version.version;
  const entry = manifest.entries.find((e) => e.modelNumber === v.modelNumber);
  if (!entry) {
    const listed = manifest.modelsWithoutHex.find((m) => m.modelNumber === v.modelNumber);
    if (listed && listed.mcu !== detectedMcu) {
      return { kind: 'manual', reason: 'mcu-mismatch', version: v, catalogMcu: listed.mcu, candidates: [v] };
    }
    return { kind: 'not-in-release', version: v };
  }
  if (entry.mcu !== detectedMcu) {
    return { kind: 'manual', reason: 'mcu-mismatch', version: v, catalogMcu: entry.mcu, candidates: [v] };
  }
  if (!isBrowserFlashable(entry)) return { kind: 'not-flashable', version: v, entry };

  const rel = manifest.releaseDate;
  const status = !isDateBuild(v.buildDate) ? 'age-unknown' : rel !== null && v.buildDate < rel ? 'update' : 'up-to-date';
  return { kind: 'identified', version: v, entry, status };
}

/** Entries a user may pick by hand: same MCU, verified, browser-flashable. */
export function manualChoices(detectedMcu: string, manifest: ReleaseManifest): ManifestEntry[] {
  return manifest.entries
    .filter((e) => e.mcu === detectedMcu && isBrowserFlashable(e))
    .sort((a, b) => a.modelNumber.localeCompare(b.modelNumber));
}

/** Model number the light reported, if any (used for the "other model" confirmation). */
export function identifiedModelNumber(id: Identification | null): string | null {
  if (!id) return null;
  if (id.kind === 'identified' || id.kind === 'not-in-release' || id.kind === 'not-flashable') return id.version.modelNumber;
  return null;
}
