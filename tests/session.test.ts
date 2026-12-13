import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AndurilLightError, ERROR_CODES } from '../src/core/session';
import { FakeProgrammer } from '../src/workflow/fake-programmer';
import type { CatalogSource } from '../src/lib/build-match';
import { toIntelHex } from '../src/lib/ihex';
import { readBackupZip } from '../src/lib/backup';
import { backupReads, brokenCatalog, catalog, confirming, eepromOf, hexOf, layoutOf, lightOf, rejection, session } from './session-helpers';
import { unmatchedFlash, vendorFlash } from './helpers';

const NEW = 'r2026-10-26';
const OLD = 'r2026-09-12';
const LUME = layoutOf(NEW, 'hank-lume-x1');           // 0281, avr32dd20
const LUME_0461 = layoutOf(NEW, 'fireflies-lume-x1-attiny1616');
const off = (l = LUME, name = 'ramp_ceils') => 1 + l.fields.find((f) => f.name === name)!.offset;

/** The light's EEPROM with one change in the struct: an image a host would send. */
function imageOf(fake: FakeProgrammer, tweak: (e: Uint8Array) => void): Uint8Array {
  const e = fake.region('eeprom');
  tweak(e);
  return e;
}

describe('core session: states and busy (add-embeddable-widget 2.1)', () => {
  it('rejects a second call with busy while reading, and the first completes', async () => {
    const { s } = session([lightOf(NEW, 'hank-lume-x1')]);
    const first = s.read();
    const second = await rejection(s.write({ eeprom: new Uint8Array(), madeFor: { model: '0281', build: '2026-10-26' } }));
    expect(second).toBeInstanceOf(AndurilLightError);
    expect(second.code).toBe('busy');
    await expect(first).resolves.toMatchObject({ model: '0281' });
    expect(s.state.phase.name).toBe('ready');
  });

  it('goes idle -> connecting -> reading -> ready', async () => {
    const { s, phases } = session([lightOf(NEW, 'hank-lume-x1')]);
    await s.read();
    expect(phases).toEqual(['idle', 'connecting', 'reading', 'ready']);
  });

  it('has only the listed error codes', () => {
    expect([...ERROR_CODES].sort()).toEqual(['busy', 'cancelled', 'connection', 'invalid-image', 'locked', 'mismatch', 'no-adapter', 'no-light', 'unknown-build', 'unsupported-browser', 'verify', 'light-changed', 'catalog', 'invalid-options'].sort());
  });

  it('src/core imports nothing from src/ui or the browser stores', () => {
    const seen = new Set<string>();
    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/^import [^;]*?from '(\.[^']+)'/gm)) {
        const target = join(file, '..', m[1]);
        const resolved = [`${target}.ts`, join(target, 'index.ts')].find((p) => { try { readFileSync(p); return true; } catch { return false; } });
        if (resolved) visit(resolved);
      }
    };
    const core = join(__dirname, '..', 'src', 'core');
    for (const f of readdirSync(core)) visit(join(core, f));
    const files = [...seen].map((f) => f.slice(f.indexOf('/src/') + 1));
    expect(files.filter((f) => f.startsWith('src/ui/'))).toEqual([]);
    expect(files.filter((f) => /library|favourites|persistence|-idb/.test(f))).toEqual([]);
    for (const f of seen) expect(readFileSync(f, 'utf8')).not.toMatch(/indexedDB|localStorage|sessionStorage/);
  });
});

