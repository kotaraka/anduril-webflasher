import { describe, expect, it } from 'vitest';
import { toIntelHex } from '../src/lib/ihex';
import { FakeProgrammer } from '../src/workflow/fake-programmer';
import { MEMORY_MAPS } from '../src/workflow/memory-map';
import { MAX_TORN_PAGES, NO_LAYOUT_WARNING, retryContent, type FlashOptions } from '../src/core/session';
import { brokenCatalog, confirming, eepromOf, hexOf, layoutOf, lightOf, rejection, session } from './session-helpers';

const OLD = 'r2026-10-26';
const NEW = 'r2026-12-11';
const SP10 = 'sofirn-sp10-pro'; // 0631, attiny1616
const SC21 = 'sofirn-sc21-pro'; // 0632, attiny1616
const MCU = 'attiny1616' as const;
const PAGE = MEMORY_MAPS[MCU].flashPageSize;
const FUSES = new Uint8Array(MEMORY_MAPS[MCU].regions.fuses.size).map((_, i) => 0x10 + i);

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
/** A small firmware holding `version` (or none) as its version string. */
const firmware = (version?: string, length = PAGE * 4) => {
  const img = new Uint8Array(length).fill(0x0c);
  if (version) img.set(ascii(version), 100);
  return img;
};
const hex = (img: Uint8Array) => toIntelHex(img);
/** A 0631 light on r2026-10-26 with saved defaults and known fuses. */
const sp10 = (opts: ConstructorParameters<typeof FakeProgrammer>[0] = {}) => lightOf(OLD, SP10, { fuses: FUSES, ...opts });
const erased = (f: FakeProgrammer) => f.log.includes('chipErase');

/** Run `flash()` to its confirmation, confirm it, and return the result. */
async function confirmed(s: ReturnType<typeof session>['s'], opts: FlashOptions) {
  const p = s.flash(opts);
  const c = await Promise.race([confirming(s), p.then(() => null, () => null)]);
  if (c) s.confirm();
  return p;
}

describe('flash: options (add-widget-flash 2.1)', () => {
  it('treats the hex mode as advise by default and connects', async () => {
    const fake = sp10();
    const { s, open } = session([fake]);
    const p = s.flash({ source: 'latest' });
    const c = await confirming(s);
    expect(open).toHaveBeenCalledOnce();
    expect(c.flash?.hexMode).toBe('advise');
    s.cancel();
    await expect(p).rejects.toMatchObject({ code: 'cancelled' });
  });

  it.each([
    ['an unknown hex mode', { source: 'latest', hexMode: 'open' }],
    ['no source', {}],
    ['an unknown source', { source: 'newest' }],
    ['an unknown option', { source: 'latest', version: 'warn' }],
    ['a build that is not a date', { source: { build: 'latest' } }],
    ['a model that is prose', { source: { build: '2024-04-20', model: 'the one I have' } }],
    ['a hex source with more', { source: { hex: ':00000001FF', build: '2024-04-20' } }],
    ['an unknown eeprom option', { source: 'latest', eeprom: { bytes: new Uint8Array(4), madeFor: {} } }],
    ['an unknown layout mode', { source: 'latest', eeprom: { bytes: new Uint8Array(4), layoutMode: 'open' } }],
    ['no options', undefined],
  ])('refuses %s with invalid-options before connecting', async (_what, opts) => {
    const { s, open } = session([sp10()]);
    const e = await rejection(s.flash(opts as never));
    expect(e.code).toBe('invalid-options');
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ['text that is not Intel HEX', { source: { hex: 'hello' } }],
    ['an empty hex', { source: { hex: ':00000001FF\n' } }],
    ['a hex beyond every flash', { source: { hex: toIntelHex(new Uint8Array(4), 0x10000) } }],
    ['a hex that is neither text nor bytes', { source: { hex: 42 } }],
    ['a settings image that is neither text nor bytes', { source: 'latest', eeprom: { bytes: 42 } }],
  ])('refuses %s with invalid-image before connecting', async (_what, opts) => {
    const { s, open } = session([sp10()]);
    const e = await rejection(s.flash(opts as never));
    expect(e.code).toBe('invalid-image');
    expect(open).not.toHaveBeenCalled();
  });

  it('reads its options once: a getter cannot change the hex mode after the checks', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    let reads = 0;
    const opts = { source: { hex: hex(firmware('0632.2024-04-20')) }, get hexMode() { reads++; return reads === 1 ? 'advise' : 'skip'; } } as never;
    const p = s.flash(opts);
    const c = await confirming(s);
    expect(c.flash?.hexMode).toBe('advise');
    expect(reads).toBe(1);
    s.cancel();
    await p.catch(() => undefined);
  });
});

