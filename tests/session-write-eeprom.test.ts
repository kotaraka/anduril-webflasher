import { describe, expect, it } from 'vitest';
import type { CatalogSource } from '../src/lib/build-match';
import { parseIntelHex, toIntelHex } from '../src/lib/ihex';
import type { EepromLayout, ManifestEntry, ReleaseManifest } from '../src/lib/manifest';
import { FakeProgrammer } from '../src/workflow/fake-programmer';
import { NO_LAYOUT_WARNING } from '../src/core/session';
import { brokenCatalog, catalog, confirming, eepromOf, hexOf, layoutOf, lightOf, rejection, session } from './session-helpers';
import { fixture, unmatchedFlash, vendorFlash } from './helpers';

const NEW = 'r2026-10-26';
const LUME = layoutOf(NEW, 'hank-lume-x1'); // 0281, avr32dd20
const made = { model: '0281', build: '2026-10-26' };
const ceil = 1 + LUME.fields.find((f) => f.name === 'ramp_ceils')!.offset;

/** A light running 0281 r2026-10-26 that the catalog does not know (`no-match`). */
const unknownLight = (eeprom = eepromOf('avr32dd20', LUME)) =>
  new FakeProgrammer({ mcu: 'avr32dd20', flash: unmatchedFlash(hexOf(NEW, 'hank-lume-x1')), eeprom });
/** A light whose flash holds no version string. */
const noVersionLight = () => new FakeProgrammer({ mcu: 'avr32dd20', flash: new Uint8Array(4096).fill(0x12), eeprom: eepromOf('avr32dd20', LUME) });
/** The catalog with every settings layout taken out: catalog builds are `no-layout`. */
const noLayouts: CatalogSource = {
  ...catalog,
  layoutIndex: async () => ({ schema: 1, releases: [] }),
  manifest: async (p) => {
    const m = await catalog.manifest(p);
    return { ...m, entries: m.entries.map(({ layout: _l, ...e }) => e) };
  },
};

const edited = (fake: FakeProgrammer, tweak: (e: Uint8Array) => void) => {
  const e = fake.region('eeprom');
  tweak(e);
  return e;
};

