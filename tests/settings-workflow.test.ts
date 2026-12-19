import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Workflow, type SettingsState } from '../src/workflow/machine';
import { isExperimentalMcu } from '../src/lib/mcu';
import { FakeProgrammer, type FakeOptions } from '../src/workflow/fake-programmer';
import type { CatalogSource } from '../src/lib/build-match';
import type { EepromLayout, ManifestEntry, ReleaseIndex, ReleaseManifest } from '../src/lib/manifest';
import { parseIntelHex } from '../src/lib/ihex';
import { decode, defaultsOf } from '../src/lib/settings';
import { FavouritesHub, MemoryFavouritesStore } from '../src/lib/favourites';
import type { Favourite } from '../src/lib/settings-model';
import type { Mcu } from '../src/lib/mcu';
import { MEMORY_MAPS } from '../src/workflow/memory-map';
import { settingsBlock } from '../src/ui/settings-view';
import { unmatchedFlash, vendorFlash } from './helpers';
import { fakeProgrammerFromUrl } from '../src/dev-fake';

const ROOT = join(__dirname, '..', 'public');
const json = <T>(p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8')) as T;
const catalog: CatalogSource = {
  index: async () => json<ReleaseIndex>('releases.json'),
  layoutIndex: async () => (existsSync(join(ROOT, 'layout-releases.json')) ? json<ReleaseIndex>('layout-releases.json') : { schema: 1, releases: [] }),
  manifest: async (p) => json<ReleaseManifest>(p),
  hexImage: async (e, m) => parseIntelHex(readFileSync(join(ROOT, 'releases', m.tag, 'hex', e.file), 'utf8')).data,
  layout: async (m, p) => json<EepromLayout>(`releases/${m.tag}/${p}`),
};
const manifest = json<ReleaseManifest>('releases/r2026-10-26/manifest.json');
const entry = (name: string) => manifest.entries.find((e) => e.name === name)!;
const image = (e: ManifestEntry) => parseIntelHex(readFileSync(join(ROOT, 'releases', manifest.tag, 'hex', e.file), 'utf8')).data;
const LUME = entry('hank-lume-x1');
const layout = json<EepromLayout>('releases/r2026-10-26/layouts/hank-lume-x1.json');
const idx = (name: string) => layout.fields.findIndex((f) => f.name === name);

function savedEeprom(size = 256, tweak?: (struct: Uint8Array) => void): Uint8Array {
  const e = new Uint8Array(size).fill(0xff);
  e[0] = 0xa5;
  const s = defaultsOf(layout);
  tweak?.(s);
  e.set(s, 1);
  return e;
}
const offsetOf = (name: string) => layout.fields[idx(name)].offset;

async function connected(opts: FakeOptions) {
  const fake = new FakeProgrammer(opts);
  const wf = new Workflow({ programmer: async () => fake, loadHex: async (e) => image(e), autoBackup: true, catalog });
  wf.setManifest(manifest);
  await wf.connect();
  return { wf, fake };
}
const editable = (s: SettingsState | null) => {
  if (s?.kind !== 'editable') throw new Error(`settings are ${s?.kind}`);
  return s;
};

describe('settings editor in the workflow (add-eeprom-editor 4.1, 4.2)', () => {
  it('offers the settings of a light that runs a release hex', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom() });
    const st = editable(wf.state.settings);
    expect(st).toMatchObject({ entry: { name: 'hank-lume-x1' }, release: 'r2026-10-26', saved: true });
    expect(st.current[idx('ramp_ceils')]).toEqual([130, 130, 110]);
  });

  it('shows an unknown build read-only with an issue link', async () => {
    const flash = unmatchedFlash(image(LUME));
    const { wf } = await connected({ mcu: 'avr32dd20', flash, eeprom: savedEeprom() });
    const s = wf.state.settings;
    expect(s).toMatchObject({ kind: 'unknown', reason: 'no-match' });
    expect(s?.kind === 'unknown' && s.issueUrl).toMatch(/^https:\/\/github\.com\/zeroflow\/anduril-webflasher\/issues\/new\?/);
  });

  it('shows nothing for an empty light', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20' });
    expect(wf.state.settings).toBeNull();
  });

  it('writes one changed byte after confirmation, verifies, and shows the result', async () => {
    const { wf, fake } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom() });
    wf.editSetting(idx('ramp_ceils'), 0, '120');
    expect(wf.settingsChanges().map((c) => `${c.label}: ${c.old} → ${c.new}`)).toEqual(['ramp_ceils[0]: 130 → 120']);
    wf.reviewSettings();
    expect(editable(wf.state.settings).confirming).toHaveLength(1);
    await wf.writeSettings();
    expect(fake.eepromWrites).toEqual(['6:1']);
    expect(wf.state.phase.name).toBe('ready');
    const st = editable(wf.state.settings);
    expect(st.current[idx('ramp_ceils')][0]).toBe(120);
    expect(st.confirming).toBeNull();
    expect(wf.state.notice?.text).toMatch(/Settings written and verified \(1 change\)/);
    // the session backup is still the copy from before the write
    expect(wf.state.backup!.sections.eeprom.data[6]).toBe(130);
  });

  it('cancelling the confirmation writes nothing and keeps the edits', async () => {
    const { wf, fake } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom() });
    wf.editSetting(idx('ramp_ceils'), 0, '120');
    wf.reviewSettings();
    wf.cancelSettingsWrite();
    expect(fake.eepromWrites).toEqual([]);
    expect(editable(wf.state.settings).inputs[idx('ramp_ceils')][0]).toBe('120');
  });

  it('refuses invalid values and empty change lists', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom() });
    expect(() => wf.reviewSettings()).toThrow(/Nothing to write/);
    wf.editSetting(idx('ramp_ceils'), 0, '300');
    expect(wf.editedValues()).toBeNull();
    expect(() => wf.reviewSettings()).toThrow(/Correct the marked values/);
  });

  it('writes struct then marker on a light without saved settings', async () => {
    const { wf, fake } = await connected({ mcu: 'avr32dd20', flash: image(LUME) });
    expect(editable(wf.state.settings).saved).toBe(false);
    wf.editSetting(idx('ramp_ceils'), 0, '120');
    wf.reviewSettings();
    await wf.writeSettings();
    expect(fake.eepromWrites[fake.eepromWrites.length - 1]).toBe('0:1');
    expect(fake.eepromWrites).toHaveLength(66);
    expect(editable(wf.state.settings).saved).toBe(true);
  });

  it('reports a read-back mismatch with the first differing field', async () => {
    const { wf, fake } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom() });
    fake.corruptEepromWrites = true;
    wf.editSetting(idx('ramp_ceils'), 0, '120');
    wf.reviewSettings();
    await wf.writeSettings();
    expect(wf.state.phase).toMatchObject({ name: 'settings-failed', kind: 'verify' });
    expect(wf.state.phase.name === 'settings-failed' && wf.state.phase.error).toMatch(/first at ramp_ceils\[0\].*backup taken before/);
  });

  it('reports a lost connection, and a reconnect reads a new backup', async () => {
    const { wf, fake } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom(), serial: '0102030405060708090a0b0c0d0e0f10' });
    fake.failEepromWriteAfter = 0;
    wf.editSetting(idx('ramp_ceils'), 0, '120');
    wf.reviewSettings();
    await wf.writeSettings();
    expect(wf.state.phase).toMatchObject({ name: 'settings-failed', kind: 'connection' });
    const before = wf.state.backup;
    await wf.connect();
    expect(wf.state.backup).not.toBe(before);
    // the edit of the failed write is back as a pending edit (keep-settings-edits-after-failed-write)
    const st = editable(wf.state.settings);
    expect(st.current[idx('ramp_ceils')][0]).toBe(130);
    expect(st.inputs[idx('ramp_ceils')][0]).toBe('120');
    expect(wf.settingsChanges().map((c) => c.label)).toEqual(['ramp_ceils[0]']);
    expect(wf.state.notice?.text).toMatch(/1 change that was not written is back in the editor/);
    expect(wf.state.notice?.text).not.toMatch(/different light/);
  });

  it('discards edits on a reconnect to the same chip', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom(), serial: '0102030405060708090a0b0c0d0e0f10' });
    wf.editSetting(idx('ramp_ceils'), 0, '120');
    await wf.connect();
    expect(editable(wf.state.settings).inputs[idx('ramp_ceils')][0]).toBe('130');
  });

});