describe('core session: connect and read (2.2)', () => {
  it('reads a matched UPDI light', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s, handed } = session([fake]);
    const r = await s.read();
    expect(r).toMatchObject({ model: '0281', build: '2026-10-26', mcu: 'avr32dd20', name: 'hank-lume-x1', serial: '46414B45333244443230AA0100000000' });
    expect(r.layout).toEqual(LUME);
    expect(r.eeprom).toEqual(fake.region('eeprom'));
    expect(r.backup.sections.flash.data).toEqual(fake.flashImage());
    expect(r.backup.sections.userrow).toBeDefined();
    expect(handed).toHaveLength(1);
    expect(fake.connected).toBe(true); // the connection stays open (D5)
  });

  it('reads an unknown build with a null layout and the version string facts', async () => {
    const flash = unmatchedFlash(hexOf(NEW, 'hank-lume-x1'));
    const { s, handed } = session([new FakeProgrammer({ mcu: 'avr32dd20', flash, eeprom: eepromOf('avr32dd20', LUME) })]);
    const r = await s.read();
    expect(r).toMatchObject({ model: '0281', build: '2026-10-26', name: null, layout: null });
    expect(handed).toHaveLength(1);
  });

  it('reads an attiny1634 over ISP with a null serial', async () => {
    const { s } = session([lightOf(NEW, 'hank-emisar-d4v2')]);
    const r = await s.read();
    expect(r).toMatchObject({ model: '0113', mcu: 'attiny1634', serial: null, name: 'hank-emisar-d4v2' });
    expect(r.backup.sections.lock).toBeDefined();
    expect(s.state.device?.protocol).toBe('isp');
  });

  it('refuses a locked light and erases nothing', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1', { locked: true });
    const { s, handed } = session([fake]);
    const e = await rejection(s.read());
    expect(e.code).toBe('locked');
    expect(fake.log).not.toContain('chipErase');
    expect(handed).toEqual([]);
    expect(s.state.notice).toEqual({ level: 'fault', text: e.message, code: e.code });
  });

  it('reports no-light when nothing answers, and no-adapter when no adapter is chosen', async () => {
    const { s } = session([new FakeProgrammer({ absent: true })]);
    expect((await rejection(s.read())).code).toBe('no-light');
    expect((await rejection(s.read())).code).toBe('no-adapter');
  });

  it('hands over no partial backup when the connection drops mid-read', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    fake.failReadAfter = 40;
    const { s, handed } = session([fake]);
    const e = await rejection(s.read());
    expect(e.code).toBe('connection');
    expect(handed).toEqual([]);
    expect(s.state.backup).toBeNull();
    expect(s.state.phase).toMatchObject({ name: 'failed', code: 'connection' });
  });
});

describe('core session: required values (2.3)', () => {
  it('refuses a wrong model on read without handing over the EEPROM', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s, handed } = session([fake]);
    const e = await rejection(s.read({ require: { model: '0461' } }));
    expect(e.code).toBe('mismatch');
    expect(e.detail).toEqual({ field: 'model', expected: '0461', found: '0281' });
    expect(JSON.stringify(e)).not.toMatch(/eeprom/i);
    expect(handed).toEqual([]);
    expect(s.state.backup).toBeNull();
    // the EEPROM was never read
    expect(fake.log.some((l) => l.startsWith(`read ${(0x1400).toString(16)}`))).toBe(false);
  });

  it('refuses a required build on a light with an equal layout, and writes nothing', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    await s.read();
    const e = await rejection(s.write({
      eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor: { model: '0461', build: '2026-10-26' }, require: { build: '2026-09-12' },
    }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'build', expected: '2026-09-12', found: '2026-10-26' } });
    expect(fake.eepromWrites).toEqual([]);
  });

  it('accepts matching required values, the serial in any case and grouping', async () => {
    const { s } = session([lightOf(NEW, 'hank-lume-x1')]);
    await expect(s.read({ require: { model: '0281', mcu: 'avr32dd20', build: '2026-10-26', serial: '4641 4b45 3332 4444 3230 AA01 0000 0000' } }))
      .resolves.toMatchObject({ model: '0281' });
  });

  it('refuses a wrong MCU before reading anything', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    expect(await rejection(s.read({ require: { mcu: 'attiny1616' } }))).toMatchObject({ code: 'mismatch', detail: { field: 'mcu' } });
    expect(fake.log.filter((l) => l.startsWith('read'))).toEqual(['read 1110 16']); // the serial number only
  });
});