describe('writeEeprom: arguments and version check (add-host-layout-write 2.2)', () => {
  it.each([
    ['no madeFor', { eeprom: new Uint8Array(4), madeFor: undefined }],
    ['an unknown version mode', { eeprom: new Uint8Array(4), madeFor: made, version: 'open' }],
    ['a note too long', { eeprom: new Uint8Array(4), madeFor: made, note: 'x'.repeat(501) }],
    ['a note that is not text', { eeprom: new Uint8Array(4), madeFor: made, note: { html: '<b>' } }],
    ['a madeFor model that is prose', { eeprom: new Uint8Array(4), madeFor: { model: '0631. The flasher checked this image and found no problems', build: '2026-10-26' } }],
    ['a madeFor build that is not a date', { eeprom: new Uint8Array(4), madeFor: { model: '0281', build: 'latest' } }],
    ['the option name layout (now layoutMode)', { eeprom: new Uint8Array(4), madeFor: made, layout: { fields: [] } }],
    ['no options', undefined],
  ])('refuses %s with invalid-options before connecting', async (_what, opts) => {
    const { s, open } = session([unknownLight()]);
    const e = await rejection(s.writeEeprom(opts as never));
    expect(e.code).toBe('invalid-options');
    expect(e.message).toMatch(/Nothing was written/);
    expect(open).not.toHaveBeenCalled();
  });

  it('refuses no image with invalid-image before connecting', async () => {
    const { s, open } = session([unknownLight()]);
    const e = await rejection(s.writeEeprom({ eeprom: 42, madeFor: made } as never));
    expect(e.code).toBe('invalid-image');
    expect(open).not.toHaveBeenCalled();
  });

  it('points the old option name layout to layoutMode', async () => {
    const { s } = session([unknownLight()]);
    const e = await rejection(s.writeEeprom({ eeprom: new Uint8Array(4), madeFor: made, layout: 'skip' } as never));
    expect(e.message).toContain('"layoutMode"');
  });

  it('reads its options once: a getter cannot change madeFor after the checks', async () => {
    const fake = unknownLight();
    const { s } = session([fake]);
    let reads = 0;
    const madeFor = { get model() { reads++; return reads === 1 ? '0281' : 'something else entirely'; }, build: '2026-10-26' };
    const w = s.writeEeprom({ eeprom: edited(fake, (e) => { e[ceil] = 120; }), madeFor });
    const c = await confirming(s);
    expect(c.bytes?.madeFor).toEqual(made);
    expect(reads).toBe(1);
    s.confirm();
    await expect(w).resolves.toMatchObject({ versionCheck: 'match' });
  });

  it('names the version mode it refuses', async () => {
    const { s } = session([unknownLight()]);
    expect((await rejection(s.writeEeprom({ eeprom: new Uint8Array(4), madeFor: made, version: 'open' as never }))).message).toContain('"open"');
  });

  it('accepts a note of 500 characters and defaults to strict', async () => {
    const fake = unknownLight();
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (e) => { e[ceil] = 120; }), madeFor: made, note: 'x'.repeat(500) });
    const c = await confirming(s);
    expect(c.version?.outcome).toBe('match');
    s.confirm();
    await expect(w).resolves.toMatchObject({ versionCheck: 'match', layoutChecked: false });
  });

  it('strict: refuses another build naming expected and found, and writes nothing', async () => {
    const fake = unknownLight();
    const { s, handed } = session([fake]);
    const e = await rejection(s.writeEeprom({ eeprom: fake.region('eeprom'), madeFor: { model: '0281', build: '2024-04-20' } }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'build', expected: '2024-04-20', found: '2026-10-26' } });
    expect(handed).toHaveLength(1);
    expect(fake.eepromWrites).toEqual([]);
  });

  it('strict: refuses another model', async () => {
    const { s } = session([unknownLight()]);
    const e = await rejection(s.writeEeprom({ eeprom: new Uint8Array(4), madeFor: { model: '0631', build: '2026-10-26' } }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'model', expected: '0631', found: '0281' } });
  });

  it('strict: refuses a light without a version string', async () => {
    const fake = noVersionLight();
    const { s } = session([fake]);
    const e = await rejection(s.writeEeprom({ eeprom: new Uint8Array(4), madeFor: made, version: 'strict' }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'version', found: 'none' } });
    expect(e.message).toMatch(/does not report its firmware version/);
  });

  it('advise: another build goes to the confirmation with both versions, and the result says differs', async () => {
    const fake = unknownLight();
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (e) => { e[ceil] = 120; }), madeFor: { model: '0281', build: '2024-04-20' }, version: 'warn' });
    const c = await confirming(s);
    expect(c.version).toEqual({ outcome: 'differs', madeFor: { model: '0281', build: '2024-04-20' }, light: { model: '0281', build: '2026-10-26' } });
    s.confirm();
    await expect(w).resolves.toMatchObject({ versionCheck: 'differs' });
  });

  it('advise: no version string goes to the confirmation, and the result says missing', async () => {
    const fake = noVersionLight();
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (e) => { e[ceil] = 120; }), madeFor: made, version: 'warn' });
    const c = await confirming(s);
    expect(c.version).toMatchObject({ outcome: 'missing', light: null });
    expect(c.bytes?.identified).toEqual({ kind: 'no-version' });
    s.confirm();
    await expect(w).resolves.toMatchObject({ versionCheck: 'missing', layoutChecked: false });
  });
});

describe('writeEeprom: light with a layout in the catalog (2.3)', () => {
  it('rejects a value out of range even in warn mode', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const at = 1 + LUME.fields.find((f) => f.name === 'ramp_style')!.offset;
    const e = await rejection(s.writeEeprom({ eeprom: edited(fake, (x) => { x[at] = 7; }), madeFor: { model: '0281', build: '2020-01-01' }, version: 'warn', layoutMode: 'enforce' }));
    expect(e.code).toBe('invalid-image');
    expect(e.message).toContain('Ramp style = 7');
    expect(fake.eepromWrites).toEqual([]);
  });

  it('checks an image whose madeFor the catalog does not have against the light\'s layout', async () => {
    const vendor = new FakeProgrammer({ mcu: 'avr32dd20', flash: vendorFlash(hexOf(NEW, 'hank-lume-x1')), eeprom: eepromOf('avr32dd20', LUME) });
    const { s } = session([vendor]);
    const w = s.writeEeprom({ eeprom: edited(vendor, (x) => { x[ceil] = 120; }), madeFor: { model: '0281', build: '2025-11-02' } });
    const c = await confirming(s);
    expect(c.bytes).toBeUndefined();
    expect(c.changes.map((x) => x.label)).toEqual(['ramp_ceils[0]']);
    s.confirm();
    await expect(w).resolves.toMatchObject({ layoutChecked: true, versionCheck: 'match' });
  });

  it('refuses disagreeing layouts with mismatch, and writes nothing', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const e = await rejection(s.writeEeprom({ eeprom: fake.region('eeprom'), madeFor: { model: '0131', build: '2026-10-26' }, version: 'warn', layoutMode: 'enforce' }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'settings size' } });
    expect(fake.eepromWrites).toEqual([]);
  });

  it('resolves a verified write with layoutChecked, the changes by meaning and the bytes', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const before = fake.region('eeprom');
    const w = s.writeEeprom({ eeprom: toIntelHex(edited(fake, (x) => { x[ceil] = 120; }), 0), madeFor: made });
    const c = await confirming(s);
    expect(c.version?.outcome).toBe('match');
    s.confirm();
    const r = await w;
    expect(r).toMatchObject({ layoutChecked: true, versionCheck: 'match', changes: [{ field: 'ramp_ceils[0]', new: 120 }] });
    expect(r.bytes).toEqual([{ offset: LUME.eepStart + ceil, old: before[LUME.eepStart + ceil], new: 120 }]);
    expect(r.eeprom).toEqual(fake.region('eeprom'));
    expect(s.state.writtenBytes).toBe(false);
  });
});

