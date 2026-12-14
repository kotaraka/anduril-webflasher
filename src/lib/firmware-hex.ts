/**
 * Firmware a host page hands to `flash()` (add-widget-flash D1, D3): its Intel HEX read into a
 * flash image, and its version string compared with the light's. No DOM, no storage.
 */
import { parseIntelHexBytes } from './ihex';
import { extractVersion } from './version';

export type HexParse =
  | { ok: true; image: Uint8Array }
  | { ok: false; problem: string };

/**
 * A host's Intel HEX, given as text or as the bytes of the file, as a flash image from address 0
 * (gaps `0xFF`). Refused when it is not Intel HEX, holds no data, or has data at or beyond
 * `maxBytes` (the largest flash of any catalog MCU; the detected chip is checked later).
 */
export function parseFirmwareHex(input: string | Uint8Array, maxBytes: number): HexParse {
  let text: string;
  if (typeof input === 'string') text = input;
  else if (input instanceof Uint8Array) text = new TextDecoder('latin1').decode(input);
  else return { ok: false, problem: 'the firmware is neither Intel HEX text nor the bytes of a file' };
  let bytes: Map<number, number>;
  try {
    bytes = parseIntelHexBytes(text);
  } catch (e) {
    return { ok: false, problem: `the firmware is not Intel HEX (${(e as Error).message})` };
  }
  if (bytes.size === 0) return { ok: false, problem: 'the firmware holds no data' };
  let max = 0;
  for (const a of bytes.keys()) if (a > max) max = a;
  if (max >= maxBytes) {
    return { ok: false, problem: `the firmware has data at 0x${max.toString(16)}, beyond the flash of every light the flasher knows (${maxBytes} bytes)` };
  }
  const image = new Uint8Array(max + 1).fill(0xff);
  for (const [a, v] of bytes) image[a] = v;
  return { ok: true, image };
}

/** The hex's version string against the light (add-widget-flash D3). */
export interface HexComparison {
  outcome: 'ok' | 'missing' | 'unknown-model' | 'other-model';
  /** The hex's version string and its model; null when it has none (or several). */
  hexVersion: string | null;
  hexModel: string | null;
  hexBuild: string | null;
  /** The light's model from its backup; null when its flash holds no version string. */
  lightModel: string | null;
  /** A known model whose catalog MCU is not the detected one; null otherwise. */
  mcu: { catalog: string; detected: string } | null;
}

/**
 * Compare the version string in `hexImage` with the light. `isKnownModel` says whether the catalog
 * has a model; `catalogMcuOf` gives its MCU. A light without a version string cannot be compared
 * and counts as `other-model`. Several version strings in the hex count as `missing`: the flasher
 * cannot tell which one the firmware reports.
 */
export function compareHex(
  hexImage: Uint8Array, lightModel: string | null, detectedMcu: string,
  isKnownModel: (model: string) => boolean, catalogMcuOf: (model: string) => string | null,
): HexComparison {
  const v = extractVersion(hexImage, isKnownModel);
  const base = { lightModel, mcu: null, hexVersion: null, hexModel: null, hexBuild: null };
  if (v.status !== 'found') return { ...base, outcome: 'missing' };
  const { raw, modelNumber, buildDate } = v.version;
  const found = { ...base, hexVersion: raw, hexModel: modelNumber, hexBuild: buildDate };
  if (!isKnownModel(modelNumber)) return { ...found, outcome: 'unknown-model' };
  const catalogMcu = catalogMcuOf(modelNumber);
  const mcu = catalogMcu && catalogMcu !== detectedMcu ? { catalog: catalogMcu, detected: detectedMcu } : null;
  return { ...found, mcu, outcome: lightModel !== null && modelNumber === lightModel ? 'ok' : 'other-model' };
}