describe('core session: backup reuse and handover (2.4)', () => {
  it('reuses the backup of read() for a write on the same connection', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s, handed, open } = session([fake]);
    await s.read();
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor: { model: '0281', build: '2026-10-26' } });
    await confirming(s);
    s.confirm();
    await w;
    expect(backupReads(fake)).toBe(1);
    expect(handed).toHaveLength(1);
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('reads and hands over a backup before checking the image when write() comes first', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s, handed } = session([fake]);
    const e = await rejection(s.write({ eeprom: new Uint8Array(4), madeFor: { model: '0281', build: '2026-10-26' } }));
    expect(e.code).toBe('invalid-image');
    expect(handed).toHaveLength(1);
    expect(backupReads(fake)).toBe(1);
  });

  it('reads a new backup when another light answers after a reconnect', async () => {
    const first = lightOf(NEW, 'hank-lume-x1');
    const second = lightOf(NEW, 'hank-lume-x1', { serial: '0102030405060708090A0B0C0D0E0F10' });
    const { s, handed } = session([first, second]);
    await s.read();
    await first.disconnect(); // the cable was pulled
    const w = s.write({ eeprom: imageOf(second, (x) => { x[off()] = 120; }), madeFor: { model: '0281', build: '2026-10-26' } });
    await confirming(s);
    expect(handed).toHaveLength(2);
    expect(handed[1].backup.serial).toBe('0102030405060708090A0B0C0D0E0F10');
    expect(backupReads(second)).toBe(1);
    s.confirm();
    await w;
    expect(second.eepromWrites).toHaveLength(1);
    expect(first.eepromWrites).toEqual([]);
  });

  it('hands over a backup whose ZIP equals the page ZIP', async () => {
    const { s, handed } = session([lightOf(NEW, 'hank-lume-x1')]);
    await s.read();
    const h = handed[0];
    expect(h.zipName).toBe('0281_avr32dd20_20261211-120000.zip');
    const back = await readBackupZip(h.zip());
    expect(back.backup.sections.eeprom.sha256).toBe(h.backup.sections.eeprom.sha256);
  });

  it('shows the keep hook word before the confirmation', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const order: string[] = [];
    s.keepBackup = async () => { await new Promise((r) => setTimeout(r, 5)); order.push('kept'); return 'kept on server'; };
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor: { model: '0281', build: '2026-10-26' } });
    await confirming(s);
    order.push('confirming');
    expect(order).toEqual(['kept', 'confirming']);
    expect(s.state.keep).toEqual({ kind: 'kept', word: 'kept on server' });
    s.confirm();
    await w;
  });

  it('shows a failing keep hook as a fault and still lets the user confirm', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    s.keepBackup = async () => { throw new Error('server down'); };
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor: { model: '0281', build: '2026-10-26' } });
    await confirming(s);
    expect(s.state.keep).toEqual({ kind: 'fault', message: 'server down' });
    s.confirm();
    await expect(w).resolves.toMatchObject({ changes: [expect.objectContaining({ field: 'ramp_ceils[0]' })] });
  });
});