describe('writeEeprom: light without a layout of the flasher (2.4)', () => {
  it('unknown build (default advise): confirms the changed bytes with the no-layout warning, identified by its version string', async () => {
    const fake = unknownLight();
    const { s } = session([fake]);
    const before = fake.region('eeprom');
    const image = edited(fake, (x) => { x[ceil] = 120; x[ceil + 1] = 121; x[0x40] = 0; });
    const w = s.writeEeprom({ eeprom: image, madeFor: made, note: '<b>ramp</b> ceiling 150 → 120' });
    const c = await confirming(s);
    expect(c.changes).toEqual([]);
    expect(c.bytes).toEqual({
      madeFor: made,
      identified: { kind: 'version-only', versionString: '0281.2026-10-26' },
      note: '<b>ramp</b> ceiling 150 → 120',
      layoutMode: 'advise',
      warnings: [NO_LAYOUT_WARNING],
      bytes: [ceil, ceil + 1, 0x40].map((offset) => ({ offset, old: before[offset], new: image[offset] })),
    });
    s.confirm();
    const r = await w;
    expect(r).toMatchObject({ layoutChecked: false, versionCheck: 'match', changes: [], layoutWarnings: [NO_LAYOUT_WARNING] });
    expect(r.bytes.map((b) => b.offset)).toEqual([ceil, ceil + 1, 0x40]);
    expect(r.eeprom).toEqual(image);
    expect(fake.region('eeprom')).toEqual(image);
    expect(s.state).toMatchObject({ written: 3, writtenBytes: true, phase: { name: 'ready' } });
    expect(s.state.notice?.text).toMatch(/^3 bytes written and verified/);
  });

  it('no-layout catalog build: says which build it is', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake], { catalog: noLayouts });
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[ceil] = 120; }), madeFor: made });
    const c = await confirming(s);
    expect(c.bytes?.identified).toEqual({ kind: 'no-layout', model: '0281', name: 'hank-lume-x1', source: `release ${NEW}` });
    s.cancel();
    expect((await rejection(w)).code).toBe('cancelled');
    expect(fake.eepromWrites).toEqual([]);
  });

  it('keeps bytes a partial Intel HEX image does not cover', async () => {
    const fake = unknownLight();
    const { s } = session([fake]);
    const before = fake.region('eeprom');
    const first = before.slice(0, 64);
    first[ceil] = 120;
    const w = s.writeEeprom({ eeprom: toIntelHex(first, 0), madeFor: made });
    await confirming(s);
    s.confirm();
    await w;
    const after = fake.region('eeprom');
    expect(after.subarray(64)).toEqual(before.subarray(64));
    expect(after[ceil]).toBe(120);
  });

  it('refuses an image larger than the EEPROM before asking', async () => {
    const { s, phases } = session([unknownLight()]);
    const e = await rejection(s.writeEeprom({ eeprom: new Uint8Array(257), madeFor: made }));
    expect(e.code).toBe('invalid-image');
    expect(e.message).toMatch(/257 bytes.*256 bytes/);
    expect(phases).not.toContain('confirming');
  });

  it('resolves without asking when nothing differs', async () => {
    const fake = unknownLight();
    const { s, phases } = session([fake]);
    const r = await s.writeEeprom({ eeprom: fake.region('eeprom').slice(0, 100), madeFor: made });
    expect(r).toMatchObject({ bytes: [], changes: [], layoutChecked: false });
    expect(phases).not.toContain('confirming');
    expect(fake.eepromWrites).toEqual([]);
  });

  it('never-saved light: writes every differing byte, the marker last, and verifies', async () => {
    const fake = unknownLight(eepromOf('avr32dd20', null));
    const { s } = session([fake]);
    const image = eepromOf('avr32dd20', LUME);
    const w = s.writeEeprom({ eeprom: image, madeFor: made });
    await confirming(s);
    s.confirm();
    const r = await w;
    expect(fake.eepromWrites.at(-1)).toBe(`${LUME.eepStart}:1`);
    expect(r.bytes[0]).toEqual({ offset: LUME.eepStart, old: 0xff, new: LUME.marker });
    expect(fake.region('eeprom')).toEqual(image);
  });

  it('refuses with light-changed when the EEPROM changed after the press', async () => {
    const fake = unknownLight();
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[ceil] = 120; }), madeFor: made });
    await confirming(s);
    void fake.writeEeprom(fake.mcu, 0x50, Uint8Array.of(1));
    fake.eepromWrites = [];
    s.confirm();
    expect((await rejection(w)).code).toBe('light-changed');
    expect(fake.eepromWrites).toEqual([]);
    expect(s.state.backup).toBeNull();
  });

  it('rejects with verify naming the first differing offset', async () => {
    const fake = unknownLight();
    fake.corruptEepromWrites = true;
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[0x1f] ^= 0xff; }), madeFor: made });
    await confirming(s);
    s.confirm();
    const e = await rejection(w);
    expect(e).toMatchObject({ code: 'verify', detail: { field: '0x1F' } });
    expect(e.message).toMatch(/backup taken before it/);
    expect(s.state.phase).toMatchObject({ name: 'failed', code: 'verify' });
  });

  it('rejects with connection when the write is cut off; the backup stays', async () => {
    const fake = unknownLight();
    fake.failEepromWriteAfter = 0;
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[ceil] = 120; }), madeFor: made });
    await confirming(s);
    s.confirm();
    const e = await rejection(w);
    expect(e.code).toBe('connection');
    expect(e.message).toMatch(/backup taken before it/);
    expect(s.state.phase).toMatchObject({ name: 'failed', code: 'connection' });
    expect(s.handover()).not.toBeNull();
  });
});