describe('edits of a failed settings write (keep-settings-edits-after-failed-write 1.1, 2.1-2.3)', () => {
  const SERIAL = '0102030405060708090a0b0c0d0e0f10';
  /** A workflow whose light can be swapped for another fake between connects. */
  async function swappable(opts: FakeOptions) {
    const h = { fake: new FakeProgrammer(opts) };
    const wf = new Workflow({ programmer: async () => h.fake, loadHex: async (e) => image(e), autoBackup: true, catalog });
    wf.setManifest(manifest);
    await wf.connect();
    return { wf, h };
  }
  const updi = () => swappable({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom(), serial: SERIAL });
  async function failWrite(wf: Workflow, edits: [string, number, string][]) {
    for (const [name, el, v] of edits) wf.editSetting(idx(name), el, v);
    wf.reviewSettings();
    await wf.writeSettings();
    expect(wf.state.phase.name).toBe('settings-failed');
  }

  it('puts the edits back after a read-back that differs, on the same UPDI light', async () => {
    const { wf, h } = await updi();
    h.fake.corruptEepromWrites = true;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    expect(wf.hasUnwrittenEdits).toBe(true);
    h.fake.corruptEepromWrites = false;
    await wf.connect();
    expect(wf.hasUnwrittenEdits).toBe(false);
    expect(editable(wf.state.settings).inputs[idx('ramp_ceils')][0]).toBe('120');
    expect(wf.settingsChanges().map((c) => c.label)).toEqual(['ramp_ceils[0]']);
  });

  it('discards the edits on a light with another serial number', async () => {
    const { wf, h } = await updi();
    h.fake.failEepromWriteAfter = 0;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    h.fake = new FakeProgrammer({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom(), serial: '1102030405060708090a0b0c0d0e0f10' });
    await wf.connect();
    expect(editable(wf.state.settings).inputs[idx('ramp_ceils')][0]).toBe('130');
    expect(wf.settingsChanges()).toEqual([]);
    expect(wf.state.notice?.text).toMatch(/changes that were not written were discarded: another light is connected/);
    expect(wf.state.notice?.text).toMatch(/A different light is connected/);
  });

  it('lists only the changes not yet on the light when some were written', async () => {
    const { wf, h } = await updi();
    h.fake.failEepromWriteAfter = 1;
    await failWrite(wf, [['ramp_ceils', 0, '120'], ['ramp_ceils', 2, '100']]);
    expect(h.fake.eepromWrites).toHaveLength(1);
    await wf.connect();
    const st = editable(wf.state.settings);
    expect(st.inputs[idx('ramp_ceils')]).toEqual(['120', '130', '100']);
    expect(wf.settingsChanges()).toHaveLength(1);
    expect(wf.state.notice?.text).toMatch(/1 change that was not written is back/);
  });

  it('start over before reconnecting discards the edits', async () => {
    const { wf, h } = await updi();
    h.fake.failEepromWriteAfter = 0;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    await wf.startOver();
    expect(wf.hasUnwrittenEdits).toBe(false);
    await wf.connect();
    expect(editable(wf.state.settings).inputs[idx('ramp_ceils')][0]).toBe('130');
    expect(wf.state.notice?.text ?? '').not.toMatch(/not written/);
  });

  it('a flash write discards the edits (locked path, where no backup settles them)', async () => {
    const { wf, h } = await updi();
    h.fake.failEepromWriteAfter = 0;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    expect(wf.hasUnwrittenEdits).toBe(true);
    h.fake = new FakeProgrammer({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom(), serial: SERIAL, locked: true });
    await wf.connect();
    expect(wf.state.phase.name).toBe('locked');
    expect(wf.hasUnwrittenEdits).toBe(true);
    await wf.confirmEraseLocked();
    wf.select(LUME);
    await wf.flash();
    expect(wf.state.phase.name).toBe('verified');
    expect(wf.hasUnwrittenEdits).toBe(false);
  });

  it('discards the edits when the light is no longer matched to the layout', async () => {
    const { wf, h } = await updi();
    h.fake.failEepromWriteAfter = 0;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    h.fake = new FakeProgrammer({ mcu: 'avr32dd20', flash: unmatchedFlash(image(LUME)), eeprom: h.fake.region('eeprom'), serial: SERIAL });
    await wf.connect();
    expect(wf.state.settings?.kind).not.toBe('editable');
    expect(wf.state.notice?.text).toMatch(/discarded: the settings layout of the light differs/);
  });

  describe('ISP light (no serial number)', () => {
    const isp = manifest.entries.find((e) => e.mcu === 'attiny85' && e.layout)!;
    const ispLayout = json<EepromLayout>(`releases/r2026-10-26/${isp.layout}`);
    const ceil = ispLayout.fields.findIndex((f) => f.name === 'ramp_ceils');
    const ispEeprom = () => {
      const e = new Uint8Array(MEMORY_MAPS.attiny85.regions.eeprom.size).fill(0xff);
      e[0] = 0xa5;
      e.set(defaultsOf(ispLayout), 1);
      return e;
    };
    async function failedIsp(set: (fake: FakeProgrammer) => void) {
      const r = await swappable({ mcu: 'attiny85', flash: image(isp), eeprom: ispEeprom() });
      const cur = editable(r.wf.state.settings).current[ceil];
      set(r.h.fake);
      r.wf.editSetting(ceil, 0, String(cur[0] - 1));
      r.wf.editSetting(ceil, 2, String(cur[2] - 1));
      r.wf.reviewSettings();
      await r.wf.writeSettings();
      expect(r.wf.state.phase.name).toBe('settings-failed');
      return { ...r, cur };
    }

    it('puts the edits back after a lost connection when every byte is old or new', async () => {
      const { wf, cur } = await failedIsp((f) => { f.failEepromWriteAfter = 1; });
      await wf.connect();
      expect(editable(wf.state.settings).inputs[ceil]).toEqual([String(cur[0] - 1), String(cur[1]), String(cur[2] - 1)]);
      expect(wf.settingsChanges()).toHaveLength(1);
      expect(wf.state.notice?.text).toMatch(/back in the editor/);
      expect(wf.state.notice?.text).not.toMatch(/different light/);
    });

    it('discards the edits when another byte of the EEPROM changed', async () => {
      const { wf, h } = await failedIsp((f) => { f.failEepromWriteAfter = 1; });
      const e = h.fake.region('eeprom');
      e[e.length - 1] ^= 0x55;
      h.fake = new FakeProgrammer({ mcu: 'attiny85', flash: image(isp), eeprom: e });
      await wf.connect();
      expect(wf.settingsChanges()).toEqual([]);
      expect(wf.state.notice?.text).toMatch(/discarded: the light could not be confirmed as the one the write was meant for/);
    });

    it('discards the edits after a read-back that differs (a byte neither old nor new)', async () => {
      const { wf, h } = await failedIsp((f) => { f.corruptEepromWrites = true; });
      h.fake.corruptEepromWrites = false;
      await wf.connect();
      expect(wf.settingsChanges()).toEqual([]);
      expect(wf.state.notice?.text).toMatch(/could not be confirmed/);
    });
  });
});