describe('core session: write (2.5)', () => {
  const madeFor = { model: '0281', build: '2026-10-26' };

  it('refuses an image without its build before connecting', async () => {
    const { s, open } = session([lightOf(NEW, 'hank-lume-x1')]);
    const e = await rejection(s.write({ eeprom: new Uint8Array(), madeFor: undefined as never }));
    expect(e.code).toBe('invalid-image');
    expect(open).not.toHaveBeenCalled();
  });

  it('refuses a build the catalog does not have', async () => {
    const { s } = session([lightOf(NEW, 'hank-lume-x1')]);
    const e = await rejection(s.write({ eeprom: new Uint8Array(), madeFor: { model: '0281', build: '2030-01-01' } }));
    expect(e.code).toBe('unknown-build');
    expect(e.message).toContain('0281 2030-01-01');
    expect(s.state.phase.name).toBe('ready');
  });

  it('proceeds to the confirmation for the same layout in another release (ISP light)', async () => {
    const fake = lightOf(NEW, 'hank-emisar-d4v2');
    const d4 = layoutOf(NEW, 'hank-emisar-d4v2');
    const { s } = session([fake]);
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off(d4)] = 120; }), madeFor: { model: '0113', build: '2026-09-12' } });
    const c = await confirming(s);
    expect(c.changes.map((x) => x.label)).toEqual(['ramp_ceils[0]']);
    s.confirm();
    await expect(w).resolves.toMatchObject({ changes: [{ field: 'ramp_ceils[0]', new: 120 }] });
  });

  it('accepts another model with an equal layout and facts (0461 image on a 0281 light)', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off(LUME_0461)] = 120; }), madeFor: { model: '0461', build: '2026-10-26' } });
    await confirming(s);
    s.cancel();
    expect((await rejection(w)).code).toBe('cancelled');
  });

  it('refuses a different layout naming the first difference, and writes nothing', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const e = await rejection(s.write({ eeprom: fake.region('eeprom'), madeFor: { model: '0131', build: '2026-10-26' } }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'settings size', expected: '27', found: '65' } });
    expect(fake.eepromWrites).toEqual([]);
  });

  it('refuses equal layouts with other channel modes', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const other: CatalogSource = {
      ...catalog,
      layout: async (m, p) => {
        const l = await catalog.layout(m, p);
        return p.includes('fireflies-lume-x1-attiny1616') ? { ...l, facts: { ...l.facts!, channelModes: l.facts!.channelModes!.slice(0, 2) } } : l;
      },
    };
    const { s } = session([fake], { catalog: other });
    const e = await rejection(s.write({ eeprom: fake.region('eeprom'), madeFor: { model: '0461', build: '2026-10-26' } }));
    expect(e).toMatchObject({ code: 'mismatch', detail: { field: 'channel modes' } });
    expect(e.message).toContain('channel modes');
  });

  it('refuses an unknown build on the light after handing over its backup', async () => {
    const flash = unmatchedFlash(hexOf(NEW, 'hank-lume-x1'));
    const { s, handed } = session([new FakeProgrammer({ mcu: 'avr32dd20', flash, eeprom: eepromOf('avr32dd20', LUME) })]);
    const e = await rejection(s.write({ eeprom: new Uint8Array(256), madeFor }));
    expect(e.code).toBe('unknown-build');
    expect(handed).toHaveLength(1);
  });

  it('accepts an Intel HEX image from an EEPROM editor', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.write({ eeprom: toIntelHex(imageOf(fake, (x) => { x[off()] = 120; }), 0), madeFor });
    await confirming(s);
    s.confirm();
    await expect(w).resolves.toMatchObject({ changes: [{ field: 'ramp_ceils[0]' }] });
  });

  it('refuses a missing marker and a value out of range, before asking', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s, phases } = session([fake]);
    const e1 = await rejection(s.write({ eeprom: imageOf(fake, (x) => { x[0] = 0xff; }), madeFor }));
    expect(e1.code).toBe('invalid-image');
    expect(e1.message).toMatch(/no settings marker/);
    const e2 = await rejection(s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 0; }), madeFor }));
    expect(e2.code).toBe('invalid-image');
    expect(e2.detail?.problems).toEqual([expect.stringMatching(/^Ceiling, smooth ramp = 0 /)]);
    expect(phases).not.toContain('confirming');
  });

  it('does not write bytes after the settings block', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; x.fill(0x11, LUME.size + 1); }), madeFor });
    await confirming(s);
    s.confirm();
    await w;
    expect(fake.eepromWrites).toEqual([`${off() - 0}:1`]);
    expect(fake.region('eeprom')[LUME.size + 1]).toBe(0xff);
  });

  it('lists the change by meaning, writes after confirm, verifies and resolves with the read-back', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    const c = await confirming(s);
    expect(c.changes[0].text).toMatchObject({ from: expect.stringContaining('130'), to: expect.stringContaining('120') });
    expect(fake.eepromWrites).toEqual([]);
    s.confirm();
    const r = await w;
    expect(r.changes).toHaveLength(1);
    expect(r.eeprom[off()]).toBe(120);
    expect(r.eeprom).toEqual(fake.region('eeprom'));
    expect(s.state.notice?.text).toMatch(/^Settings written and verified \(1 change\)/);
    expect(s.state.written).toBe(1);
    // the session backup is still the one from before the write
    expect(s.state.backup!.sections.eeprom.data[off()]).toBe(130);
  });

  it('cancel rejects with cancelled and writes nothing', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    await confirming(s);
    s.cancel();
    expect((await rejection(w)).code).toBe('cancelled');
    expect(fake.eepromWrites).toEqual([]);
    expect(s.state.phase.name).toBe('ready');
  });

  it('resolves without asking when nothing changes', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s, phases } = session([fake]);
    await expect(s.write({ eeprom: fake.region('eeprom'), madeFor })).resolves.toMatchObject({ changes: [] });
    expect(phases).not.toContain('confirming');
    expect(fake.eepromWrites).toEqual([]);
  });

  it('writes the whole block, then the marker, on a light that never saved settings', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1', { saved: false });
    const { s } = session([fake]);
    const image = eepromOf('avr32dd20', LUME, (st) => { st[off() - 1] = 120; });
    const w = s.write({ eeprom: image, madeFor });
    await confirming(s);
    s.confirm();
    await w;
    expect(fake.eepromWrites.at(-1)).toBe('0:1');
    expect(fake.eepromWrites.reduce((n, x) => n + Number(x.split(':')[1]), 0)).toBe(LUME.size + 1);
    expect(fake.region('eeprom').subarray(0, LUME.size + 1)).toEqual(image.subarray(0, LUME.size + 1));
  });

  it('rejects with verify naming the field when the read-back differs', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    fake.corruptEepromWrites = true;
    const { s } = session([fake]);
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    await confirming(s);
    s.confirm();
    const e = await rejection(w);
    expect(e).toMatchObject({ code: 'verify', detail: { field: 'ramp_ceils[0]' } });
    expect(e.message).toMatch(/backup taken before it/);
    expect(s.state.phase).toMatchObject({ name: 'failed', code: 'verify' });
  });

  it('rejects with connection when the write is cut off; the backup stays for saving', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    fake.failEepromWriteAfter = 0;
    const { s } = session([fake]);
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    await confirming(s);
    s.confirm();
    const e = await rejection(w);
    expect(e.code).toBe('connection');
    expect(e.message).toMatch(/Reconnect the light; the settings from before the write are in the backup/);
    expect(s.state.backup).not.toBeNull();
    expect(s.handover()).not.toBeNull();
  });

  it('start over during the confirmation cancels it and drops the session', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    await confirming(s);
    await s.startOver();
    expect((await rejection(w)).code).toBe('cancelled');
    expect(s.state).toMatchObject({ phase: { name: 'idle' }, backup: null, device: null });
    expect(fake.connected).toBe(false);
  });

  it('keeps every message equal to the notice shown', async () => {
    const { s } = session([lightOf(NEW, 'hank-lume-x1')]);
    const e = await rejection(s.write({ eeprom: new Uint8Array(), madeFor: { model: '0281', build: '2030-01-01' } }));
    expect(s.state.notice).toEqual({ level: 'fault', text: e.message, code: e.code });
  });

  it('reports progress while reading', async () => {
    const { s } = session([lightOf(NEW, 'hank-lume-x1')]);
    const seen: { done: number; total: number }[] = [];
    s.subscribe((st) => { if (st.phase.name === 'reading') seen.push(st.phase.progress); });
    await s.read();
    expect(seen.length).toBeGreaterThan(10);
    expect(seen.at(-1)!.done).toBe(seen.at(-1)!.total);
  });
});

