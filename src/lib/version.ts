/**
 * Anduril version-string extraction (design D5).
 *
 * Anduril stores `MODEL_NUMBER "." VERSION_NUMBER` as a plain ASCII PROGMEM string,
 * e.g. `0453.2026-10-26`, or for development builds with `+N`, `#N` or both:
 * `0452.2025-07-07+158#1`, `0461.2023-12-03+158`.
 *
 * Upstream's `bin/build.sh` encodes the hex letters a-f of a model number as the
 * ASCII characters that follow `9` (`sed 'y/abcdefABCDEF/:;<=>?:;<=>?/'`), so the
 * model `1632dd20` is stored as `1632==20`. Those characters are accepted here and
 * decoded back, so the reported model number equals the one in `MODELS`.
 *
 * Builds made from a checkout without release tags, as forks such as loneoceans/anduril are,
 * store `MODEL_NUMBER ".0." COMMIT`: `bin/version-string.sh` falls back to `0.<git hash>` when
 * `git describe` finds no tag, e.g. `0461.0.7b19a51`. Such a build has no date; its build is
 * reported as `0.<hash>` and `commit` holds the hash.
 *
 * Older Anduril builds (seen on a 2021 Emisar D4v2, attiny1634) store the version as
 * `VERSION_NUMBER MODEL_NUMBER` without a dot: `202112130113` is build 2021-12-13 of model
 * 0113 (change add-isp-usbasp, design D7). Twelve digits match by accident more easily, so
 * such a string counts only with a valid date and a model the caller knows (`isKnownModel`),
 * and only when no dotted string was found.
 */

export interface VersionInfo {
  /** The string as found in flash. */
  raw: string;
  /** Decoded model number (as written in MODELS). */
  modelNumber: string;
  /** Build date `YYYY-MM-DD`, or `0.<hash>` for a build without release tags (see `commit`). */
  buildDate: string;
  /** Git commit of a build without release tags (`0461.0.7b19a51` -> `7b19a51`). */
  commit?: string;
  /** Development suffix `+N`, `#N` or `+N#N` (such as `+158#1`), if present. */
  devSuffix?: string;
  isDevBuild: boolean;
  /** Found in the legacy `<YYYYMMDD><model>` form. */
  legacy?: boolean;
}

export type VersionResult =
  | { status: 'found'; version: VersionInfo; candidates: VersionInfo[] }
  | { status: 'none'; candidates: [] }
  /** Every byte is 0xFF: erased flash, no firmware. */
  | { status: 'empty'; candidates: [] }
  | { status: 'ambiguous'; candidates: VersionInfo[] };

const MODEL_CHARS = '0-9a-z:;<=>?';
/**
 * Development suffix as `bin/version-string.sh` appends it: `+N` (commits since the tag) and
 * `#N` (dirty tree), each optional. A digit right after it would mean the suffix was cut.
 */
const DEV_SUFFIX = '((?:\\+\\d+)?(?:#\\d+)?)(?!\\d)';
const VERSION_RE = new RegExp(
  `(?<![${MODEL_CHARS}])([0-9][${MODEL_CHARS}]{3,7})\\.(\\d{4}-\\d{2}-\\d{2})${DEV_SUFFIX}`,
  'g',
);

const COMMIT_RE = new RegExp(`(?<![${MODEL_CHARS}])([0-9][${MODEL_CHARS}]{3,7})\\.0\\.([0-9a-f]{7,40})(?![0-9a-z])`, 'g');
const LEGACY_RE = /(?<!\d)(\d{4})(\d{2})(\d{2})(\d{4})(?!\d)/g;

/**
 * The build of a dotted version string: the text after the model's dot, a date or `0.<hash>`
 * (`0461.0.7b19a51` -> `0.7b19a51`). Null without a dot.
 */
export function buildOf(version: string): string | null {
  const dot = version.indexOf('.');
  return dot < 0 ? null : version.slice(dot + 1);
}