describe('one-press retry of a failed settings write (retry-settings-write 1.2-1.5)', () => {
  const SERIAL = '0102030405060708090a0b0c0d0e0f10';
  async function swappable(opts: FakeOptions, autoBackup = true) {
    const h = { fake: new FakeProgrammer(opts) };
    const wf = new Workflow({ programmer: async () => h.fake, loadHex: async (e) => image(e), autoBackup, catalog });
    wf.setManifest(manifest);
    await wf.connect();
    if (!autoBackup) await wf.backup();
    return { wf, h };
  }
  const updi = (autoBackup = true) => swappable({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom(), serial: SERIAL }, autoBackup);
  async function failWrite(wf: Workflow, edits: [string, number, string][]) {
    for (const [name, el, v] of edits) wf.editSetting(idx(name), el, v);
    wf.reviewSettings();
    await wf.writeSettings();
    expect(wf.state.phase.name).toBe('settings-failed');
  }
  const connects = (f: FakeProgrammer) => f.log.filter((l) => l === 'connect').length;

  it('after a lost connection: one press reconnects, backs up, writes and verifies', async () => {
    for (const autoBackup of [true, false]) {
      const { wf, h } = await updi(autoBackup);
      h.fake.failEepromWriteAfter = 0;
      await failWrite(wf, [['ramp_ceils', 0, '120']]);
      const before = wf.state.backup;
      await wf.retrySettingsWrite('last');
      expect(wf.state.phase.name).toBe('ready');
      expect(wf.state.backup).not.toBe(before);
      const st = editable(wf.state.settings);
      expect(st.current[idx('ramp_ceils')][0]).toBe(120);
      expect(st.confirming).toBeNull();
      expect(h.fake.eepromWrites).toEqual(['6:1']);
      expect(wf.state.notice?.text).toMatch(/^Settings written and verified \(1 change\)\. The light starts/);
      expect(wf.hasUnwrittenEdits).toBe(false);
    }
  });

  it('writes nothing when another light answers', async () => {
    const { wf, h } = await updi();
    h.fake.failEepromWriteAfter = 0;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    h.fake = new FakeProgrammer({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom(), serial: '1102030405060708090a0b0c0d0e0f10' });
    await wf.retrySettingsWrite('last');
    expect(h.fake.eepromWrites).toEqual([]);
    expect(wf.state.phase.name).toBe('ready');
    expect(editable(wf.state.settings).current[idx('ramp_ceils')][0]).toBe(130);
    expect(wf.settingsChanges()).toEqual([]);
    expect(wf.state.notice?.text).toMatch(/discarded: another light is connected/);
  });

  describe('ISP light (attiny85)', () => {
    const isp = manifest.entries.find((e) => e.mcu === 'attiny85' && e.layout)!;
    const ispLayout = json<EepromLayout>(`releases/r2026-10-26/${isp.layout}`);
    const ceil = ispLayout.fields.findIndex((f) => f.name === 'ramp_ceils');
    const ispEeprom = () => {
      const e = new Uint8Array(MEMORY_MAPS.attiny85.regions.eeprom.size).fill(0xff);
      e[0] = 0xa5;
      e.set(defaultsOf(ispLayout), 1);
      return e;
    };
    async function failedIsp(set: (fake: FakeProgrammer) => void) {
      const r = await swappable({ mcu: 'attiny85', flash: image(isp), eeprom: ispEeprom() });
      const cur = editable(r.wf.state.settings).current[ceil];
      set(r.h.fake);
      r.wf.editSetting(ceil, 0, String(cur[0] - 1));
      r.wf.reviewSettings();
      await r.wf.writeSettings();
      expect(r.wf.state.phase.name).toBe('settings-failed');
      return { ...r, cur };
    }

    it('writes nothing when the EEPROM changed elsewhere', async () => {
      const { wf, h } = await failedIsp((f) => { f.failEepromWriteAfter = 0; });
      const e = h.fake.region('eeprom');
      e[e.length - 1] ^= 0x55;
      h.fake = new FakeProgrammer({ mcu: 'attiny85', flash: image(isp), eeprom: e });
      await wf.retrySettingsWrite('last');
      expect(h.fake.eepromWrites).toEqual([]);
      expect(wf.settingsChanges()).toEqual([]);
      expect(wf.state.notice?.text).toMatch(/could not be confirmed/);
    });

    it('after a read-back that differs: writes again on the same connection', async () => {
      const { wf, h, cur } = await failedIsp((f) => { f.corruptEepromWrites = true; });
      const backup = wf.state.backup;
      h.fake.corruptEepromWrites = false;
      const n = connects(h.fake);
      await wf.retrySettingsWrite('last');
      expect(connects(h.fake)).toBe(n);
      expect(wf.state.phase.name).toBe('ready');
      expect(wf.state.backup).toBe(backup);
      expect(editable(wf.state.settings).current[ceil][0]).toBe(cur[0] - 1);
      expect(wf.state.notice?.text).toMatch(/written and verified \(1 change\)/);
    });
  });

  it('after a read-back that differs: no reconnect, same session backup', async () => {
    const { wf, h } = await updi();
    h.fake.corruptEepromWrites = true;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    const backup = wf.state.backup;
    h.fake.corruptEepromWrites = false;
    const n = connects(h.fake);
    await wf.retrySettingsWrite('last');
    expect(connects(h.fake)).toBe(n);
    expect(h.fake.eepromWrites).toEqual(['6:1', '6:1']);
    expect(wf.state.phase.name).toBe('ready');
    expect(wf.state.backup).toBe(backup);
    expect(editable(wf.state.settings).current[idx('ramp_ceils')][0]).toBe(120);
    expect(wf.state.notice?.text).toMatch(/Settings written and verified \(1 change\)/);
    expect(wf.state.notice?.text).not.toMatch(/already on the light/);
  });

  it('after a read-back that differs on a write after a flash: returns to the flash result', async () => {
    const { wf, h } = await updi();
    await wf.restoreSessionBackup();
    const verified = wf.state.phase;
    expect(verified.name).toBe('verified');
    h.fake.corruptEepromWrites = true;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    h.fake.corruptEepromWrites = false;
    await wf.retrySettingsWrite('last');
    expect(wf.state.phase).toBe(verified);
    const st = editable(wf.state.settings);
    expect(st.saved).toBe(true);
    expect(st.current[idx('ramp_ceils')][0]).toBe(120);
    expect(wf.state.notice?.text).toMatch(/Settings written and verified/);
  });

  it('counts the changes that were already on the light', async () => {
    const { wf, h } = await updi();
    h.fake.failEepromWriteAfter = 2;
    await failWrite(wf, [['ramp_ceils', 0, '120'], ['ramp_ceils', 2, '100'], ['autolock_time', 0, '10']]);
    expect(h.fake.eepromWrites).toHaveLength(2);
    await wf.retrySettingsWrite('last');
    expect(h.fake.eepromWrites).toHaveLength(3);
    expect(wf.state.phase.name).toBe('ready');
    expect(editable(wf.state.settings).current[idx('autolock_time')][0]).toBe(10);
    expect(wf.state.notice?.text).toMatch(/Settings written and verified \(1 change\)\. 2 changes were already on the light from the failed attempt\./);
  });

  it('writes nothing when every change landed and only the read-back was lost', async () => {
    const { wf, h } = await updi();
    h.fake.failReadAfter = 0;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    expect(wf.state.phase).toMatchObject({ kind: 'connection' });
    await wf.retrySettingsWrite('last');
    expect(h.fake.eepromWrites).toEqual(['6:1']);
    expect(wf.state.phase.name).toBe('ready');
    expect(editable(wf.state.settings).current[idx('ramp_ceils')][0]).toBe(120);
    expect(wf.settingsChanges()).toEqual([]);
    expect(wf.state.notice?.text).toMatch(/^All changes are already on the light\./);
  });

  it('no light on the retry: stays on the failed-write result, and a second press writes', async () => {
    const { wf, h } = await updi();
    h.fake.failEepromWriteAfter = 0;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    const backup = wf.state.backup;
    const settings = wf.state.settings;
    const error = wf.state.phase.name === 'settings-failed' && wf.state.phase.error;
    h.fake.absent = true;
    await wf.retrySettingsWrite('last');
    expect(wf.state.phase).toMatchObject({ name: 'settings-failed', kind: 'connection', error, retry: expect.stringMatching(/^No light answered on the adapter \(.+\)\. Check the contact and press "retry write" again\.$/) });
    expect(wf.state.backup).toBe(backup);
    expect(wf.state.settings).toBe(settings);
    expect(wf.hasUnwrittenEdits).toBe(true);
    h.fake.absent = false;
    await wf.retrySettingsWrite('last');
    expect(wf.state.phase.name).toBe('ready');
    expect(editable(wf.state.settings).current[idx('ramp_ceils')][0]).toBe(120);
  });

  it('a retry whose write fails again keeps the edits for the next press', async () => {
    const { wf, h } = await updi();
    h.fake.failEepromWriteAfter = 0;
    await failWrite(wf, [['ramp_ceils', 0, '120']]);
    h.fake.failEepromWriteAfter = 0;
    await wf.retrySettingsWrite('last');
    expect(wf.state.phase).toMatchObject({ name: 'settings-failed', kind: 'connection' });
    expect(wf.hasUnwrittenEdits).toBe(true);
    expect(editable(wf.state.settings).inputs[idx('ramp_ceils')][0]).toBe('120');
    await wf.retrySettingsWrite('last');
    expect(wf.state.phase.name).toBe('ready');
    expect(editable(wf.state.settings).current[idx('ramp_ceils')][0]).toBe(120);
  });

  it('refuses a retry when no write failed', async () => {
    const { wf } = await updi();
    await expect(wf.retrySettingsWrite('last')).rejects.toThrow(/Nothing to retry/);
  });
});