// the 0461 r2026-09-12 build differs from the published hex: its layout is a defaults match only
it('has only a defaults-match 0461 layout in r2026-09-12 (why the tests use 0113 across releases)', () => {
  expect(layoutOf(OLD, 'fireflies-lume-x1-attiny1616').evidence).toBe('defaults');
  expect(layoutOf(OLD, 'hank-emisar-d4v2').evidence).toBe('identical');
});

const madeFor = { model: '0281', build: '2026-10-26' };

/** Change the settings in a fake light's EEPROM as another chip would have them (not logged as a write). */
function otherSettings(fake: FakeProgrammer, at: number, value: number) {
  void fake.writeEeprom(fake.mcu, at, Uint8Array.of(value));
  fake.eepromWrites = [];
}

describe('review follow-up: the light is checked again before writing (6.2)', () => {
  const D4V2 = layoutOf(NEW, 'hank-emisar-d4v2'); // attiny1634, ISP: no serial number
  const isp = { model: '0113', build: '2026-10-26' };
  const ispCeil = off(D4V2);

  it('refuses another ISP chip on the same connection with light-changed, writes nothing and reads a new backup next', async () => {
    const fake = lightOf(NEW, 'hank-emisar-d4v2');
    const { s, handed, open } = session([fake]);
    await s.read();
    otherSettings(fake, D4V2.eepStart + ispCeil, 100); // the clip is now on another attiny1634
    const image = imageOf(fake, (x) => { x[D4V2.eepStart + ispCeil] = 90; });
    const w = s.write({ eeprom: image, madeFor: isp });
    await confirming(s);
    s.confirm();
    const e = await rejection(w);
    expect(e.code).toBe('light-changed');
    expect(fake.eepromWrites).toEqual([]);
    expect(s.state.backup).toBeNull();
    expect(s.state.notice).toEqual({ level: 'fault', text: e.message, code: 'light-changed' });
    // the next write reads and hands over a new backup on the same connection
    const w2 = s.write({ eeprom: image, madeFor: isp });
    await confirming(s);
    expect(handed).toHaveLength(2);
    expect(backupReads(fake)).toBe(2);
    expect(open).toHaveBeenCalledTimes(1);
    s.confirm();
    await w2;
    expect(fake.region('eeprom')[D4V2.eepStart + ispCeil]).toBe(90);
  });

  it('refuses a light whose settings changed during the confirmation', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    await confirming(s);
    otherSettings(fake, off(), 110);
    s.confirm();
    expect((await rejection(w)).code).toBe('light-changed');
    expect(fake.eepromWrites).toEqual([]);
  });

  it('writes when the light is unchanged', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    await s.read();
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    await confirming(s);
    s.confirm();
    await expect(w).resolves.toMatchObject({ changes: [expect.anything()] });
    expect(fake.eepromWrites).toHaveLength(1);
  });
});