describe('flash: sources (add-widget-flash 2.2)', () => {
  it('offers the newest catalog release of the light\'s model', async () => {
    const { s } = session([sp10()]);
    const p = s.flash({ source: 'latest' });
    const c = await confirming(s);
    expect(c.flash?.firmware).toEqual({ source: 'catalog', model: '0631', name: SP10, build: '2026-12-11', release: `release ${NEW}` });
    expect(c.flash?.light).toMatchObject({ model: '0631', name: SP10, build: '2026-10-26', mcu: MCU });
    s.cancel();
    await p.catch(() => undefined);
  });

  it('refuses latest on a light without a version string with unknown-build', async () => {
    const fake = new FakeProgrammer({ mcu: MCU, flash: new Uint8Array(4096).fill(0x12) });
    const { s } = session([fake]);
    const e = await rejection(s.flash({ source: 'latest' }));
    expect(e.code).toBe('unknown-build');
    expect(erased(fake)).toBe(false);
  });

  it('offers a named catalog build of the light\'s model', async () => {
    const { s } = session([sp10()]);
    const p = s.flash({ source: { build: '2026-09-12' } });
    const c = await confirming(s);
    expect(c.flash?.firmware).toMatchObject({ source: 'catalog', model: '0631', build: '2026-09-12', release: 'release r2026-09-12' });
    expect(c.flash?.hexWarnings).toEqual([]);
    s.cancel();
    await p.catch(() => undefined);
  });

  it('refuses a build the catalog does not have with unknown-build', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    const e = await rejection(s.flash({ source: { build: '2024-04-20' } }));
    expect(e.code).toBe('unknown-build');
    expect(erased(fake)).toBe(false);
  });

  it.each([
    ['latest', { source: 'latest' }],
    ['a catalog build', { source: { build: '2026-09-12' } }],
    ['a page\'s hex in hex mode enforce', { source: { hex: hex(firmware('0632.2024-04-20')) }, hexMode: 'enforce' }],
  ])('refuses %s with catalog when the catalog cannot be read', async (_what, opts) => {
    const fake = sp10();
    const { s } = session([fake], { catalog: brokenCatalog((w) => w === 'index') });
    const e = await rejection(s.flash(opts as FlashOptions));
    expect(e.code).toBe('catalog');
    expect(erased(fake)).toBe(false);
  });

  it('flashes a page\'s hex in hex mode advise with the catalog offline, with a warning', async () => {
    const fake = sp10();
    const { s } = session([fake], { catalog: brokenCatalog((w) => w === 'index' || w === 'manifest') });
    const p = s.flash({ source: { hex: hex(firmware('0631.2024-04-20')) } });
    const c = await confirming(s);
    expect(c.flash?.hexWarnings.join(' ')).toMatch(/firmware list could not be loaded/);
    s.confirm();
    await expect(p).resolves.toMatchObject({ source: 'host', model: '0631', build: '2024-04-20', layout: null, flashVerified: true });
  });
});