describe('settings after a verified flash (add-settings-after-flash)', () => {
  const oldManifest = json<ReleaseManifest>('releases/r2026-09-12/manifest.json');
  const oldImage = (name: string) => {
    const e = oldManifest.entries.find((x) => x.name === name)!;
    return parseIntelHex(readFileSync(join(ROOT, 'releases', oldManifest.tag, 'hex', e.file), 'utf8')).data;
  };

  it('offers the new build\'s editor after an update, with its defaults and no saved settings', async () => {
    const { wf, fake } = await connected({ mcu: 'avr32dd20', flash: oldImage('hank-lume-x1'), eeprom: savedEeprom() });
    // the light's own build is the r2026-09-12 entry
    expect(editable(wf.state.settings)).toMatchObject({ entry: { name: 'hank-lume-x1' }, release: 'r2026-09-12' });
    await wf.flash();
    expect(wf.state.phase).toMatchObject({ name: 'verified', target: { kind: 'update', release: 'r2026-10-26' } });
    const st = editable(wf.state.settings);
    expect(st).toMatchObject({ entry: { name: 'hank-lume-x1' }, release: 'r2026-10-26', saved: false });
    expect(st.current).toEqual(decode(layout, new Uint8Array(256).fill(0xff)).values);
    expect(fake.log.filter((l) => l === 'chipErase')).toHaveLength(1);
  });

  it('shows no editor after restoring an image that matches no build', async () => {
    const flash = unmatchedFlash(image(LUME));
    const { wf } = await connected({ mcu: 'avr32dd20', flash, eeprom: savedEeprom() });
    await wf.restoreSessionBackup();
    expect(wf.state.phase.name).toBe('verified');
    expect(wf.state.settings).toBeNull();
  });

  it('offers the editor after restoring a release image', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom() });
    await wf.restoreSessionBackup();
    expect(editable(wf.state.settings).saved).toBe(false);
  });

  it('still reports the flash as verified when the settings read fails', async () => {
    const { wf, fake } = await connected({ mcu: 'avr32dd20', flash: oldImage('hank-lume-x1') });
    // the EEPROM read after the flash verify and the fuse check loses the connection
    const orig = fake.readSection.bind(fake);
    fake.readSection = async (section, mcu, offset, size) => {
      if (section === 'eeprom' && wf.state.phase.name === 'flashing') fake.failReadAfter = 0;
      return orig(section, mcu, offset, size);
    };
    await wf.flash();
    expect(wf.state.phase).toMatchObject({ name: 'verified' });
    expect(wf.state.settings).toMatchObject({ kind: 'error', message: expect.stringMatching(/could not be read after flashing.*Reconnect/) });
    expect(wf.state.recovery).toBeNull();
  });

  it('flash, apply favourites, write: returns to the flash result without a new backup', async () => {
    const store = new MemoryFavouritesStore();
    const hub = new FavouritesHub(store);
    await hub.ready();
    await hub.save([{ field: 'ramp_ceils', element: 0, value: { level: 120, of: 150 } }], null);
    const fake = new FakeProgrammer({ mcu: 'avr32dd20', flash: oldImage('hank-lume-x1'), eeprom: savedEeprom() });
    const wf = new Workflow({ programmer: async () => fake, loadHex: async (e) => image(e), autoBackup: true, catalog, favourites: hub });
    wf.setManifest(manifest);
    await wf.connect();
    const backup = wf.state.backup;
    await wf.flash();
    const phase = wf.state.phase;
    wf.applyFavourites();
    wf.reviewSettings();
    expect(editable(wf.state.settings).confirming!.map((c) => c.text.to)).toEqual(['level 120']);
    await wf.writeSettings();
    expect(wf.state.phase).toBe(phase);
    expect(wf.state.backup).toBe(backup);
    const st = editable(wf.state.settings);
    expect(st.saved).toBe(true);
    expect(st.current[idx('ramp_ceils')][0]).toBe(120);
    expect(wf.state.notice?.text).toMatch(/Settings written and verified/);
    // the light keeps them: a fresh read of its EEPROM holds the marker and the ceiling
    const e = await fake.readSection('eeprom', 'avr32dd20', 0, 256);
    expect([e[0], e[1 + offsetOf('ramp_ceils')]]).toEqual([0xa5, 120]);
  });

  it('keeps the settings when going back to the firmware choice', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20', flash: oldImage('hank-lume-x1') });
    await wf.flash();
    const st = wf.state.settings;
    wf.chooseAgain();
    expect(wf.state.settings).toBe(st);
  });
});