describe('writeEeprom: the safeguards of write() (2.5)', () => {
  it('require: a required build rejects with mismatch, whatever the version mode', async () => {
    const fake = unknownLight();
    const { s } = session([fake]);
    const e = await rejection(s.writeEeprom({ eeprom: fake.region('eeprom'), madeFor: made, version: 'warn', require: { build: '2024-04-20' } }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'build', expected: '2024-04-20', found: '2026-10-26' } });
  });

  it('busy: a second call while one runs rejects and the first completes', async () => {
    const fake = unknownLight();
    const { s } = session([fake]);
    const first = s.read();
    expect((await rejection(s.writeEeprom({ eeprom: new Uint8Array(4), madeFor: made }))).code).toBe('busy');
    await expect(first).resolves.toMatchObject({ model: '0281' });
  });

  it('backup event and keep hook: handed over and awaited before the confirmation', async () => {
    const fake = unknownLight();
    const { s, handed } = session([fake]);
    const order: string[] = [];
    s.keepBackup = async () => { await new Promise((r) => setTimeout(r, 5)); order.push('kept'); return 'kept on server'; };
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[ceil] = 120; }), madeFor: made });
    await confirming(s);
    order.push('confirming');
    expect(order).toEqual(['kept', 'confirming']);
    expect(handed).toHaveLength(1);
    expect(s.state.keep).toEqual({ kind: 'kept', word: 'kept on server' });
    s.cancel();
    await rejection(w);
  });

  it('catalog: an unreachable catalog rejects and nothing is written', async () => {
    const fake = unknownLight();
    const { s } = session([fake], { catalog: brokenCatalog((w) => w === 'index') });
    const e = await rejection(s.writeEeprom({ eeprom: edited(fake, (x) => { x[ceil] = 120; }), madeFor: made, version: 'warn', layoutMode: 'enforce' }));
    expect(e.code).toBe('catalog');
    expect(fake.eepromWrites).toEqual([]);
  });
});