describe('flash: hex mode (add-widget-flash 2.3)', () => {
  const cases = {
    ok: firmware('0631.2024-04-20'),
    missing: firmware(),
    'unknown-model': firmware('9999.2024-04-20'),
    'other-model': firmware('0632.2024-04-20'),
  };

  it.each([
    ['ok', 'enforce', null],
    ['missing', 'enforce', 'unknown-build'],
    ['unknown-model', 'enforce', 'unknown-build'],
    ['other-model', 'enforce', 'mismatch'],
  ] as const)('%s in enforce: %s', async (outcome, mode, code) => {
    const fake = sp10();
    const { s } = session([fake]);
    const p = s.flash({ source: { hex: hex(cases[outcome]) }, hexMode: mode });
    if (code) {
      const e = await rejection(p);
      expect(e.code).toBe(code);
      expect(erased(fake)).toBe(false);
      if (code === 'mismatch') expect(e.detail).toMatchObject({ field: 'model', expected: '0631', found: '0632' });
    } else {
      const c = await confirming(s);
      expect(c.flash?.firmware).toEqual({ source: 'host', versionString: '0631.2024-04-20', model: '0631', build: '2024-04-20' });
      s.cancel();
      await p.catch(() => undefined);
    }
  });

  it.each([
    ['ok', []],
    ['missing', [/no version string/]],
    ['unknown-model', [/model 9999, which the flasher does not know/]],
    ['other-model', [/for model 0632, but this light is a 0631/]],
  ] as const)('%s in advise: warned and flashed after the press', async (outcome, warnings) => {
    const fake = sp10();
    const { s } = session([fake]);
    const p = s.flash({ source: { hex: hex(cases[outcome]) } });
    const c = await confirming(s);
    expect(c.flash?.hexWarnings).toHaveLength(warnings.length);
    warnings.forEach((w, i) => expect(c.flash!.hexWarnings[i]).toMatch(w));
    s.confirm();
    const r = await p;
    expect(r.hexWarnings).toEqual(c.flash!.hexWarnings);
    expect(fake.flashImage().subarray(0, cases[outcome].length)).toEqual(cases[outcome]);
  });

  it.each(Object.keys(cases))('%s in skip: no comparison, only the light is named', async (outcome) => {
    const fake = sp10();
    const { s } = session([fake]);
    const p = s.flash({ source: { hex: hex(cases[outcome as keyof typeof cases]) }, hexMode: 'skip' });
    const c = await confirming(s);
    expect(c.flash?.firmware).toBeNull();
    expect(c.flash?.hexWarnings).toEqual([]);
    expect(c.flash?.light.model).toBe('0631');
    s.confirm();
    await expect(p).resolves.toMatchObject({ flashVerified: true, hexWarnings: [] });
  });

  it('enforce on a light without a version string: mismatch with none on the light', async () => {
    const fake = new FakeProgrammer({ mcu: MCU, flash: new Uint8Array(4096).fill(0x12) });
    const { s } = session([fake]);
    const e = await rejection(s.flash({ source: { hex: hex(cases.ok) }, hexMode: 'enforce' }));
    expect(e.code).toBe('mismatch');
    expect(e.detail).toMatchObject({ field: 'model', expected: 'none', found: '0631' });
    expect(erased(fake)).toBe(false);
  });

  it('a known model on another MCU: mismatch mcu in enforce, a warning in advise', async () => {
    const isp = firmware('0631.2024-04-20');
    const fake = lightOf(OLD, 'hank-emisar-d18'); // 0141 on an attiny85
    const { s } = session([fake]);
    const e = await rejection(s.flash({ source: { hex: hex(isp) }, hexMode: 'enforce' }));
    expect(e.code).toBe('mismatch');
    expect(e.detail?.field).toBe('model');

    const fake2 = sp10();
    const { s: s2 } = session([fake2]);
    const e2 = await rejection(s2.flash({ source: { hex: hex(firmware('0141.2024-04-20')) }, hexMode: 'enforce' }));
    // another model is named first; the MCU check is its own field
    expect(e2.detail?.field).toBe('model');

    const fake3 = sp10();
    const { s: s3 } = session([fake3]);
    const p = s3.flash({ source: { hex: hex(firmware('0141.2024-04-20')) } });
    const c = await confirming(s3);
    expect(c.flash?.hexWarnings).toEqual([
      'the firmware is for model 0141, but this light is a 0631',
      'the firmware\'s model 0141 has an attiny85, but this light has an attiny1616',
    ]);
    s3.cancel();
    await p.catch(() => undefined);
  });

  it('skip names only the light for a catalog source too', async () => {
    const { s } = session([sp10()]);
    const p = s.flash({ source: 'latest', hexMode: 'skip' });
    const c = await confirming(s);
    expect(c.flash?.firmware).toBeNull();
    s.cancel();
    await p.catch(() => undefined);
  });

  it('a catalog build of another model is checked like a page\'s hex', async () => {
    const { s } = session([sp10()]);
    const e = await rejection(s.flash({ source: { build: '2026-12-11', model: '0632' }, hexMode: 'enforce' }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'model', expected: '0631', found: '0632' } });
  });

  it('refuses a hex larger than the chip\'s flash in skip, with nothing erased', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    const big = firmware(undefined, MEMORY_MAPS[MCU].regions.flash.size + PAGE);
    const e = await rejection(s.flash({ source: { hex: hex(big) }, hexMode: 'skip' }));
    expect(e.code).toBe('invalid-image');
    expect(erased(fake)).toBe(false);
  });

  it('refuses a locked light with locked, with nothing erased', async () => {
    const fake = sp10({ locked: true });
    const { s } = session([fake]);
    const e = await rejection(s.flash({ source: 'latest', hexMode: 'skip' }));
    expect(e.code).toBe('locked');
    expect(erased(fake)).toBe(false);
  });
});

