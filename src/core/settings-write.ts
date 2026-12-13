/**
 * Writing a settings block and reading it back (add-embeddable-widget D1): the sequence the
 * page's `Workflow.writeSettings()` and the core session share. No DOM, no storage.
 */
import type { Mcu } from '../lib/mcu';
import type { EepromLayout } from '../lib/manifest';
import { planWrite, verify, type Values, type WritePlan } from '../lib/settings';
import { MEMORY_MAPS } from '../workflow/memory-map';
import type { Programmer } from '../workflow/programmer';

export type SettingsWriteStage = 'write' | 'verify';

export type SettingsWriteResult =
  /** The read-back equals the intended block. */
  | { ok: true; plan: WritePlan; readBack: Uint8Array }
  /** The read-back differs, first at `field` (`marker` for the marker byte). */
  | { ok: false; plan: WritePlan; readBack: Uint8Array; field: string };

/**
 * Write `edited` to a light whose EEPROM is `eeprom` (only changed bytes, or the whole struct and
 * then the marker on a light that never saved settings), then read the EEPROM back and compare
 * the settings block. A programmer error (lost connection) is thrown as is.
 */
export async function writeSettingsBlock(
  prog: Programmer, mcu: Mcu, layout: EepromLayout, eeprom: Uint8Array, edited: Values,
  onProgress?: (stage: SettingsWriteStage, done: number, total: number) => void,
): Promise<SettingsWriteResult> {
  const map = MEMORY_MAPS[mcu];
  const plan = planWrite(layout, eeprom, edited, map.eepromPageSize);
  const total = plan.steps.reduce((n, x) => n + x.bytes.length, 0);
  let done = 0;
  for (const step of plan.steps) {
    onProgress?.('write', done, total);
    await prog.writeEeprom(mcu, step.offset, step.bytes);
    done += step.bytes.length;
  }
  onProgress?.('verify', 0, map.regions.eeprom.size);
  const readBack = await prog.readSection('eeprom', mcu, 0, map.regions.eeprom.size);
  onProgress?.('verify', readBack.length, readBack.length);
  const field = verify(layout, plan.image, readBack);
  return field ? { ok: false, plan, readBack, field } : { ok: true, plan, readBack };
}

/** One changed EEPROM byte of a write without a layout (add-host-layout-write D5). */
export interface ByteChange {
  offset: number;
  old: number;
  new: number;
}

export type BytesWriteResult =
  /** The read-back equals the light's EEPROM changed by the image. */
  | { ok: true; changes: ByteChange[]; readBack: Uint8Array }
  /** The read-back differs, first at `offset`. */
  | { ok: false; changes: ByteChange[]; readBack: Uint8Array; offset: number };

/** The offsets where `image` holds a byte unequal to `eeprom`, ascending. */
export function diffBytes(eeprom: Uint8Array, image: Map<number, number>): ByteChange[] {
  return [...image]
    .filter(([o, b]) => eeprom[o] !== b)
    .sort(([a], [b]) => a - b)
    .map(([offset, b]) => ({ offset, old: eeprom[offset], new: b }));
}

/** `0x1F`: an EEPROM offset as the verify error and the confirmation name it. */
export const hexOffset = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;

/**
 * The write steps of `changes`: runs of adjacent changed offsets within one EEPROM page, from the
 * highest offset to the lowest, the lowest changed byte alone and last. An Anduril settings block
 * starts with its marker, so on a light that never saved settings the marker is written last
 * (as `planWrite()` does) without knowing where the block starts (add-host-layout-write D3).
 */
export function planBytes(changes: ByteChange[], pageSize: number): { offset: number; bytes: Uint8Array }[] {
  const steps: { offset: number; bytes: Uint8Array }[] = [];
  let run: ByteChange[] = [];
  const flush = () => {
    if (run.length) steps.push({ offset: run[0].offset, bytes: Uint8Array.from(run, (c) => c.new) });
    run = [];
  };
  changes.forEach((c, i) => {
    const prev = run.at(-1);
    if (prev && (c.offset !== prev.offset + 1 || Math.floor(c.offset / pageSize) !== Math.floor(prev.offset / pageSize))) flush();
    run.push(c);
    if (i === 0) flush(); // the lowest changed byte is a step of its own
  });
  flush();
  return steps.reverse();
}

/**
 * Write the bytes of `image` that differ from `eeprom` (the light's EEPROM), then read the whole
 * EEPROM back and compare it with `eeprom` changed by the image. A programmer error (lost
 * connection) is thrown as is.
 */
export async function writeEepromBytes(
  prog: Programmer, mcu: Mcu, eeprom: Uint8Array, image: Map<number, number>,
  onProgress?: (stage: SettingsWriteStage, done: number, total: number) => void,
): Promise<BytesWriteResult> {
  const map = MEMORY_MAPS[mcu];
  const changes = diffBytes(eeprom, image);
  const steps = planBytes(changes, map.eepromPageSize);
  let done = 0;
  for (const step of steps) {
    onProgress?.('write', done, changes.length);
    await prog.writeEeprom(mcu, step.offset, step.bytes);
    done += step.bytes.length;
  }
  onProgress?.('verify', 0, map.regions.eeprom.size);
  const readBack = await prog.readSection('eeprom', mcu, 0, map.regions.eeprom.size);
  onProgress?.('verify', readBack.length, readBack.length);
  const intended = eeprom.slice();
  for (const c of changes) intended[c.offset] = c.new;
  const offset = intended.findIndex((b, i) => readBack[i] !== b);
  return offset < 0 && readBack.length === intended.length ? { ok: true, changes, readBack } : { ok: false, changes, readBack, offset: Math.max(offset, 0) };
}