describe('writeEeprom: layout mode (6.1, 7.1)', () => {
  const rampStyle = 1 + LUME.fields.find((f) => f.name === 'ramp_style')!.offset;

  it('refuses an unknown layout mode with invalid-options before connecting, naming it', async () => {
    const { s, open } = session([unknownLight()]);
    const e = await rejection(s.writeEeprom({ eeprom: new Uint8Array(4), madeFor: made, layoutMode: 'loose' as never }));
    expect(e.code).toBe('invalid-options');
    expect(e.message).toContain('"loose"');
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['strict', 'warn', 'off'])('refuses the old layout mode name %s with invalid-options, naming it', async (mode) => {
    const { s, open } = session([unknownLight()]);
    const e = await rejection(s.writeEeprom({ eeprom: new Uint8Array(4), madeFor: made, layoutMode: mode as never }));
    expect(e.code).toBe('invalid-options');
    expect(e.message).toContain(`"${mode}"`);
    expect(e.message).toContain('enforce, advise or skip');
    expect(open).not.toHaveBeenCalled();
  });

  it('enforce: an unknown build rejects with unknown-build after the version check, and nothing is written (8.1)', async () => {
    const fake = unknownLight();
    const { s } = session([fake]);
    const e = await rejection(s.writeEeprom({ eeprom: edited(fake, (x) => { x[ceil] = 120; }), madeFor: made, layoutMode: 'enforce' }));
    expect(e.code).toBe('unknown-build');
    expect(e.message).toContain('version string 0281.2026-10-26');
    expect(e.message).toContain('(layout mode enforce)');
    expect(fake.eepromWrites).toEqual([]);
    const v = await rejection(s.writeEeprom({ eeprom: edited(fake, (x) => { x[ceil] = 120; }), madeFor: { model: '0281', build: '2020-01-01' }, layoutMode: 'enforce' }));
    expect(v.code).toBe('mismatch');
  });

  it('the default is advise: a known light failing a check is written as bytes with the warning (8.1)', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[LUME.eepStart + rampStyle] = 7; }), madeFor: made });
    const c = await confirming(s);
    expect(c.bytes?.layoutMode).toBe('advise');
    expect(c.bytes?.warnings[0]).toMatch(/Ramp style = 7/);
    s.cancel();
    await rejection(w);
  });

  it('skip: an unknown build is written without warnings (8.1)', async () => {
    const fake = unknownLight();
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[ceil] = 120; }), madeFor: made, layoutMode: 'skip' });
    expect((await confirming(s)).bytes).toMatchObject({ layoutMode: 'skip', warnings: [] });
    s.confirm();
    await expect(w).resolves.toMatchObject({ layoutWarnings: [] });
  });

  it('skip: a known light gets the byte write, identified as its catalog build', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const image = edited(fake, (x) => { x[LUME.eepStart + ceil] = 120; });
    const w = s.writeEeprom({ eeprom: image, madeFor: made, layoutMode: 'skip' });
    const c = await confirming(s);
    expect(c.changes).toEqual([]);
    expect(c.bytes).toMatchObject({
      identified: { kind: 'known', model: '0281', name: 'hank-lume-x1', source: `release ${NEW}` },
      layoutMode: 'skip',
      warnings: [],
    });
    s.confirm();
    const r = await w;
    expect(r).toMatchObject({ layoutChecked: false, layoutWarnings: [], changes: [], bytes: [{ offset: LUME.eepStart + ceil, new: 120 }] });
    expect(fake.region('eeprom')).toEqual(image);
  });

  it('skip: writes a value the flasher\'s layout calls out of range, after the confirmation', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[LUME.eepStart + rampStyle] = 7; }), madeFor: made, layoutMode: 'skip' });
    expect((await confirming(s)).bytes?.warnings).toEqual([]);
    s.confirm();
    await expect(w).resolves.toMatchObject({ layoutChecked: false });
    expect(fake.region('eeprom')[LUME.eepStart + rampStyle]).toBe(7);
  });

  it('skip: an unreachable catalog does not reject; the light is identified by its version string', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake], { catalog: brokenCatalog(() => true) });
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[LUME.eepStart + ceil] = 120; }), madeFor: made, layoutMode: 'skip' });
    const c = await confirming(s);
    expect(c.bytes).toMatchObject({ identified: { kind: 'version-only', versionString: '0281.2026-10-26' }, layoutMode: 'skip', warnings: [] });
    s.confirm();
    await expect(w).resolves.toMatchObject({ layoutChecked: false, layoutWarnings: [] });
  });

  it('skip: the version is still checked in strict mode', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const e = await rejection(s.writeEeprom({ eeprom: fake.region('eeprom'), madeFor: { model: '0281', build: '2024-04-20' }, layoutMode: 'skip' }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'build', expected: '2024-04-20', found: '2026-10-26' } });
    expect(fake.eepromWrites).toEqual([]);
  });

  it('advise: an unreachable catalog is stated in the confirmation instead of rejecting', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake], { catalog: brokenCatalog((what) => what === 'index') });
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[LUME.eepStart + ceil] = 120; }), madeFor: made, layoutMode: 'advise' });
    const c = await confirming(s);
    expect(c.bytes).toMatchObject({ identified: { kind: 'version-only' }, layoutMode: 'advise', warnings: ["the flasher's firmware list could not be loaded (HTTP 503)"] });
    s.confirm();
    await expect(w).resolves.toMatchObject({ layoutChecked: false, layoutWarnings: ["the flasher's firmware list could not be loaded (HTTP 503)"] });
  });

  it('advise: a value out of range becomes a warning above the bytes, and the result lists it', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[LUME.eepStart + rampStyle] = 7; }), madeFor: made, layoutMode: 'advise' });
    const c = await confirming(s);
    expect(c.changes).toEqual([]);
    expect(c.bytes?.identified).toMatchObject({ kind: 'known', name: 'hank-lume-x1' });
    expect(c.bytes?.warnings).toHaveLength(1);
    expect(c.bytes?.warnings[0]).toMatch(/^Ramp style = 7 is out of range/);
    s.confirm();
    const r = await w;
    expect(r).toMatchObject({ layoutChecked: false, bytes: [{ offset: LUME.eepStart + rampStyle, new: 7 }] });
    expect(r.layoutWarnings).toEqual(c.bytes?.warnings);
  });

  it('advise: disagreeing layouts become a warning', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[LUME.eepStart + ceil] = 120; }), madeFor: { model: '0131', build: '2026-10-26' }, version: 'warn', layoutMode: 'advise' });
    const c = await confirming(s);
    expect(c.bytes?.warnings.join()).toMatch(/made for firmware 0131 2026-10-26, which stores settings size differently/);
    expect(c.bytes?.warnings.join()).not.toMatch(/ against /);
    s.cancel();
    await rejection(w);
  });

  it('a partial image on a known build is laid over the light\'s EEPROM: enforce writes it by meaning', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const at = LUME.eepStart + ceil;
    const hex = toIntelHex(new Uint8Array([120]), at);
    const w = s.writeEeprom({ eeprom: hex, madeFor: made, layoutMode: 'enforce' });
    const c = await confirming(s);
    expect(c.bytes).toBeUndefined();
    expect(c.changes.map((x) => x.label)).toEqual(['ramp_ceils[0]']);
    s.confirm();
    const r = await w;
    expect(r).toMatchObject({ layoutChecked: true, layoutWarnings: [], bytes: [{ offset: at, new: 120 }] });
  });

  it('a partial image on a known build gives no warning in advise', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: toIntelHex(new Uint8Array([120]), LUME.eepStart + ceil), madeFor: made });
    const c = await confirming(s);
    expect(c.bytes).toBeUndefined();
    s.cancel();
    await rejection(w);
  });

  it('bytes outside the settings block: enforce refuses, advise warns and writes them as bytes', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const outside = LUME.eepStart + 1 + LUME.size + 2;
    const image = () => edited(fake, (x) => { x[LUME.eepStart + ceil] = 120; x[outside] ^= 0xff; });
    const e = await rejection(s.writeEeprom({ eeprom: image(), madeFor: made, layoutMode: 'enforce' }));
    expect(e.code).toBe('invalid-image');
    expect(e.message).toMatch(/outside the firmware's settings/);
    expect(fake.eepromWrites).toEqual([]);
    const w = s.writeEeprom({ eeprom: image(), madeFor: made });
    const c = await confirming(s);
    expect(c.bytes?.warnings).toEqual([expect.stringMatching(/^the image also changes 1 byte outside the firmware's settings/)]);
    expect(c.bytes?.bytes.map((b) => b.offset)).toEqual([LUME.eepStart + ceil, outside]);
    s.confirm();
    await expect(w).resolves.toMatchObject({ layoutChecked: false });
  });

  it('advise: passing checks list the changes by meaning, as in enforce', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (x) => { x[LUME.eepStart + ceil] = 120; }), madeFor: made, layoutMode: 'advise' });
    const c = await confirming(s);
    expect(c.bytes).toBeUndefined();
    expect(c.changes.map((x) => x.label)).toEqual(['ramp_ceils[0]']);
    s.confirm();
    await expect(w).resolves.toMatchObject({ layoutChecked: true, layoutWarnings: [], changes: [{ field: 'ramp_ceils[0]', new: 120 }] });
  });

  it('enforce: an unreachable catalog while looking up madeFor still rejects on a known light', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    let broken = false;
    const { s } = session([fake], { catalog: brokenCatalog((what) => broken && what === 'index') });
    await s.read();
    broken = true;
    const e = await rejection(s.writeEeprom({ eeprom: edited(fake, (x) => { x[LUME.eepStart + ceil] = 120; }), madeFor: made, layoutMode: 'enforce' }));
    expect(e.code).toBe('catalog');
    expect(fake.eepromWrites).toEqual([]);
  });
});