describe('settings by meaning in the workflow (add-settings-semantics 4.1)', () => {
  it('confirms a packed aux change by meaning', async () => {
    const eeprom = savedEeprom(256, (st) => { st[offsetOf('auxrgb_off_mode')] = 16; });
    const { wf, fake } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom });
    wf.editSettingControl(idx('auxrgb_off_mode'), 0, { hi: 0 });
    expect(editable(wf.state.settings).inputs[idx('auxrgb_off_mode')][0]).toBe('0');
    wf.reviewSettings();
    expect(editable(wf.state.settings).confirming!.map((c) => c.text)).toEqual([
      { label: 'RGB aux LEDs while off', name: 'auxrgb_off_mode', from: 'low, red', to: 'off' },
    ]);
    await wf.writeSettings();
    expect(fake.eepromWrites).toEqual([`${1 + offsetOf('auxrgb_off_mode')}:1`]);
    expect(editable(wf.state.settings).current[idx('auxrgb_off_mode')][0]).toBe(0);
  });

  it('keeps an unnamed colour when another field is written', async () => {
    const eeprom = savedEeprom(256, (st) => { st[offsetOf('auxrgb_off_mode')] = 15; });
    const { wf, fake } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom });
    wf.editSetting(idx('ramp_ceils'), 0, '120');
    wf.reviewSettings();
    expect(editable(wf.state.settings).confirming!.map((c) => c.text.name)).toEqual(['ramp_ceils[0]']);
    await wf.writeSettings();
    expect(fake.eepromWrites).toEqual(['6:1']);
    expect(editable(wf.state.settings).current[idx('auxrgb_off_mode')][0]).toBe(15);
  });

  it('edits nibbles and mask bits from controls, keeping the rest', async () => {
    const eeprom = savedEeprom(256, (st) => { st[offsetOf('auxrgb_off_mode')] = 0x0f; });
    const { wf } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom });
    const aux = idx('auxrgb_off_mode');
    wf.editSettingControl(aux, 0, { hi: 1 });
    expect(editable(wf.state.settings).inputs[aux][0]).toBe(String(0x1f));
    expect(wf.editedValues()).not.toBeNull(); // the unnamed colour is kept, so the value is valid
    wf.editSettingControl(aux, 0, { lo: 4 });
    expect(editable(wf.state.settings).inputs[aux][0]).toBe(String(0x14));
    const mask = idx('channel_modes_enabled');
    const before = editable(wf.state.settings).current[mask][0];
    wf.editSettingControl(mask, 0, { bit: 1, on: !(before & 2) });
    expect(Number(editable(wf.state.settings).inputs[mask][0])).toBe(before ^ 2);
    wf.editSettingControl(idx('strobe_type'), 0, { set: 3 });
    expect(wf.settingsChanges().map((c) => c.label)).toEqual(['channel_modes_enabled', 'strobe_type', 'auxrgb_off_mode']);
  });

  it('refuses a level above the ramp size', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom() });
    wf.editSetting(idx('ramp_ceils'), 0, '160');
    expect(wf.editedValues()).toBeNull();
    expect(() => wf.reviewSettings()).toThrow(/Correct the marked values/);
  });
});