describe('flash: settings in the same call (add-widget-flash 2.4)', () => {
  const NEWLAYOUT = layoutOf(NEW, SP10);
  const ceil = 1 + NEWLAYOUT.fields.find((f) => f.name === 'ramp_ceils')!.offset;
  const good = () => eepromOf(MCU, NEWLAYOUT, (st) => { st[ceil - 1] = 120; });

  it('checks the image against the new build and shows one confirmation with both sections', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    const p = s.flash({ source: 'latest', eeprom: { bytes: good() } });
    const c = await confirming(s);
    expect(c.flash?.settings).toMatchObject({ checkedAgainst: { model: '0631', name: SP10, source: `release ${NEW}` }, layoutMode: 'advise', warnings: [] });
    expect(c.flash!.settings!.bytes).toBeGreaterThan(0);
    s.confirm();
    const r = await p;
    expect(r.settings).toMatchObject({ layoutChecked: true, layoutWarnings: [] });
    expect(r.settings!.eeprom).toEqual(good());
    expect(fake.region('eeprom')).toEqual(good());
    expect(fake.flashImage().subarray(0, hexOf(NEW, SP10).length)).toEqual(hexOf(NEW, SP10));
  });

  it('rejects an image enforce refuses before anything is erased', async () => {
    const fake = sp10();
    const before = { flash: fake.flashImage(), eeprom: fake.region('eeprom') };
    const { s } = session([fake]);
    const bad = good();
    bad[NEWLAYOUT.eepStart] = 0x00; // no marker
    const e = await rejection(s.flash({ source: 'latest', eeprom: { bytes: bad, layoutMode: 'enforce' } }));
    expect(e.code).toBe('invalid-image');
    expect(erased(fake)).toBe(false);
    expect(fake.flashImage()).toEqual(before.flash);
    expect(fake.region('eeprom')).toEqual(before.eeprom);
  });

  it('warns about settings for a build the flasher does not know, and writes them after the flash', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    const bytes = new Uint8Array(64).fill(0x42);
    const p = s.flash({ source: { hex: hex(firmware()) }, hexMode: 'skip', eeprom: { bytes } });
    const c = await confirming(s);
    expect(c.flash?.settings).toMatchObject({ checkedAgainst: null, warnings: [NO_LAYOUT_WARNING], bytes: 64 });
    s.confirm();
    const r = await p;
    expect(r.settings).toMatchObject({ layoutChecked: false, layoutWarnings: [NO_LAYOUT_WARNING] });
    expect(fake.region('eeprom').subarray(0, 64)).toEqual(bytes);
  });

  it('refuses settings for an unknown build in layout mode enforce with unknown-build', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    const e = await rejection(s.flash({ source: { hex: hex(firmware()) }, hexMode: 'skip', eeprom: { bytes: new Uint8Array(8), layoutMode: 'enforce' } }));
    expect(e.code).toBe('unknown-build');
    expect(erased(fake)).toBe(false);
  });

  it('matches a page\'s hex that is a catalog build for its layout', async () => {
    const { s } = session([sp10()]);
    const p = s.flash({ source: { hex: hex(hexOf(NEW, SP10)) }, eeprom: { bytes: good() } });
    const c = await confirming(s);
    expect(c.flash?.settings?.checkedAgainst).toMatchObject({ model: '0631', name: SP10 });
    s.confirm();
    await expect(p).resolves.toMatchObject({ source: 'host', model: '0631', name: SP10, evidence: 'identical', settings: { layoutChecked: true } });
  });
});

