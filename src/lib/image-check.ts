/**
 * Checking an EEPROM image a host page wants to write (add-embeddable-widget D8): Intel HEX text
 * or bytes from EEPROM address 0, covering the settings block, with the marker, every value in
 * its field's range for the light's build. Bytes after the block are ignored. Pure.
 */
import { parseIntelHex, parseIntelHexBytes } from './ihex';
import type { EepromLayout } from './manifest';
import { valuesOf, type Values } from './settings';
import { elementInfo, validate } from './settings-model';

export type ImageCheck =
  | { ok: true; values: Values }
  | { ok: false; problems: string[] };

const hex2 = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;

/** The image as bytes from EEPROM address 0; a string is read as Intel HEX. */
export function imageBytes(image: string | Uint8Array): Uint8Array {
  if (image instanceof Uint8Array) return image;
  const hex = parseIntelHex(image);
  if (hex.address !== 0 && hex.data.length > 0) throw new Error(`the Intel HEX starts at address ${hex.address}, not 0`);
  return hex.data;
}

/**
 * Check `image` against `layout`. `current` are the light's values: a value equal to the light's
 * own passes, as in the page's editor (`validate()`).
 */
export function checkImage(layout: EepromLayout, image: string | Uint8Array, current?: Values): ImageCheck {
  let bytes: Uint8Array;
  try {
    bytes = imageBytes(image);
  } catch (e) {
    return { ok: false, problems: [`not a usable image: ${(e as Error).message}`] };
  }
  const need = layout.eepStart + 1 + layout.size;
  if (bytes.length < need) {
    return { ok: false, problems: [`the image has ${bytes.length} bytes; the settings block of this build needs ${need}`] };
  }
  const problems: string[] = [];
  const marker = bytes[layout.eepStart];
  if (marker !== layout.marker) {
    problems.push(`no settings marker: EEPROM address ${layout.eepStart} holds ${hex2(marker)}, not ${hex2(layout.marker)}`);
  }
  const values = valuesOf(layout, bytes.subarray(layout.eepStart + 1, need));
  layout.fields.forEach((f, fi) => {
    for (let i = 0; i < f.count; i++) {
      const v = validate(layout, f, i, String(values[fi][i]), current?.[fi]?.[i]);
      // The setting's readable name (the field name when the build's facts do not give one).
      if ('error' in v) problems.push(`${elementInfo(layout, f, i).label} = ${values[fi][i]} is out of range (${v.error})`);
    }
  });
  return problems.length ? { ok: false, problems } : { ok: true, values };
}

export type RawImage =
  | { ok: true; bytes: Map<number, number> }
  | { ok: false; problems: string[] };

/**
 * An image the host answers for (add-host-layout-write D3): Intel HEX text or bytes from EEPROM
 * address 0, as a sparse map of offset to byte, not interpreted. Bytes the image does not cover
 * are not in the map (they keep the light's values). Every byte must lie within the EEPROM.
 */
export function readRawImage(input: string | Uint8Array, eepromSize: number): RawImage {
  let bytes: Map<number, number>;
  if (input instanceof Uint8Array) {
    bytes = new Map([...input].map((b, i) => [i, b] as [number, number]));
  } else if (typeof input === 'string') {
    try {
      bytes = parseIntelHexBytes(input);
    } catch (e) {
      return { ok: false, problems: [`not a usable image: ${(e as Error).message}`] };
    }
  } else {
    return { ok: false, problems: ['not a usable image: neither Intel HEX text nor bytes'] };
  }
  let end = 0;
  for (const a of bytes.keys()) end = Math.max(end, a + 1);
  if (end > eepromSize) {
    return { ok: false, problems: [`the image reaches EEPROM address ${end - 1} (${end} bytes); the light's EEPROM has ${eepromSize} bytes`] };
  }
  return { ok: true, bytes };
}