describe('ISP settings are editable, marked experimental (add-settings-semantics 4.2)', () => {
  it('writes the settings of an attiny1634 light', async () => {
    const isp = manifest.entries.find((e) => e.mcu === 'attiny1634' && e.layout)!;
    const ispLayout = json<EepromLayout>(`releases/r2026-10-26/${isp.layout}`);
    const eeprom = new Uint8Array(256).fill(0xff);
    eeprom[0] = 0xa5;
    eeprom.set(defaultsOf(ispLayout), 1);
    const { wf, fake } = await connected({ mcu: 'attiny1634', flash: image(isp), eeprom });
    expect(isExperimentalMcu('attiny1634')).toBe(true);
    const ceil = ispLayout.fields.findIndex((f) => f.name === 'ramp_ceils');
    wf.editSetting(ceil, 0, String(editable(wf.state.settings).current[ceil][0] - 1));
    wf.reviewSettings();
    await wf.writeSettings();
    expect(fake.eepromWrites).toEqual([`${1 + ispLayout.fields[ceil].offset}:1`]);
    expect(wf.state.notice?.text).toMatch(/written and verified/);
  });
});

// ---- favourites (add-favourite-settings 5.1, 5.2) ----

describe('favourites in the light editor', () => {
  const lightOf = (name: string, tweak?: Record<string, number>) => {
    const e = entry(name);
    const l = json<EepromLayout>(`releases/${manifest.tag}/${e.layout}`);
    const eeprom = new Uint8Array(MEMORY_MAPS[e.mcu as Mcu].regions.eeprom.size).fill(0xff);
    eeprom[l.eepStart] = 0xa5;
    const struct = defaultsOf(l);
    for (const [f, v] of Object.entries(tweak ?? {})) struct[l.fields.find((x) => x.name === f)!.offset] = v;
    eeprom.set(struct, l.eepStart + 1);
    return { e, l, eeprom, ix: (n: string) => l.fields.findIndex((f) => f.name === n) };
  };
  async function withFavourites(name: string, items: Favourite[] = [], tweak?: Record<string, number>) {
    const { e, l, eeprom, ix } = lightOf(name, tweak);
    const store = new MemoryFavouritesStore();
    const hub = new FavouritesHub(store);
    await hub.ready();
    if (items.length) await hub.save(items, null);
    const fake = new FakeProgrammer({ mcu: e.mcu as Mcu, flash: image(e), eeprom });
    const wf = new Workflow({ programmer: async () => fake, loadHex: async (x) => image(x), autoBackup: true, catalog, favourites: hub });
    wf.setManifest(manifest);
    await wf.connect();
    return { wf, fake, hub, store, l, ix };
  }
  const LIGHTNING: Favourite = { field: 'strobe_type', element: null, value: { key: 'lightning_storm' } };
  const POLICE: Favourite = { field: 'strobe_type', element: null, value: { key: 'police_color_strobe' } };

  it('marks an edited ceiling 120 as level 120 of 150, without writing', async () => {
    const { wf, fake, hub, ix } = await withFavourites('hank-emisar-d4v2');
    wf.editSetting(ix('ramp_ceils'), 0, '120');
    await wf.toggleFavourite(ix('ramp_ceils'), 0);
    expect(hub.items).toEqual([{ field: 'ramp_ceils', element: 0, value: { level: 120, of: 150 } }]);
    expect(wf.state.favourites).toEqual(hub.items);
    expect(fake.eepromWrites).toEqual([]);
    // the mark shows as pressed; toggling again removes it
    expect(settingsBlock(wf.state, wf, true).html).toMatch(new RegExp(`data-fav="${ix('ramp_ceils')}:0" aria-pressed="true"`));
    await wf.toggleFavourite(ix('ramp_ceils'), 0);
    expect(hub.items).toEqual([]);
  });

  it('states why an unnamed aux colour cannot be a favourite, and offers no mark for calibration', async () => {
    const { wf, ix } = await withFavourites('hank-emisar-d4v2', [], { auxrgb_off_mode: 0x1f });
    await expect(wf.toggleFavourite(ix('auxrgb_off_mode'), 0)).rejects.toThrow(/colour 15 is not named by this build/);
    const h = settingsBlock(wf.state, wf, true).html;
    expect(h).toContain('not a favourite: colour 15 is not named by this build');
    expect(h).not.toContain(`data-fav="${ix('voltage_correction')}:0"`);
  });

  it('applies lightning storm to a 2ch-fet as strobe_type 3, confirmed as a change, written only after confirmation', async () => {
    const { wf, fake, ix } = await withFavourites('hank-emisar-2ch-fet', [LIGHTNING]);
    const before = editable(wf.state.settings).current[ix('strobe_type')][0];
    expect(before).not.toBe(3);
    wf.applyFavourites();
    const st = editable(wf.state.settings);
    expect(st.inputs[ix('strobe_type')][0]).toBe('3');
    expect(st.applied).toMatchObject({ applied: [{ label: 'Strobe mode', value: 'lightning storm' }], notAvailable: [] });
    expect(fake.eepromWrites).toEqual([]);
    wf.reviewSettings();
    expect(editable(wf.state.settings).confirming!.map((c) => c.text.to)).toEqual(['lightning storm']);
    expect(fake.eepromWrites).toEqual([]);
    await wf.writeSettings();
    expect(wf.state.phase.name).toBe('ready');
    expect(editable(wf.state.settings).current[ix('strobe_type')][0]).toBe(3);
  });

  it('reports police colour strobe as not available on an e01 and leaves strobe_type', async () => {
    const { wf, ix } = await withFavourites('fireflies-e01', [POLICE, { field: 'autolock_time', element: null, value: { n: 10 } }]);
    const before = editable(wf.state.settings).inputs[ix('strobe_type')][0];
    wf.applyFavourites();
    const st = editable(wf.state.settings);
    expect(st.inputs[ix('strobe_type')][0]).toBe(before);
    expect(st.applied!.notAvailable).toEqual([{ label: 'Strobe mode', value: 'police colour strobe', reason: 'not available on this build: no police colour strobe' }]);
    expect(st.inputs[ix('autolock_time')][0]).toBe('10');
    expect(settingsBlock(wf.state, wf, true).html).toContain('Not available on this build, left out');
  });

  it('offers the actions above and below the table, in the same state (add-settings-after-flash 3.1)', async () => {
    const { wf, ix } = await withFavourites('hank-emisar-2ch-fet', [LIGHTNING]);
    const count = (h: string, re: RegExp) => (h.match(re) ?? []).length;
    let h = settingsBlock(wf.state, wf, true).html;
    expect(count(h, /data-action="apply-favourites"/g)).toBe(2);
    expect(count(h, /data-action="review-settings"[^>]*disabled/g)).toBe(2);
    expect(count(h, /Change a value to write it\./g)).toBe(2);
    expect(h).toContain('aria-label="settings actions"');
    expect(h).toContain('aria-label="settings actions, end of list"');
    const table = h.indexOf('<table class="settings-table');
    expect(h.indexOf('data-action="apply-favourites"')).toBeLessThan(table);
    expect(h.lastIndexOf('data-action="apply-favourites"')).toBeGreaterThan(table);
    // apply report above the table, with the review key
    wf.applyFavourites();
    h = settingsBlock(wf.state, wf, true).html;
    expect(h.indexOf('class="apply-report"')).toBeLessThan(h.indexOf('<table class="settings-table'));
    expect(h.indexOf('review 1 change')).toBeLessThan(h.indexOf('<table class="settings-table'));
    // invalid: both review keys disabled, each with the reason
    wf.editSetting(ix('ramp_ceils'), 0, '999');
    h = settingsBlock(wf.state, wf, true).html;
    expect(count(h, /data-action="review-settings"[^>]*disabled/g)).toBe(2);
    expect(count(h, /Correct the marked values first\./g)).toBe(2);
    // the confirmation precedes the table, and no action row is shown meanwhile
    wf.editSetting(ix('ramp_ceils'), 0, editable(wf.state.settings).current[ix('ramp_ceils')][0].toString());
    wf.reviewSettings();
    h = settingsBlock(wf.state, wf, true).html;
    expect(h.indexOf('class="confirm"')).toBeLessThan(h.indexOf('<table class="settings-table'));
    expect(h).not.toContain('data-action="review-settings"');
    expect(h).not.toContain('data-action="apply-favourites"');
  });

  it('reports a favourite equal to the light as already set', async () => {
    const { wf, l, ix } = await withFavourites('hank-emisar-2ch-fet');
    const now = editable(wf.state.settings).current[ix('autolock_time')][0];
    await wf.toggleFavourite(ix('autolock_time'), 0);
    wf.applyFavourites();
    expect(editable(wf.state.settings).applied).toMatchObject({ applied: [], alreadySet: [{ label: 'Auto lock' }] });
    expect(wf.settingsChanges()).toEqual([]);
    expect(l.fields[ix('autolock_time')]).toBeDefined();
    expect(now).toBeGreaterThanOrEqual(0);
  });
});