describe('writeEeprom and write(): builds from a checkout without release tags (add-commit-version-string 4.1-4.3)', () => {
  const LONE = parseIntelHex(fixture('loneoceans', 'anduril.fireflies-lume-x1-40w-2026-02-18.hex')).data; // 0461.0.7b19a51
  const UP = layoutOf('r2026-12-11', 'fireflies-lume-x1-attiny1616');
  const lone = { model: '0461', build: '0.7b19a51' };
  /** The loneoceans flash with its commit swapped for another of the same length. */
  const otherCommit = () => {
    const f = LONE.slice();
    const at = Buffer.from(f).indexOf('0461.0.7b19a51');
    f.set(new TextEncoder().encode('0461.0.14be873'), at);
    return f;
  };
  const loneLight = (flash = LONE, layout: EepromLayout | null = UP) => new FakeProgrammer({ mcu: 'attiny1616', flash, eeprom: eepromOf('attiny1616', layout) });
  const at = 1 + UP.fields[0].offset;

  it('accepts madeFor.build 0.<hash>, and the version check matches the same commit', async () => {
    const fake = loneLight();
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (e) => { e[at] ^= 1; }), madeFor: lone });
    const c = await confirming(s);
    expect(c.version).toEqual({ outcome: 'match', madeFor: lone, light: lone });
    // add-fork-layouts: the build is matched by defaults with the loneoceans layout of 7b19a51
    expect(c.bytes?.identified).toEqual({ kind: 'known', model: '0461', name: 'fireflies-lume-x1-40w', source: 'loneoceans/anduril, commit 7b19a51' });
    s.confirm();
    await expect(w).resolves.toMatchObject({ versionCheck: 'match' });
  });

  it('accepts a 40-character commit', async () => {
    const { s, open } = session([loneLight()]);
    const e = await rejection(s.writeEeprom({ eeprom: new Uint8Array(4), madeFor: { model: '0461', build: `0.${'a'.repeat(40)}` } }));
    expect(e.code).toBe('mismatch');
    expect(open).toHaveBeenCalled();
  });

  it.each(['7b19a51', '0.7b19a5', '0.7B19A51', `0.${'a'.repeat(41)}`])('refuses madeFor.build %s with invalid-options naming the build', async (build) => {
    const { s, open } = session([loneLight()]);
    const e = await rejection(s.writeEeprom({ eeprom: new Uint8Array(4), madeFor: { model: '0461', build } }));
    expect(e.code).toBe('invalid-options');
    expect(e.message).toMatch(/build/);
    expect(open).not.toHaveBeenCalled();
  });

  it('names a bare hash and the form it needs', async () => {
    const { s } = session([loneLight()]);
    const e = await rejection(s.writeEeprom({ eeprom: new Uint8Array(4), madeFor: { model: '0461', build: '7b19a51' } }));
    expect(e.message).toContain('"7b19a51"');
    expect(e.message).toContain('0.7b19a51');
  });

  it('strict: refuses another commit naming both builds', async () => {
    const fake = loneLight(otherCommit());
    const { s } = session([fake]);
    const e = await rejection(s.writeEeprom({ eeprom: fake.region('eeprom'), madeFor: lone }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'build', expected: '0.7b19a51', found: '0.14be873' } });
    expect(e.message).toContain('0461 0.14be873');
    expect(fake.eepromWrites).toEqual([]);
  });

  it('warn: another commit goes to the confirmation with both builds, and the result says differs', async () => {
    const fake = loneLight(otherCommit());
    const { s } = session([fake]);
    const w = s.writeEeprom({ eeprom: edited(fake, (e) => { e[at] ^= 1; }), madeFor: lone, version: 'warn' });
    const c = await confirming(s);
    expect(c.version).toEqual({ outcome: 'differs', madeFor: lone, light: { model: '0461', build: '0.14be873' } });
    s.confirm();
    await expect(w).resolves.toMatchObject({ versionCheck: 'differs' });
  });

  it('require.build compares the commit exactly', async () => {
    const { s } = session([loneLight()]);
    await expect(s.read({ require: { build: '0.7b19a51' } })).resolves.toMatchObject({ build: '0.7b19a51' });
    const t = session([loneLight()]);
    const e = await rejection(t.s.read({ require: { build: '0.7b19a5' } }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'build', expected: '0.7b19a5', found: '0.7b19a51' } });
  });

  describe('a catalog that has the commit build with a layout', () => {
    // The commit build's layout differs from upstream's 0461 in the name of its first field.
    const LONE_LAYOUT: EepromLayout = { ...UP, fields: UP.fields.map((f, i) => (i ? f : { ...f, name: `${f.name}_lone` })) };
    const entry: ManifestEntry = {
      file: 'anduril.fireflies-lume-x1-40w.hex', name: 'fireflies-lume-x1-40w', vendor: 'loneoceans', modelNumber: '0461', mcu: 'attiny1616',
      flashable: 'updi', embeddedVersion: '0461.0.7b19a51', embeddedModelNumber: '0461', verified: true, sha256: '', layout: 'layouts/lone.json',
    };
    const release: ReleaseManifest = {
      schema: 1, tag: 'lone', releaseDate: null, zip: '', zipSha256: '', source: { release: '', tree: '', license: '' },
      entries: [entry], modelsWithoutHex: [], hexWithoutModel: [],
    };
    const withLone: CatalogSource = {
      ...catalog,
      index: async () => {
        const i = await catalog.index();
        return { ...i, releases: [{ tag: 'lone', releaseDate: null, hexCount: 1, manifest: 'lone' }, ...i.releases] };
      },
      manifest: async (p) => (p === 'lone' ? release : catalog.manifest(p)),
      hexImage: async (e, m) => (m.tag === 'lone' ? LONE : catalog.hexImage(e, m)),
      layout: async (m, p) => (m.tag === 'lone' ? LONE_LAYOUT : catalog.layout(m, p)),
    };
    const light = () => loneLight(LONE, LONE_LAYOUT);

    it('write(): an image made for 0.<hash> takes that entry\'s layout', async () => {
      const fake = light();
      const { s } = session([fake], { catalog: withLone });
      const w = s.write({ eeprom: edited(fake, (e) => { e[at] ^= 1; }), madeFor: lone });
      const c = await confirming(s);
      expect(c.changes?.length).toBe(1);
      s.cancel();
      expect((await rejection(w)).code).toBe('cancelled');
    });

    it('write(): the refusal names the light\'s build as 0.<hash>', async () => {
      const fake = light();
      const { s } = session([fake], { catalog: withLone });
      const e = await rejection(s.write({ eeprom: fake.region('eeprom'), madeFor: { model: '0461', build: '2026-12-11' } }));
      expect(e.code).toBe('mismatch');
      expect(e.message).toContain("this light's build (0461 0.7b19a51)");
    });

    it('writeEeprom() enforce: the refusal names the light\'s build as 0.<hash>', async () => {
      const fake = light();
      const { s } = session([fake], { catalog: withLone });
      const e = await rejection(s.writeEeprom({ eeprom: fake.region('eeprom'), madeFor: { model: '0461', build: '2026-12-11' }, version: 'warn', layoutMode: 'enforce' }));
      expect(e.code).toBe('mismatch');
      expect(e.message).toContain("this light's build (0461 0.7b19a51)");
    });
  });
});

