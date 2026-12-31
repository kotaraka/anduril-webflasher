/** Lights from before 2023-05-30: `<YYYYMMDD><model>` without a dot (`202112130113`), read in a session. */
import { describe, expect, it, vi } from 'vitest';
import { FakeProgrammer } from '../src/workflow/fake-programmer';
import { MEMORY_MAPS } from '../src/workflow/memory-map';
import { displayData } from '../src/widget/view';
import type { Mcu } from '../src/lib/mcu';
import { brokenCatalog, catalog, confirming, hexOf, lightOf, rejection, session } from './session-helpers';

const NEW = 'r2026-12-11';
const flashWith = (mcu: Mcu, ...strings: string[]) => {
  const img = new Uint8Array(MEMORY_MAPS[mcu].regions.flash.size).fill(0x0c);
  strings.forEach((t, i) => img.set(Uint8Array.from(`\0${t}\0`, (c) => c.charCodeAt(0)), 0x400 + 64 * i));
  return img;
};
/** A light with such a flash and settings saved half-way into its EEPROM, as firmware of that time did. */
const old = (mcu: Mcu, ...strings: string[]) => {
  const eeprom = new Uint8Array(MEMORY_MAPS[mcu].regions.eeprom.size).fill(0xff);
  eeprom.set([0xa5, 0, 1, 120, 40, 1, 120, 7], mcu === 'attiny1616' ? 64 : eeprom.length / 2);
  return new FakeProgrammer({ mcu, flash: flashWith(mcu, ...strings), eeprom });
};

describe('session: the version string of before 2023-05-30', () => {
  it.each([
    ['attiny1634', '202112130113', '0113', '2021-12-13'],
    ['attiny85', '202012120111', '0111', '2020-12-12'],
    ['attiny1616', '202210210631', '0631', '2022-10-21'],
  ] as const)('%s %s: read() reports model and build, the display shows them', async (mcu, raw, model, build) => {
    const { s } = session([old(mcu, raw)]);
    const r = await s.read();
    expect(r).toMatchObject({ model, build, mcu, name: null, layout: null, evidence: null });
    expect(r.backup).toMatchObject({ modelNumber: model, versionString: raw, flashEmpty: false });
    expect(displayData(s.state)).toMatchObject({ modelNumber: model, buildDate: build });
  });

  it('flashes the newest firmware of its own model in hex mode enforce, naming the light', async () => {
    const fake = old('attiny1634', '202112130113');
    const { s } = session([fake]);
    const p = s.flash({ source: { build: '2026-12-11', model: '0113' }, hexMode: 'enforce' });
    const c = await confirming(s);
    expect(c.flash?.light).toMatchObject({ model: '0113', build: '2021-12-13' });
    expect(c.flash?.hexWarnings).toEqual([]);
    s.confirm();
    expect(await p).toMatchObject({ model: '0113', build: '2026-12-11', flashVerified: true });
    const hex = hexOf(NEW, 'hank-emisar-d4v2');
    expect(fake.flashImage().slice(0, hex.length)).toEqual(hex);
    expect(fake.region('eeprom').every((b) => b === 0xff)).toBe(true);   // the chip erase clears the old settings
  });

  it('still refuses another model\'s firmware', async () => {
    const fake = old('attiny1634', '202112130113');
    const { s } = session([fake]);
    const e = await rejection(s.flash({ source: { build: '2026-12-11', model: '0211' }, hexMode: 'enforce' }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'model', expected: '0113', found: '0211' } });
    expect(fake.log).not.toContain('chipErase');
  });

  it('checks the host\'s required model and build, also on the kept backup', async () => {
    const { s } = session([old('attiny1634', '202112130113')]);
    await s.read({ require: { model: '0113', build: '2021-12-13' } });
    await s.read({ require: { model: '0113', build: '2021-12-13' } });
    expect((await rejection(s.read({ require: { model: '0111' } }))).code).toBe('mismatch');
  });

  it.each([
    ['a model the catalog does not have', ['202112130266']],
    ['an impossible date', ['202113130113']],
    ['two such strings', ['202112130113', '202201010211']],
    ['no version string', ['Anduril']],
  ])('%s: no model, as before', async (_what, strings) => {
    const { s } = session([old('attiny1634', ...strings)]);
    expect(await s.read()).toMatchObject({ model: null, build: null });
  });

  it('without the catalog the light is read, with no model', async () => {
    const { s, handed } = session([old('attiny1634', '202112130113')], { catalog: brokenCatalog(() => true) });
    expect(await s.read()).toMatchObject({ model: null, build: null });
    expect(handed).toHaveLength(1);
  });

  it('a dotted version string wins, and the catalog is not asked for one', async () => {
    const { s } = session([old('attiny1634', '202112130113', '0211.2026-12-11')]);
    expect(await s.read()).toMatchObject({ model: '0211', build: '2026-12-11' });
    const index = vi.fn(catalog.index);
    const { s: s2 } = session([lightOf(NEW, 'hank-emisar-d4v2')], { catalog: { ...catalog, index } });
    expect(await s2.read()).toMatchObject({ model: '0113', build: '2026-12-11', name: 'hank-emisar-d4v2' });
    expect(index).toHaveBeenCalledTimes(1);   // the build match only
  });
});