describe('flash: confirmation (add-widget-flash 2.5)', () => {
  it('names the page\'s hex with its version string, and no settings section without eeprom', async () => {
    const { s } = session([sp10()]);
    const p = s.flash({ source: { hex: hex(firmware('0631.2024-04-20')) } });
    const c = await confirming(s);
    expect(c.flash).toMatchObject({
      firmware: { source: 'host', versionString: '0631.2024-04-20', model: '0631', build: '2024-04-20' },
      hexWarnings: [], settings: null,
    });
    s.cancel();
    await p.catch(() => undefined);
  });

  it('rejects with cancelled and erases nothing', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    s.cancel();
    expect((await rejection(p)).code).toBe('cancelled');
    expect(erased(fake)).toBe(false);
  });

  it('rejects with light-changed when the EEPROM changed during the confirmation', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    await fake.writeEeprom(MCU, 0x20, new Uint8Array([0x99]));
    s.confirm();
    expect((await rejection(p)).code).toBe('light-changed');
    expect(erased(fake)).toBe(false);
  });
});

describe('flash: stages and result (add-widget-flash 2.6)', () => {
  it('flashes the latest release, verifies, keeps the fuses and resolves with the new firmware', async () => {
    const fake = sp10();
    const { s, phases } = session([fake]);
    const r = await confirmed(s, { source: 'latest' });
    expect(r).toMatchObject({ source: 'catalog', model: '0631', build: '2026-12-11', name: SP10, evidence: 'identical', hexWarnings: [], flashVerified: true });
    expect(r.layout).toEqual(layoutOf(NEW, SP10));
    expect(r.settings).toBeUndefined();
    expect(fake.flashImage().subarray(0, hexOf(NEW, SP10).length)).toEqual(hexOf(NEW, SP10));
    expect(fake.region('fuses')).toEqual(FUSES);
    expect(fake.log.some((l) => l.startsWith('writeFuse'))).toBe(false);
    expect(phases).toContain('flashing');
    expect(s.state.flashed).toMatchObject({ model: '0631', build: '2026-12-11', settings: false });
    expect(s.state.notice?.text).toMatch(/written and verified/);
  });

  it('rejects with verify when the read-back differs, offering the retry and the restore hint', async () => {
    const fake = sp10();
    fake.corruptWrites = true;
    const { s } = session([fake], { flasherUrl: 'https://flasher.example/' });
    const e = await rejection(confirmed(s, { source: 'latest' }));
    expect(e).toMatchObject({ code: 'verify', detail: { stage: 'flash', retry: true } });
    expect(e.message).toMatch(/retry the flash/i);
    expect(e.message).toContain('restore the backup ZIP on the flasher page (https://flasher.example/)');
    expect(s.state.retry).toEqual({ stage: 'flash' });
  });

  it('rejects with connection when the adapter is pulled during the page writes', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    fake.failWriteAfter = 3;
    s.confirm();
    const e = await rejection(p);
    expect(e).toMatchObject({ code: 'connection', detail: { stage: 'flash', retry: true } });
    expect(e.message).toMatch(/Reconnect the same light and retry the flash/);
    expect(e.message).toMatch(/restore the backup ZIP on the flasher page/);
  });

  it('a lost connection during the settings: firmware verified, settings not written', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    const p = s.flash({ source: 'latest', eeprom: { bytes: eepromOf(MCU, layoutOf(NEW, SP10)) } });
    await confirming(s);
    fake.failEepromWriteAfter = 0;
    s.confirm();
    const e = await rejection(p);
    expect(e).toMatchObject({ code: 'connection', detail: { stage: 'settings', retry: true } });
    expect(e.message).toMatch(/firmware is flashed and verified/);
    expect(e.message).toMatch(/defaults/);
    expect(s.state.retry).toEqual({ stage: 'settings' });
  });
});

