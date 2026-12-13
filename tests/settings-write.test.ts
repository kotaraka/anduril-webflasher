import { describe, expect, it } from 'vitest';
import { FakeProgrammer } from '../src/workflow/fake-programmer';
import { planBytes, writeEepromBytes } from '../src/core/settings-write';

const blank = () => new Uint8Array(256).fill(0xff);
const imageOf = (entries: [number, number][]) => new Map(entries);

describe('writeEepromBytes (add-host-layout-write 1.2)', () => {
  it('writes runs from the highest offset down, the lowest changed byte alone and last', async () => {
    const fake = new FakeProgrammer({ mcu: 'attiny1616', eeprom: blank() });
    await fake.connect();
    // 32-byte pages; marker at 0x10, block 0x11..0x13, another byte at 0x40
    const image = imageOf([[0x10, 0xa5], [0x11, 1], [0x12, 2], [0x13, 3], [0x40, 9]]);
    const r = await writeEepromBytes(fake, 'attiny1616', blank(), image);
    expect(r.ok).toBe(true);
    expect(fake.eepromWrites).toEqual(['64:1', '17:3', '16:1']);
    expect(r.changes.map((c) => c.offset)).toEqual([0x10, 0x11, 0x12, 0x13, 0x40]);
  });

  it('splits runs at EEPROM page borders', () => {
    const changes = [3, 4, 5].map((offset) => ({ offset, old: 0, new: 1 }));
    expect(planBytes(changes, 4).map((s) => `${s.offset}:${s.bytes.length}`)).toEqual(['4:2', '3:1']);
  });

  it('keeps bytes the image does not change or cover', async () => {
    const before = blank().map((_, i) => i);
    const fake = new FakeProgrammer({ mcu: 'avr32dd20', eeprom: before });
    await fake.connect();
    const r = await writeEepromBytes(fake, 'avr32dd20', before, imageOf([[0, 0], [1, 1], [2, 0x77]]));
    expect(r.changes).toEqual([{ offset: 2, old: 2, new: 0x77 }]);
    const after = fake.region('eeprom');
    expect(after[2]).toBe(0x77);
    expect([...after].filter((b, i) => b !== before[i])).toHaveLength(1);
  });

  it('names the first differing offset when the read-back is corrupted', async () => {
    const fake = new FakeProgrammer({ mcu: 'avr32dd20', eeprom: blank() });
    await fake.connect();
    fake.corruptEepromWrites = true;
    const r = await writeEepromBytes(fake, 'avr32dd20', blank(), imageOf([[0x1f, 0x20], [0x30, 0x40]]));
    expect(r).toMatchObject({ ok: false, offset: 0x1f });
  });
});