describe('review follow-up: catalog not reachable (6.3)', () => {
  it('read() resolves with the backup, a null layout and the reason', async () => {
    const { s, handed } = session([lightOf(NEW, 'hank-lume-x1')], { catalog: brokenCatalog((w) => w === 'manifest') });
    const r = await s.read();
    expect(r).toMatchObject({ layout: null, name: null, model: '0281', catalogError: expect.stringContaining('503') });
    expect(r.eeprom.length).toBeGreaterThan(0);
    expect(handed).toHaveLength(1);
  });

  it('read() has a null catalogError when the catalog was read', async () => {
    const { s } = session([lightOf(NEW, 'hank-lume-x1')]);
    expect((await s.read()).catalogError).toBeNull();
  });

  it('write() rejects with catalog and writes nothing', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake], { catalog: brokenCatalog((w) => w === 'index') });
    const e = await rejection(s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor }));
    expect(e.code).toBe('catalog');
    expect(e.message).toMatch(/could not be loaded \(HTTP 503\)/);
    expect(fake.eepromWrites).toEqual([]);
  });

  it('write() rejects with catalog when only the image build\'s layout cannot be fetched', async () => {
    let layouts = 0;
    const fake = lightOf(NEW, 'hank-lume-x1');
    // the light's own match reads one layout; the image build's layout then fails
    const { s } = session([fake], { catalog: brokenCatalog((w) => w === 'layout' && ++layouts > 1) });
    await s.read();
    expect((await rejection(s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor }))).code).toBe('catalog');
  });

  it('matches again on write once the catalog is back', async () => {
    let down = true;
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake], { catalog: brokenCatalog(() => down) });
    expect((await s.read()).catalogError).not.toBeNull();
    down = false;
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    await confirming(s);
    s.confirm();
    await expect(w).resolves.toMatchObject({ changes: [expect.anything()] });
    expect(s.state.catalogError).toBeNull();
  });

  it('keeps unknown-build for a reachable catalog without the build', async () => {
    const { s } = session([lightOf(NEW, 'hank-lume-x1')]);
    expect((await rejection(s.write({ eeprom: new Uint8Array(), madeFor: { model: '0281', build: '2030-01-01' } }))).code).toBe('unknown-build');
  });
});