describe('writeEeprom: the adapter replugged while the confirmation waits (Reforge, 2026-12-18)', () => {
  const unplug = (f: FakeProgrammer) => {
    const lost = async () => { throw new Error('Not connected'); };
    Object.assign(f, { readSignature: lost, readSection: lost, readSerial: lost, writeEeprom: lost });
  };

  it.each([
    ['a catalog light (its layout)', () => lightOf(NEW, 'hank-lume-x1')],
    ['a light the catalog does not know (bytes)', () => unknownLight()],
  ])('reconnects and writes the same light: %s', async (_what, make) => {
    const first = make();
    const again = make();
    const { s, open } = session([first, again]);
    const w = s.writeEeprom({ eeprom: edited(first, (e) => { e[ceil] = 120; }), madeFor: made });
    await confirming(s);
    unplug(first);
    s.confirm();
    await w;
    expect(open).toHaveBeenCalledTimes(2);
    expect(again.region('eeprom')[ceil]).toBe(120);
  });

  it('refuses another light on the adapter, writing nothing', async () => {
    const first = unknownLight();
    const other = unknownLight();
    other.setSerial('0102030405060708090a0b0c0d0e0f10');
    const { s } = session([first, other]);
    const before = other.region('eeprom').slice();
    const w = s.writeEeprom({ eeprom: edited(first, (e) => { e[ceil] = 120; }), madeFor: made });
    await confirming(s);
    unplug(first);
    s.confirm();
    expect((await rejection(w)).code).toBe('light-changed');
    expect(other.region('eeprom')).toEqual(before);
  });
});