describe('settings of a light matched by defaults (add-defaults-match 4.3, 5.2)', () => {
  const vendor = () => vendorFlash(image(LUME));

  it('reaches the editor with evidence defaults, from the nearest release whose defaults are found', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20', flash: vendor(), eeprom: savedEeprom() });
    expect(editable(wf.state.settings)).toMatchObject({ evidence: 'defaults', entry: { name: 'hank-lume-x1' }, release: 'r2026-10-26', saved: true });
  });

  it('is editable on a blank EEPROM', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20', flash: vendor(), eeprom: new Uint8Array(256).fill(0xff) });
    expect(editable(wf.state.settings)).toMatchObject({ evidence: 'defaults', saved: false });
  });

  it('is blocked, by name and read-only, when a saved value is out of range', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20', flash: vendor(), eeprom: savedEeprom(256, (s) => { s[offsetOf('ramp_style')] = 7; }) });
    const st = wf.state.settings;
    expect(st).toMatchObject({ kind: 'blocked', saved: true, release: 'r2026-10-26' });
    expect(st?.kind === 'blocked' && st.why).toContain('ramp_style');
    expect(st?.kind === 'blocked' && st.issueUrl).toMatch(/^https:\/\/github\.com\//);
  });

  it('is blocked when the marker is elsewhere', async () => {
    const e = new Uint8Array(256).fill(0xff);
    e[0x80] = 0xa5;
    e.set(defaultsOf(layout), 0x81);
    const { wf } = await connected({ mcu: 'avr32dd20', flash: vendor(), eeprom: e });
    expect(wf.state.settings).toMatchObject({ kind: 'blocked', saved: false });
    expect(wf.state.settings?.kind === 'blocked' && wf.state.settings.why).toMatch(/not where this layout puts them/);
  });

  it('an identical match has evidence identical', async () => {
    const { wf } = await connected({ mcu: 'avr32dd20', flash: image(LUME), eeprom: savedEeprom() });
    expect(editable(wf.state.settings).evidence).toBe('identical');
  });
});