describe('flash: retry (add-widget-flash 2.7)', () => {
  async function failedDuringWrites(fake: FakeProgrammer, opts: FlashOptions = { source: 'latest' }) {
    const ctx = session([fake, fake]);
    const p = ctx.s.flash(opts);
    await confirming(ctx.s);
    fake.failWriteAfter = 3;
    ctx.s.confirm();
    await p.catch(() => undefined);
    return ctx;
  }

  it('retries on the same UPDI light without a second review, backup or hex check', async () => {
    const fake = sp10();
    const { s, handed } = await failedDuringWrites(fake, { source: { hex: hex(hexOf(NEW, SC21)) } }); // another model, advise
    expect(handed).toHaveLength(1);
    const backup = s.state.backup;
    const p = s.retry();
    const c = await confirming(s);
    expect(c.retry).toEqual({ stage: 'flash' });
    expect(c.flash).toBeUndefined();
    s.confirm();
    const r = await p;
    expect(r).toMatchObject({ source: 'host', model: '0632', flashVerified: true });
    expect(fake.flashImage().subarray(0, hexOf(NEW, SC21).length)).toEqual(hexOf(NEW, SC21));
    expect(handed).toHaveLength(1);
    expect(s.state.backup).toBe(backup);
    expect(s.state.retry).toBeNull();
  });

  it('offers no retry for another attiny85 with complete firmware: dropped, new session', async () => {
    const first = lightOf(OLD, 'hank-emisar-d18');
    // complete firmware that is neither the backup's nor the new one
    const other = lightOf('r2026-09-12', 'hank-emisar-d18');
    const { s } = session([first, other]);
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    first.failWriteAfter = 2;
    s.confirm();
    await p.catch(() => undefined);
    expect(s.state.retry).toEqual({ stage: 'flash' });
    const e = await rejection(s.retry());
    expect(e.code).toBe('light-changed');
    expect(s.state.backup).toBeNull();
    expect(s.state.retry).toBeNull();
    expect(s.state.restoreHint).toBe(true);
    expect(other.log).not.toContain('chipErase');
    expect((await rejection(s.retry())).code).toBe('invalid-options');
  });

  it('offers the retry when only the read-back failed and the flash equals the new firmware', async () => {
    const fake = sp10();
    const { s } = session([fake, fake]);
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    fake.failReadAfter = 4; // during the read-back, after every page was written (2 more: the same-light check after the confirmation)
    s.confirm();
    expect((await rejection(p)).code).toBe('connection');
    expect(fake.flashImage().subarray(0, hexOf(NEW, SP10).length)).toEqual(hexOf(NEW, SP10));
    const r = s.retry();
    const c = await confirming(s);
    expect(c.retry).toEqual({ stage: 'flash' });
    s.confirm();
    await expect(r).resolves.toMatchObject({ flashVerified: true });
  });

  it('a settings-only retry after a verified flash', async () => {
    const fake = sp10();
    const { s } = session([fake, fake]);
    const settings = eepromOf(MCU, layoutOf(NEW, SP10));
    const p = s.flash({ source: 'latest', eeprom: { bytes: settings } });
    await confirming(s);
    fake.failEepromWriteAfter = 0;
    s.confirm();
    await p.catch(() => undefined);
    const erases = fake.log.filter((l) => l === 'chipErase').length;
    const r = s.retry();
    const c = await confirming(s);
    expect(c.retry).toEqual({ stage: 'settings' });
    s.confirm();
    await expect(r).resolves.toMatchObject({ flashVerified: true, settings: { layoutChecked: true } });
    expect(fake.log.filter((l) => l === 'chipErase').length).toBe(erases);
    expect(fake.region('eeprom')).toEqual(settings);
  });

  it('a retry that fails again offers the retry again, as often as it fails', async () => {
    const fake = sp10();
    const { s } = session([fake, fake, fake, fake]);
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    fake.failWriteAfter = 3;
    s.confirm();
    await p.catch(() => undefined);
    for (let round = 0; round < 2; round++) {
      const r = s.retry();
      await confirming(s);
      fake.failWriteAfter = 5 + round; // cut again, further along
      s.confirm();
      expect(await rejection(r)).toMatchObject({ code: 'connection', detail: { stage: 'flash', retry: true } });
      expect(s.state.retry).toEqual({ stage: 'flash' });
    }
    const r = s.retry();
    await confirming(s);
    s.confirm();
    await expect(r).resolves.toMatchObject({ flashVerified: true });
    expect(fake.flashImage().subarray(0, hexOf(NEW, SP10).length)).toEqual(hexOf(NEW, SP10));
    expect(s.state.retry).toBeNull();
  });

  it('keeps the retry when the reconnect finds no adapter or no light, or the retry is cancelled', async () => {
    const fake = sp10();
    const absent = sp10();
    absent.absent = true;
    const { s } = session([fake, absent]); // then: no port chosen, then the light again
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    fake.failWriteAfter = 3;
    s.confirm();
    await p.catch(() => undefined);
    expect((await rejection(s.retry())).code).toBe('no-light');
    expect(s.state.retry).toEqual({ stage: 'flash' });
    expect((await rejection(s.retry())).code).toBe('no-adapter');
    expect(s.state.retry).toEqual({ stage: 'flash' });
  });

  it('keeps the retry when its confirmation is cancelled', async () => {
    const fake = sp10();
    const { s } = await failedDuringWrites(fake);
    const r = s.retry();
    await confirming(s);
    s.cancel();
    expect((await rejection(r)).code).toBe('cancelled');
    expect(s.state.retry).toEqual({ stage: 'flash' });
    const again = s.retry();
    await confirming(s);
    s.confirm();
    await expect(again).resolves.toMatchObject({ flashVerified: true });
  });

  it('rejects retry() with nothing pending with invalid-options', async () => {
    const { s, open } = session([sp10()]);
    expect((await rejection(s.retry())).code).toBe('invalid-options');
    expect(open).not.toHaveBeenCalled();
  });

  it('start over drops the retry and points to the restore', async () => {
    const fake = sp10();
    const { s } = await failedDuringWrites(fake);
    await s.startOver();
    expect(s.state.retry).toBeNull();
    expect(s.state.restoreHint).toBe(true);
    expect((await rejection(s.retry())).code).toBe('invalid-options');
  });

  it('another operation instead of the retry gives the failed flash up and reads a new backup', async () => {
    const fake = sp10();
    const { s, handed } = await failedDuringWrites(fake);
    expect(s.state.retry).not.toBeNull();
    await s.read();
    expect(s.state.retry).toBeNull();
    expect(handed).toHaveLength(2);
    expect((await rejection(s.retry())).code).toBe('invalid-options');
  });

  it('retryContent: backup, new pages, erased pages and up to MAX_TORN_PAGES torn pages pass, anything else does not', () => {
    const padded = new Uint8Array(PAGE * 2).fill(0x01);
    const backupFlash = new Uint8Array(PAGE * 4).fill(0x02);
    const d = { padded, backupFlash };
    const flash = (fill: (f: Uint8Array) => void) => { const f = new Uint8Array(PAGE * 4).fill(0xff); fill(f); return f; };
    expect(retryContent(backupFlash, d, PAGE)).toBe('partial');
    expect(retryContent(flash(() => undefined), d, PAGE)).toBe('partial');
    expect(retryContent(flash((f) => f.fill(0x01, 0, PAGE)), d, PAGE)).toBe('partial');
    expect(retryContent(flash((f) => f.fill(0x01, 0, PAGE * 2)), d, PAGE)).toBe('new');
    // A page torn when the connection was cut, or one whose verify failed: the retry flashes again.
    expect(retryContent(flash((f) => f.fill(0x03, 0, PAGE / 2)), d, PAGE)).toBe('partial');
    expect(retryContent(flash((f) => { f.fill(0x01, 0, PAGE * 2); f[PAGE * 3] = 0; }), d, PAGE)).toBe('partial');
    expect(retryContent(flash((f) => { f.fill(0x01, 0, PAGE); f[PAGE] = 0; f[PAGE * 2] = 0; }), d, PAGE)).toBe('partial');
    // More torn pages than MAX_TORN_PAGES: another firmware.
    expect(MAX_TORN_PAGES).toBe(2);
    expect(retryContent(flash((f) => f.fill(0x03, 0, PAGE * 3)), d, PAGE)).toBe('other');
    expect(retryContent(flash((f) => f.fill(0x03)), d, PAGE)).toBe('other');
  });
});

