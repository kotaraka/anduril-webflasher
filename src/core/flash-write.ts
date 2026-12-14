/**
 * Erasing the chip, writing a flash image and reading it back (add-widget-flash D1): the sequence
 * the page's `Workflow` and the core session's `flash()` share. No DOM, no storage.
 */
import type { Mcu } from '../lib/mcu';
import { MEMORY_MAPS } from '../workflow/memory-map';
import type { Programmer } from '../workflow/programmer';

export type FlashStage = 'erase' | 'write' | 'verify';

export type FlashWriteResult =
  /** The read-back equals the padded image. */
  | { ok: true; padded: Uint8Array }
  /** The read-back differs, first at `offset` (`wrote` and `read` are the bytes there). */
  | { ok: false; padded: Uint8Array; offset: number; wrote: number; read: number };

const READ_CHUNK = 256;

/** The refusal of an image larger than the MCU's flash; null when it fits. */
export function imageTooLarge(mcu: Mcu, length: number): string | null {
  const size = MEMORY_MAPS[mcu].regions.flash.size;
  return length > size ? `Refused: image is ${length} bytes, flash is ${size} bytes.` : null;
}

/** `image` padded with `0xFF` to whole flash pages of `mcu`. */
export function padImage(mcu: Mcu, image: Uint8Array): Uint8Array {
  const pageSize = MEMORY_MAPS[mcu].flashPageSize;
  const padded = new Uint8Array(Math.ceil(image.length / pageSize) * pageSize).fill(0xff);
  padded.set(image);
  return padded;
}

/** Page offsets of `padded` that hold anything but `0xFF`, ascending (an erased page needs no write). */
export function pagesToWrite(mcu: Mcu, padded: Uint8Array): number[] {
  const pageSize = MEMORY_MAPS[mcu].flashPageSize;
  const pages: number[] = [];
  for (let off = 0; off < padded.length; off += pageSize) {
    if (padded.subarray(off, off + pageSize).some((b) => b !== 0xff)) pages.push(off);
  }
  return pages;
}

/**
 * Chip erase (flash and EEPROM), write every page of `image` that is not all `0xFF` in ascending
 * order, then read the whole image range back and compare. Throws for an image larger than the
 * flash (callers refuse it before); a programmer error (lost connection) is thrown as is.
 */
export async function flashImage(
  prog: Programmer, mcu: Mcu, image: Uint8Array,
  onProgress?: (stage: FlashStage, done: number, total: number) => void,
): Promise<FlashWriteResult> {
  const tooLarge = imageTooLarge(mcu, image.length);
  if (tooLarge) throw new Error(tooLarge);
  const map = MEMORY_MAPS[mcu];
  const flash = map.regions.flash;
  const pageSize = map.flashPageSize;
  const padded = padImage(mcu, image);
  const pages = pagesToWrite(mcu, padded);
  onProgress?.('erase', 0, 1);
  await prog.chipErase();
  for (let i = 0; i < pages.length; i++) {
    onProgress?.('write', i, pages.length);
    await prog.writeFlashPage(flash.address + pages[i], padded.subarray(pages[i], pages[i] + pageSize));
  }
  // Verify the whole image range (not only the written pages).
  const readBack = new Uint8Array(padded.length);
  for (let off = 0; off < padded.length; off += READ_CHUNK) {
    onProgress?.('verify', off, padded.length);
    const n = Math.min(READ_CHUNK, padded.length - off);
    readBack.set(await prog.readSection('flash', mcu, off, n), off);
  }
  const offset = padded.findIndex((b, i) => readBack[i] !== b);
  return offset < 0 ? { ok: true, padded } : { ok: false, padded, offset, wrote: padded[offset], read: readBack[offset] };
}

/** The fuses read after a flash equal `before` (the backup's); a programmer error is thrown as is. */
export async function fusesUnchanged(prog: Programmer, mcu: Mcu, before: Uint8Array): Promise<boolean> {
  const f = await prog.readSection('fuses', mcu, 0, MEMORY_MAPS[mcu].regions.fuses.size);
  return f.length === before.length && f.every((b, i) => b === before[i]);
}