describe('dev fake: vendor firmware matched by defaults (add-defaults-match 7.1)', () => {
  afterEach(() => vi.unstubAllGlobals());

  // reforge-2025-releases: r2025-07-07, the only ToyKeeper layout-only release with this light, now has firmware
  it.skip('?fake=attiny1634&vendor=hank-emisar-d4v2&settings=saved is editable with the experimental notice', async () => {
    // the page's catalog below the base, served from public/
    vi.stubGlobal('fetch', async (url: string) => {
      const p = join(ROOT, decodeURIComponent(url.replace('https://page.example/', '')));
      return existsSync(p) ? new Response(readFileSync(p)) : new Response('', { status: 404 });
    });
    const programmer = fakeProgrammerFromUrl('?fake=attiny1634&vendor=hank-emisar-d4v2&settings=saved', 'https://page.example/')!;
    const wf = new Workflow({ programmer, loadHex: async (e) => image(e), autoBackup: true, catalog });
    wf.setManifest(manifest);
    await wf.connect();
    expect(wf.state.backup?.versionString).toBe('0113.2025-11-02');
    const st = editable(wf.state.settings);
    expect(st).toMatchObject({ evidence: 'defaults', entry: { name: 'hank-emisar-d4v2' }, release: 'r2025-07-07', saved: true });
    const html = settingsBlock(wf.state, wf, true).html;
    expect(html).toContain('matched by default values, not by an identical build: <strong>0113 hank-emisar-d4v2</strong> from release r2025-07-07');
  });
});

describe('fork layout match (add-fork-layouts 4.2)', () => {
  it('names the fork and commit for loneoceans\' Lume X1 build, with the experimental notice', async () => {
    const hex = readFileSync(join(__dirname, 'fixtures', 'loneoceans', 'anduril.fireflies-lume-x1-40w-2026-02-18.hex'), 'utf8');
    const flash = new Uint8Array(MEMORY_MAPS.attiny1616.regions.flash.size).fill(0xff);
    flash.set(parseIntelHex(hex).data);
    const { wf } = await connected({ mcu: 'attiny1616', flash, eeprom: new Uint8Array(256).fill(0xff) });
    const st = editable(wf.state.settings);
    expect(st).toMatchObject({
      evidence: 'defaults', entry: { name: 'fireflies-lume-x1-40w' }, saved: false,
      release: 'loneoceans-7b19a51', source: 'loneoceans/anduril, commit 7b19a51',
    });
    const html = settingsBlock(wf.state, wf, true).html;
    expect(html).toContain('matched by default values, not by an identical build: <strong>0461 fireflies-lume-x1-40w</strong> from loneoceans/anduril, commit 7b19a51');
    expect(html).toContain('<span class="tag">experimental</span>');
    expect(html).not.toContain('from release loneoceans');
  });
});