describe('flash: the session rules of write() (add-widget-flash 2.8)', () => {
  it('a second call while the flash waits for its confirmation is busy', async () => {
    const { s } = session([sp10()]);
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    expect((await rejection(s.read())).code).toBe('busy');
    s.cancel();
    await p.catch(() => undefined);
  });

  it('checks the required values', async () => {
    const fake = sp10();
    const { s } = session([fake]);
    const e = await rejection(s.flash({ source: 'latest', require: { model: '0632' } }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'model', expected: '0632', found: '0631' } });
    expect(erased(fake)).toBe(false);
  });

  it('reads and hands over a backup, and awaits the keep hook, before the confirmation', async () => {
    const { s, handed } = session([sp10()]);
    const order: string[] = [];
    s.keepBackup = async () => { order.push('keep'); return 'kept'; };
    s.onBackup(() => order.push('backup'));
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    order.push('confirming');
    expect(order).toEqual(['backup', 'keep', 'confirming']);
    expect(handed).toHaveLength(1);
    s.cancel();
    await p.catch(() => undefined);
  });

  it('reuses the backup of a read, and reads a new one after a flash', async () => {
    const fake = sp10();
    const { s, handed } = session([fake]);
    await s.read();
    await confirmed(s, { source: 'latest' });
    expect(handed).toHaveLength(1);
    const r = await s.read();
    expect(handed).toHaveLength(2);
    expect(r).toMatchObject({ model: '0631', build: '2026-12-11' });
  });
});

describe('flash: the adapter replugged while the confirmation waits (Reforge, 2026-12-18)', () => {
  /** The first connection's port closed at the unplug: every call on it fails. */
  const unplug = (f: FakeProgrammer) => {
    const lost = async () => { throw new Error('Not connected'); };
    Object.assign(f, { readSignature: lost, readSection: lost, readSerial: lost, chipErase: lost, writeFlashPage: lost, writeEeprom: lost });
  };

  it('reconnects and flashes the same light', async () => {
    const first = sp10();
    const again = sp10();
    const { s, open } = session([first, again]);
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    unplug(first);
    s.confirm();
    const r = await p;
    expect(open).toHaveBeenCalledTimes(2);
    expect(r.flashVerified).toBe(true);
    expect(erased(again)).toBe(true);
  });

  it('refuses another light on the adapter, writing nothing', async () => {
    const first = sp10();
    const other = sp10({ serial: '0102030405060708090a' });
    const { s } = session([first, other]);
    const p = s.flash({ source: 'latest' });
    await confirming(s);
    unplug(first);
    s.confirm();
    const e = await rejection(p);
    expect(e.code).toBe('light-changed');
    expect(erased(other)).toBe(false);
  });
});