/** True when a build is a `YYYY-MM-DD` date (not `0.<hash>`). */
export const isDateBuild = (build: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(build);

function isValidDate(y: number, m: number, d: number): boolean {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

const ENCODED_HEX = ':;<=>?';

export function decodeModelNumber(encoded: string): string {
  let out = '';
  for (const ch of encoded) {
    const i = ENCODED_HEX.indexOf(ch);
    out += i >= 0 ? 'abcdef'[i] : ch;
  }
  return out;
}

/** Latin-1 view of the bytes so that every byte maps to exactly one char. */
function bytesToLatin1(bytes: Uint8Array): string {
  let s = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    s += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return s;
}

export function isErased(bytes: Uint8Array): boolean {
  return bytes.every((b) => b === 0xff);
}

/**
 * Version strings in a flash image. `isKnownModel` enables the legacy form: without it
 * (no release loaded) legacy strings are not reported.
 */
export function extractVersion(flash: Uint8Array, isKnownModel?: (modelNumber: string) => boolean): VersionResult {
  if (flash.length > 0 && isErased(flash)) return { status: 'empty', candidates: [] };
  const text = bytesToLatin1(flash);
  const seen = new Map<string, VersionInfo>();
  for (const m of text.matchAll(VERSION_RE)) {
    const raw = m[0];
    if (seen.has(raw)) continue;
    const info: VersionInfo = {
      raw,
      modelNumber: decodeModelNumber(m[1]),
      buildDate: m[2],
      isDevBuild: m[3] !== '',
    };
    if (m[3]) info.devSuffix = m[3];
    seen.set(raw, info);
  }
  for (const m of text.matchAll(COMMIT_RE)) {
    const raw = m[0];
    if (seen.has(raw)) continue;
    seen.set(raw, { raw, modelNumber: decodeModelNumber(m[1]), buildDate: `0.${m[2]}`, commit: m[2], isDevBuild: false });
  }
  if (seen.size === 0 && isKnownModel) {
    for (const m of text.matchAll(LEGACY_RE)) {
      const [raw, y, mo, d, model] = m;
      if (seen.has(raw) || !isValidDate(+y, +mo, +d) || !isKnownModel(model)) continue;
      seen.set(raw, { raw, modelNumber: model, buildDate: `${y}-${mo}-${d}`, isDevBuild: false, legacy: true });
    }
  }
  const candidates = [...seen.values()];
  if (candidates.length === 0) return { status: 'none', candidates: [] };
  if (candidates.length === 1) return { status: 'found', version: candidates[0], candidates };
  return { status: 'ambiguous', candidates };
}

/** `r2026-10-26` or `r2026-09-12+1` -> `2026-10-26` / `2026-09-12`. */
export function releaseDate(tag: string): string | null {
  const m = /^r?(\d{4}-\d{2}-\d{2})/.exec(tag);
  return m ? m[1] : null;
}

/**
 * Model number and build date of a version string as `extractVersion` reports it: the dotted
 * form (`0453.2026-10-26`, `1632==20.2026-10-26`, `0452.2025-07-07+158#1`), the commit form of
 * a build without release tags (`0461.0.7b19a51`, build `0.7b19a51`) or the legacy form
 * (`202112130113`). Null for anything else (add-defaults-match D4).
 */
export function parseVersionString(raw: string): { modelNumber: string; buildDate: string } | null {
  const dotted = new RegExp(`^([0-9][${MODEL_CHARS}]{3,7})\\.(\\d{4}-\\d{2}-\\d{2})${DEV_SUFFIX}$`).exec(raw);
  if (dotted) return { modelNumber: decodeModelNumber(dotted[1]), buildDate: dotted[2] };
  const commit = new RegExp(`^([0-9][${MODEL_CHARS}]{3,7})\\.0\\.([0-9a-f]{7,40})$`).exec(raw);
  if (commit) return { modelNumber: decodeModelNumber(commit[1]), buildDate: `0.${commit[2]}` };
  const legacy = /^(\d{4})(\d{2})(\d{2})(\d{4})$/.exec(raw);
  if (legacy && isValidDate(+legacy[1], +legacy[2], +legacy[3])) {
    return { modelNumber: legacy[4], buildDate: `${legacy[1]}-${legacy[2]}-${legacy[3]}` };
  }
  return null;
}
