import { describe, expect, it } from 'vitest';
import { flashImage, fusesUnchanged, imageTooLarge, padImage, pagesToWrite } from '../src/core/flash-write';
import { FakeProgrammer } from '../src/workflow/fake-programmer';
import { MEMORY_MAPS } from '../src/workflow/memory-map';

const MCU = 'attiny1616' as const;
const PAGE = MEMORY_MAPS[MCU].flashPageSize;
const FLASH = MEMORY_MAPS[MCU].regions.flash;

async function connected(opts: ConstructorParameters<typeof FakeProgrammer>[0] = {}) {
  const fake = new FakeProgrammer({ mcu: MCU, ...opts });
  await fake.connect();
  return fake;
}

describe('flash-write helper (add-widget-flash 1.1)', () => {
  it('refuses an image larger than the flash, before touching the chip', async () => {
    const fake = await connected();
    expect(imageTooLarge(MCU, FLASH.size)).toBeNull();
    expect(imageTooLarge(MCU, FLASH.size + 1)).toBe(`Refused: image is ${FLASH.size + 1} bytes, flash is ${FLASH.size} bytes.`);
    await expect(flashImage(fake, MCU, new Uint8Array(FLASH.size + 1))).rejects.toThrow(/Refused/);
    expect(fake.log).not.toContain('chipErase');
  });

  it('pads to whole pages and skips pages that stay 0xFF', () => {
    const image = new Uint8Array(PAGE * 2 + 3).fill(0xff);
    image[1] = 0x12;
    image[PAGE * 2 + 2] = 0x34;
    const padded = padImage(MCU, image);
    expect(padded.length).toBe(PAGE * 3);
    expect(padded.subarray(PAGE * 2 + 3).every((b) => b === 0xff)).toBe(true);
    expect(pagesToWrite(MCU, padded)).toEqual([0, PAGE * 2]);
  });

  it('erases, writes the pages in ascending order, then reads back', async () => {
    const fake = await connected({ flash: new Uint8Array(FLASH.size).fill(0x55), eeprom: new Uint8Array(256).fill(0x11) });
    const image = new Uint8Array(PAGE * 3).fill(0xff);
    image[0] = 1;
    image[PAGE * 2] = 2;
    const stages: string[] = [];
    const r = await flashImage(fake, MCU, image, (stage) => { if (stages.at(-1) !== stage) stages.push(stage); });
    expect(r.ok).toBe(true);
    expect(stages).toEqual(['erase', 'write', 'verify']);
    const ops = fake.log.filter((l) => l === 'chipErase' || l.startsWith('write ') || l.startsWith('read '));
    expect(ops[0]).toBe('chipErase');
    expect(ops.filter((l) => l.startsWith('write '))).toEqual([
      `write ${FLASH.address.toString(16)} ${PAGE}`, `write ${(FLASH.address + PAGE * 2).toString(16)} ${PAGE}`,
    ]);
    expect(ops.slice(3).every((l) => l.startsWith('read '))).toBe(true);
    // the erase cleared the rest of the flash and the EEPROM
    expect(fake.flashImage().subarray(PAGE * 3).every((b) => b === 0xff)).toBe(true);
    expect(fake.region('eeprom').every((b) => b === 0xff)).toBe(true);
  });

  it('reports the first offset where the read-back differs', async () => {
    const fake = await connected();
    fake.corruptWrites = true;
    const image = new Uint8Array(PAGE * 2).fill(0x20);
    const r = await flashImage(fake, MCU, image);
    expect(r).toMatchObject({ ok: false, offset: 0, wrote: 0x20, read: 0x21 });
  });

  it('throws a lost connection as is', async () => {
    const fake = await connected();
    fake.failWriteAfter = 1;
    await expect(flashImage(fake, MCU, new Uint8Array(PAGE * 3).fill(0))).rejects.toThrow(/No echo/);
  });

  it('compares the fuses with the backup', async () => {
    const fuses = new Uint8Array(MEMORY_MAPS[MCU].regions.fuses.size).map((_, i) => i);
    const fake = await connected({ fuses });
    expect(await fusesUnchanged(fake, MCU, fuses)).toBe(true);
    const other = fuses.slice();
    other[2] ^= 0xff;
    expect(await fusesUnchanged(fake, MCU, other)).toBe(false);
  });
});