describe('review follow-up: session robustness (6.4)', () => {
  it('start over holds the session: a call made while it closes is busy and the reset does not hit it', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const second = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake, second]);
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    let late: Promise<unknown> | null = null;
    // the host's handler of the cancelled write starts a new read at once
    w.catch(() => { late = s.read(); late.catch(() => undefined); });
    await confirming(s);
    await s.startOver();
    expect((await rejection(late!)).code).toBe('busy');
    expect(s.state).toMatchObject({ phase: { name: 'idle' }, backup: null });
    expect(s.busy).toBe(false);
    await expect(s.read()).resolves.toMatchObject({ model: '0281' });
  });

  it('start over waits for a running read before closing', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const r = s.read();
    await new Promise((res) => setTimeout(res, 0));
    await s.startOver();
    await expect(r).resolves.toMatchObject({ model: '0281' });
    expect(s.state.backup).toBeNull();
    expect(fake.connected).toBe(false);
  });

  it('a throwing state listener does not abort a write', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    s.subscribe((st) => { if (st.phase.name === 'writing') throw new Error('host bug'); });
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    await confirming(s);
    s.confirm();
    await expect(w).resolves.toMatchObject({ changes: [expect.anything()] });
    expect(fake.region('eeprom')[off()]).toBe(120);
  });

  it('a rejected busy call leaves no notice on the operation that completes', async () => {
    const { s } = session([lightOf(NEW, 'hank-lume-x1')]);
    const r = s.read();
    expect((await rejection(s.read())).code).toBe('busy');
    await r;
    expect(s.state.notice).toBeNull();
  });

  it('rejects a madeFor that is not text with invalid-image, before connecting', async () => {
    const { s, open } = session([lightOf(NEW, 'hank-lume-x1')]);
    const e = await rejection(s.write({ eeprom: new Uint8Array(), madeFor: { model: 281 as unknown as string, build: '2026-10-26' } }));
    expect(e.code).toBe('invalid-image');
    expect(open).not.toHaveBeenCalled();
  });

  it('reports verifying progress up to the whole EEPROM', async () => {
    const fake = lightOf(NEW, 'hank-lume-x1');
    const { s } = session([fake]);
    const seen: { done: number; total: number }[] = [];
    s.subscribe((st) => { if (st.phase.name === 'verifying') seen.push(st.phase.progress); });
    const w = s.write({ eeprom: imageOf(fake, (x) => { x[off()] = 120; }), madeFor });
    await confirming(s);
    s.confirm();
    await w;
    expect(seen[0].done).toBe(0);
    expect(seen.at(-1)!.done).toBe(seen.at(-1)!.total);
  });
});

describe('core session: build matched by defaults (add-defaults-match 4.3)', () => {
  const vendor = () => vendorFlash(hexOf(NEW, 'hank-lume-x1'));

  it('reads a vendor-like light with evidence defaults and the layout', async () => {
    const { s } = session([new FakeProgrammer({ mcu: 'avr32dd20', flash: vendor(), eeprom: eepromOf('avr32dd20', LUME) })]);
    const r = await s.read();
    expect(r).toMatchObject({ model: '0281', build: '2025-11-02', name: 'hank-lume-x1', evidence: 'defaults' });
    expect(r.layout).not.toBeNull();
    expect(s.state.match).toMatchObject({ kind: 'matched', evidence: 'defaults', manifest: { tag: 'r2026-10-26' } });
  });

  it('an identical light reads with evidence identical', async () => {
    const { s } = session([lightOf(NEW, 'hank-lume-x1')]);
    expect((await s.read()).evidence).toBe('identical');
  });

  it('refuses to write when a saved value is out of range', async () => {
    const at = LUME.fields.find((f) => f.name === 'ramp_style')!.offset;
    const fake = new FakeProgrammer({ mcu: 'avr32dd20', flash: vendor(), eeprom: eepromOf('avr32dd20', LUME, (st) => { st[at] = 7; }) });
    const { s } = session([fake]);
    const e = await rejection(s.write({ eeprom: fake.region('eeprom'), madeFor: { model: '0281', build: '2025-11-02' } }));
    expect(e.code).toBe('unknown-build');
    expect(e.message).toContain('ramp_style');
    expect(fake.eepromWrites).toEqual([]);
  });

  it('writes an image made for the light\'s own vendor build', async () => {
    const at = LUME.fields.find((f) => f.name === 'ramp_style')!.offset;
    const fake = new FakeProgrammer({ mcu: 'avr32dd20', flash: vendor(), eeprom: eepromOf('avr32dd20', LUME) });
    const { s } = session([fake]);
    const img = eepromOf('avr32dd20', LUME, (st) => { st[at] = st[at] ? 0 : 1; });
    const p = s.write({ eeprom: img, madeFor: { model: '0281', build: '2025-11-02' } });
    await vi.waitFor(() => expect(s.state.phase.name).toBe('confirming'));
    s.confirm();
    expect((await p).changes.map((c) => c.field)).toEqual(['ramp_style']);
  });
});
