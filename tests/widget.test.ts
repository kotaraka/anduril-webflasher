// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../src/widget/index';
import { AndurilLightElement, defaultCatalogBase, testHooks } from '../src/widget/element';
import { offsetRanges } from '../src/widget/view';
import type { AndurilLightError } from '../src/core/session';
import type { FakeProgrammer } from '../src/workflow/fake-programmer';
import { eepromOf, hexOf, layoutOf, lightOf } from './session-helpers';
import { fixture, unmatchedFlash } from './helpers';
import { parseIntelHex } from '../src/lib/ihex';
import { FakeProgrammer as Fake } from '../src/workflow/fake-programmer';
import { Ch340Port } from '../src/workflow/ch340-port';

const PUBLIC = join(__dirname, '..', 'public');
const BASE = 'https://catalog.test/awf/';
const LUME = layoutOf('r2026-10-26', 'hank-lume-x1');
const CEIL = 1 + LUME.fields.find((f) => f.name === 'ramp_ceils')!.offset;
const madeFor = { model: '0281', build: '2026-10-26' };

let fetched: string[] = [];
let requestPort: ReturnType<typeof vi.fn>;
let granted: object[] = [];
let lights: FakeProgrammer[] = [];
let active = false;

function setNavigator(nav: { serial?: unknown; usb?: unknown }) {
  for (const k of ['serial', 'usb'] as const) {
    Object.defineProperty(navigator, k, { value: nav[k], configurable: true });
  }
}

beforeEach(() => {
  fetched = [];
  granted = [];
  lights = [];
  active = false;
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    if (!url.startsWith(BASE)) return new Response('', { status: 404 });
    try {
      return new Response(readFileSync(join(PUBLIC, decodeURIComponent(url.slice(BASE.length)))));
    } catch {
      return new Response('', { status: 404 });
    }
  });
  requestPort = vi.fn(async () => {
    if (!lights.length) throw Object.assign(new Error('No port selected by the user.'), { name: 'NotFoundError' });
    return { port: true };
  });
  setNavigator({ serial: { getPorts: async () => granted, requestPort }, usb: undefined });
  Object.defineProperty(navigator, 'userActivation', { get: () => ({ isActive: active }), configurable: true });
  testHooks!.makeUpdi = () => lights.shift()!;
  testHooks!.trusted = undefined;
  testHooks!.hostname = () => 'example.org';
  testHooks!.armMs = 0;
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

function element(): AndurilLightElement {
  const el = document.createElement('anduril-light') as AndurilLightElement;
  el.setAttribute('catalog', BASE);
  document.body.append(el);
  return el;
}

const text = (el: AndurilLightElement) => el.shadowRoot!.textContent!.replace(/\s+/g, ' ');
const warnTexts = (el: AndurilLightElement) => [...el.shadowRoot!.querySelectorAll('.confirm .warn')].map((x) => x.textContent!.replace(/\s+/g, ' ').trim());
const button = (el: AndurilLightElement, action: string) => el.shadowRoot!.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
const until = async (cond: () => unknown) => {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 2));
  if (!cond()) throw new Error('timed out');
};
const rejection = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return e as AndurilLightError; }
  throw new Error('expected a rejection');
};

/** A host's click: user activation is on while the call is made. */
function withGesture<T>(fn: () => T): T {
  active = true;
  try { return fn(); } finally { active = false; }
}

function imageWith(fake: FakeProgrammer, ceil: number): Uint8Array {
  const e = fake.region('eeprom');
  e[CEIL] = ceil;
  return e;
}

describe('<anduril-light> element (add-embeddable-widget 3.1)', () => {
  it('is defined with a shadow root', () => {
    const el = element();
    expect(customElements.get('anduril-light')).toBe(AndurilLightElement);
    expect(el.shadowRoot).not.toBeNull();
  });

  it('defaults the catalog to the site the module came from', () => {
    expect(defaultCatalogBase('https://zeroflow.github.io/anduril-webflasher/widget/v1/anduril-light.js'))
      .toBe('https://zeroflow.github.io/anduril-webflasher/');
  });

  it('reads through a fake programmer, fetching the catalog from the catalog attribute', async () => {
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    const r = await withGesture(() => el.read());
    expect(r).toMatchObject({ model: '0281', build: '2026-10-26', name: 'hank-lume-x1', mcu: 'avr32dd20' });
    expect(fetched.length).toBeGreaterThan(0);
    expect(fetched.every((u) => u.startsWith(BASE))).toBe(true);
  });

  it('dispatches backup and state events, and awaits keepBackup', async () => {
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    const backups: CustomEvent[] = [];
    const states: { phase: string; done?: number; total?: number }[] = [];
    el.addEventListener('backup', (e) => backups.push(e as CustomEvent));
    el.addEventListener('state', (e) => states.push((e as CustomEvent).detail));
    el.keepBackup = async (h) => `kept ${h.zipName}`;
    await withGesture(() => el.read());
    expect(backups).toHaveLength(1);
    expect(backups[0].detail.zipName).toMatch(/^0281_avr32dd20_\d{8}-\d{6}\.zip$/);
    expect(backups[0].detail.zip()).toBeInstanceOf(Uint8Array);
    expect(states.map((s) => s.phase)).toEqual(expect.arrayContaining(['connecting', 'reading', 'ready']));
    expect(states.find((s) => s.phase === 'reading' && s.total)).toMatchObject({ done: expect.any(Number), total: expect.any(Number) });
    expect(text(el)).toContain(`kept ${backups[0].detail.zipName}`);
  });
});

describe('view (3.2)', () => {
  it('shows "no device" and a connect key before anything happened', () => {
    const el = element();
    expect(text(el)).toContain('no device');
    expect(button(el, 'connect-updi')).not.toBeNull();
  });

  it('shows the reading step with progress', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    let seen = '';
    el.addEventListener('state', (e) => {
      if ((e as CustomEvent).detail.phase === 'reading' && (e as CustomEvent).detail.done > 0 && !seen) seen = text(el);
    });
    await withGesture(() => el.read());
    expect(seen).toContain('Reading the light');
    expect(seen).toMatch(/reading flash: \d+/);
    // the bar width is set through the CSSOM, not an inline style attribute
    expect(el.shadowRoot!.innerHTML).not.toMatch(/style="/);
  });

  it('after a verified write: model and build on the display, the result and the keys', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    testHooks!.trusted = () => true;
    const w = withGesture(() => el.write({ eeprom: imageWith(fake, 120), madeFor }));
    await until(() => button(el, 'confirm-write'));
    button(el, 'confirm-write')!.click();
    await w;
    const t = text(el);
    expect(t).toContain('settings written and verified');
    expect(t).toContain('1 change.');
    expect(t).toMatch(/model.*lume-x1/);
    expect(t).toContain('2026-10-26');
    expect(button(el, 'download-backup')).not.toBeNull();
    expect(button(el, 'start-over')).not.toBeNull();
  });

  it('start over disconnects, drops the backup and shows "no device"', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    await withGesture(() => el.read());
    expect(text(el)).toContain('ZIP not saved');
    button(el, 'start-over')!.click();
    await until(() => text(el).includes('no device'));
    expect(fake.connected).toBe(false);
    expect(el.state.backup).toBeNull();
    expect(button(el, 'download-backup')).toBeNull();
  });

  it('shows the error message the call rejects with', async () => {
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    const e = await rejection(withGesture(() => el.read({ require: { model: '0461' } })));
    expect(e.code).toBe('mismatch');
    expect(text(el)).toContain(e.message.replace(/^Refused:\s*/, ''));
  });

  it('shows the page advice when no light answers', async () => {
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1', { absent: true }));
    const el = element();
    expect((await rejection(withGesture(() => el.read()))).code).toBe('no-light');
    expect(text(el)).toContain('UPDI, GND or the series resistor is not connected');
  });
});

describe('confirmation (3.3)', () => {
  async function confirming() {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    const w = withGesture(() => el.write({ eeprom: imageWith(fake, 120), madeFor }));
    await until(() => button(el, 'confirm-write'));
    return { el, w, fake };
  }

  it('lists the changes by meaning', async () => {
    const { el, w } = await confirming();
    expect(text(el)).toMatch(/Write 1 setting to the light\?/);
    expect(el.shadowRoot!.querySelector('.changes li')!.textContent).toMatch(/130.*→.*120/);
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });

  it('writes nothing on a click dispatched by a script', async () => {
    const { el, w, fake } = await confirming();
    button(el, 'confirm-write')!.click();
    button(el, 'confirm-write')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.eepromWrites).toEqual([]);
    expect(el.state.phase.name).toBe('confirming');
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });

  it('writes on a trusted click', async () => {
    const { el, w, fake } = await confirming();
    testHooks!.trusted = (e) => e.type === 'click';
    button(el, 'confirm-write')!.click();
    await expect(w).resolves.toMatchObject({ changes: [{ field: 'ramp_ceils[0]', old: 130, new: 120 }] });
    expect(fake.eepromWrites).toHaveLength(1);
  });

  it('cancel rejects with cancelled and writes nothing', async () => {
    const { el, w, fake } = await confirming();
    button(el, 'confirm-cancel')!.click();
    expect((await rejection(w)).code).toBe('cancelled');
    expect(fake.eepromWrites).toEqual([]);
  });
});

describe('connecting on a gesture (3.5)', () => {
  it('opens the chooser directly from the host\'s click handler', async () => {
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    await withGesture(() => el.read());
    expect(requestPort).toHaveBeenCalledTimes(1);
  });

  it('without a gesture, shows the connect key and completes after it is pressed', async () => {
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    const r = el.read();
    await until(() => text(el).includes('Connect the light'));
    expect(requestPort).not.toHaveBeenCalled();
    button(el, 'connect-updi')!.click();
    await expect(r).resolves.toMatchObject({ model: '0281' });
    expect(requestPort).toHaveBeenCalledTimes(1);
  });

  it('uses an adapter granted earlier without a chooser', async () => {
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    granted = [{ port: 'granted' }];
    const el = element();
    await expect(el.read()).resolves.toMatchObject({ model: '0281' });
    expect(requestPort).not.toHaveBeenCalled();
  });

  it('rejects with no-adapter when the chooser is closed', async () => {
    const el = element();
    expect((await rejection(withGesture(() => el.read()))).code).toBe('no-adapter');
  });

  it('rejects with no-adapter when the connect prompt is cancelled', async () => {
    const el = element();
    const r = el.read();
    await until(() => button(el, 'connect-cancel'));
    button(el, 'connect-cancel')!.click();
    expect((await rejection(r)).code).toBe('no-adapter');
  });

  it('rejects with unsupported-browser without Web Serial and WebUSB, and says which browsers', async () => {
    setNavigator({});
    const el = element();
    expect(text(el)).toMatch(/Chrome or Edge/);
    const e = await rejection(withGesture(() => el.read()));
    expect(e.code).toBe('unsupported-browser');
    expect((await rejection(el.write({ eeprom: new Uint8Array(), madeFor }))).code).toBe('unsupported-browser');
  });

  it('offers the USBasp key only with WebUSB', () => {
    expect(button(element(), 'connect-usbasp')).toBeNull();
    setNavigator({ serial: { getPorts: async () => [], requestPort }, usb: { getDevices: async () => [], requestDevice: async () => ({}) } });
    expect(button(element(), 'connect-usbasp')).not.toBeNull();
  });
});

describe('review follow-up: choosing the adapter (6.1)', () => {
  let requestDevice: ReturnType<typeof vi.fn>;
  let ispLights: FakeProgrammer[];
  const both = () => setNavigator({ serial: { getPorts: async () => granted, requestPort }, usb: { getDevices: async () => [], requestDevice } });

  beforeEach(() => {
    ispLights = [];
    requestDevice = vi.fn(async () => {
      if (!ispLights.length) throw Object.assign(new Error('No device selected.'), { name: 'NotFoundError' });
      return { usb: true };
    });
    testHooks!.makeUsbasp = () => ispLights.shift()!;
  });
  afterEach(() => { testHooks!.makeUsbasp = undefined; });

  it('with both APIs and no adapter named, shows the connect keys instead of guessing', async () => {
    both();
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    const r = withGesture(() => el.read());
    await until(() => text(el).includes('Connect the light'));
    expect(requestPort).not.toHaveBeenCalled();
    expect(requestDevice).not.toHaveBeenCalled();
    expect(button(el, 'connect-usbasp')).not.toBeNull();
    button(el, 'connect-updi')!.click();
    await expect(r).resolves.toMatchObject({ model: '0281' });
  });

  it('opens the USB chooser directly for adapter: usbasp', async () => {
    both();
    ispLights.push(lightOf('r2026-10-26', 'hank-emisar-d4v2'));
    const el = element();
    await expect(withGesture(() => el.read({ adapter: 'usbasp' }))).resolves.toMatchObject({ mcu: 'attiny1634', serial: null });
    expect(requestDevice).toHaveBeenCalledTimes(1);
    expect(requestPort).not.toHaveBeenCalled();
  });

  it('opens the serial chooser directly for adapter: updi', async () => {
    both();
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    await withGesture(() => el.read({ adapter: 'updi' }));
    expect(requestPort).toHaveBeenCalledTimes(1);
    expect(requestDevice).not.toHaveBeenCalled();
  });

  it('opens the only chooser the browser has without a name', async () => {
    setNavigator({ usb: { getDevices: async () => [], requestDevice } });
    ispLights.push(lightOf('r2026-10-26', 'hank-emisar-d4v2'));
    const el = element();
    await withGesture(() => el.read());
    expect(requestDevice).toHaveBeenCalledTimes(1);
  });

  it('rejects adapter: usbasp without WebUSB with unsupported-browser', async () => {
    const el = element(); // Web Serial only, as Firefox
    const e = await rejection(withGesture(() => el.read({ adapter: 'usbasp' })));
    expect(e.code).toBe('unsupported-browser');
    expect(e.message).toMatch(/WebUSB/);
    expect(requestPort).not.toHaveBeenCalled();
  });
});

describe('review follow-up: element and view (6.6)', () => {
  it('closes the connection when removed, and a new element can open the adapter', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    await withGesture(() => el.read());
    el.remove();
    await until(() => !fake.connected);
    expect(el.state.backup).toBeNull();
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    await expect(withGesture(() => element().read())).resolves.toMatchObject({ model: '0281' });
  });

  it('keeps the session when moved within the page', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    await withGesture(() => el.read());
    const box = document.createElement('div');
    document.body.append(box);
    box.append(el);
    await new Promise((r) => setTimeout(r, 10));
    expect(fake.connected).toBe(true);
    expect(el.state.backup).not.toBeNull();
  });

  it('rejects a call waiting for the connect key with no-adapter when removed', async () => {
    const el = element();
    const r = el.read();
    await until(() => button(el, 'connect-cancel'));
    el.remove();
    expect((await rejection(r)).code).toBe('no-adapter');
  });

  it('rejects a waiting confirmation with cancelled when removed', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    const w = withGesture(() => el.write({ eeprom: imageWith(fake, 120), madeFor }));
    await until(() => button(el, 'confirm-write'));
    el.remove();
    expect((await rejection(w)).code).toBe('cancelled');
    expect(fake.eepromWrites).toEqual([]);
    await until(() => !fake.connected);
  });

  it('shows the adapter lamp after no light answered and after a locked light', async () => {
    lights.push(new Fake({ mcu: 'avr32dd20', absent: true }));
    const el = element();
    expect((await rejection(withGesture(() => el.read()))).code).toBe('no-light');
    expect(text(el)).toContain('no light found');
    lights.push(new Fake({ mcu: 'avr32dd20', locked: true }));
    expect((await rejection(withGesture(() => el.read()))).code).toBe('locked');
    expect(el.shadowRoot!.querySelector('.status-line')?.textContent).toMatch(/light locked/);
  });

  it('shows a progress bar while verifying', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    const seen: string[] = [];
    el.addEventListener('state', () => {
      if (el.state.phase.name === 'verifying') seen.push(el.shadowRoot!.querySelector('[role="progressbar"]')?.getAttribute('aria-label') ?? '');
    });
    const w = withGesture(() => el.write({ eeprom: imageWith(fake, 120), madeFor }));
    await until(() => button(el, 'confirm-write'));
    testHooks!.trusted = () => true;
    button(el, 'confirm-write')!.click();
    await w;
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]).toMatch(/reading the EEPROM back/);
  });
});

describe('review follow-up: lamps and state events (6.7)', () => {
  it('turns the ZIP lamp to "ZIP saved" after save ZIP', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    await withGesture(() => el.read());
    expect(text(el)).toContain('ZIP not saved');
    button(el, 'download-backup')!.click();
    expect(text(el)).toContain('ZIP saved');
    expect(text(el)).not.toContain('ZIP not saved');
  });

  it('shows a failing keepBackup as a fault with its message', async () => {
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    el.keepBackup = async () => { throw new Error('server down'); };
    await withGesture(() => el.read());
    expect(text(el)).toContain('not kept by the page: server down');
  });

  it('dispatches state events for writing and verifying, and failed with code and message', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    fake.corruptEepromWrites = true;
    lights.push(fake);
    const el = element();
    const states: { phase: string; code?: string; message?: string; done?: number; total?: number }[] = [];
    el.addEventListener('state', (e) => states.push((e as CustomEvent).detail));
    const w = withGesture(() => el.write({ eeprom: imageWith(fake, 120), madeFor }));
    await until(() => button(el, 'confirm-write'));
    testHooks!.trusted = () => true;
    button(el, 'confirm-write')!.click();
    const e = await rejection(w);
    const phases = states.map((s) => s.phase);
    expect(phases).toContain('writing');
    expect(phases).toContain('verifying');
    expect(states.find((s) => s.phase === 'writing')).toMatchObject({ done: expect.any(Number), total: expect.any(Number) });
    expect(states.at(-1)).toMatchObject({ phase: 'failed', code: 'verify', message: e.message });
    expect(text(el)).toContain(e.message);
  });
});

describe('writeEeprom (add-host-layout-write 3.1–3.3)', () => {
  /** A light running 0281 r2026-10-26 that the catalog does not know. */
  const unknown = () => new Fake({ mcu: 'avr32dd20', flash: unmatchedFlash(hexOf('r2026-10-26', 'hank-lume-x1')), eeprom: eepromOf('avr32dd20', LUME) });
  const note = '<b>ramp</b> ceiling 150 → 120';

  async function confirmingBytes(opts: Partial<Parameters<AndurilLightElement['writeEeprom']>[0]> = {}) {
    const fake = unknown();
    lights.push(fake);
    const el = element();
    const w = withGesture(() => el.writeEeprom({ eeprom: imageWith(fake, 120), madeFor, note, ...opts }));
    await until(() => button(el, 'confirm-write'));
    return { el, fake, w };
  }

  it('opens the chooser in the host\'s gesture and writes after a trusted press', async () => {
    const { el, fake, w } = await confirmingBytes();
    expect(requestPort).toHaveBeenCalledTimes(1);
    testHooks!.trusted = () => true;
    button(el, 'confirm-write')!.click();
    await expect(w).resolves.toMatchObject({ layoutChecked: false, versionCheck: 'match', bytes: [{ offset: LUME.eepStart + CEIL, new: 120 }] });
    expect(fake.region('eeprom')[LUME.eepStart + CEIL]).toBe(120);
  });

  it('rejects with unsupported-browser without Web Serial and WebUSB', async () => {
    setNavigator({});
    const el = element();
    expect((await rejection(el.writeEeprom({ eeprom: new Uint8Array(), madeFor }))).code).toBe('unsupported-browser');
  });

  it('unknown build (default advise): heading, attribution, warning and hint, note, offsets, keys (7.2, 8.2)', async () => {
    const { el, w } = await confirmingBytes();
    const t = text(el);
    const at = `0x${(LUME.eepStart + CEIL).toString(16).toUpperCase().padStart(2, '0')}`;
    const order = [
      'Write 1 byte of settings from example.org to the light?',
      'example.org says these settings are for firmware 0281 2026-10-26.',
      'The flasher does not know where this firmware keeps its settings, so it cannot check what example.org changes. Write only if you trust example.org.',
      'Identified only by its version string 0281.2026-10-26.',
      'Note from example.org:',
      `Byte at ${at}`,
      'Press "save ZIP" first to keep your current settings',
    ];
    for (const x of order) expect(t).toContain(x);
    const idx = order.map((x) => t.indexOf(x));
    expect(idx).toEqual([...idx].sort((p, q) => p - q));
    expect(warnTexts(el)).toEqual(['The flasher does not know where this firmware keeps its settings, so it cannot check what example.org changes. Write only if you trust example.org.']);
    expect(t).not.toContain('different firmware');
    expect(button(el, 'confirm-cancel')).not.toBeNull();
    button(el, 'confirm-cancel')!.click();
    expect((await rejection(w)).code).toBe('cancelled');
  });

  it('arms the write key only after a moment: an early trusted press does nothing (review A5)', async () => {
    testHooks!.armMs = 40;
    const { el, fake, w } = await confirmingBytes();
    testHooks!.trusted = () => true;
    expect(button(el, 'confirm-write')!.disabled).toBe(true);
    button(el, 'confirm-write')!.disabled = false; // a press that lands anyway
    button(el, 'confirm-write')!.click();
    await new Promise((r) => setTimeout(r, 5));
    expect(fake.eepromWrites).toEqual([]);
    (el as unknown as { render(): void }).render();
    expect(button(el, 'confirm-write')!.disabled).toBe(true); // rendered again, still not armed
    await new Promise((r) => setTimeout(r, 60));
    expect(button(el, 'confirm-write')!.disabled).toBe(false);
    button(el, 'confirm-write')!.click();
    await expect(w).resolves.toMatchObject({ bytes: [{ new: 120 }] });
  });

  it('says the page did not say what changes when there is no note', async () => {
    const { el, w } = await confirmingBytes({ note: undefined });
    expect(text(el)).toContain('example.org did not say what this changes.');
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });

  it('after "save ZIP" the backup line names the saved ZIP; a cancel is a calm notice, not an error', async () => {
    const { el, w } = await confirmingBytes();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
    button(el, 'download-backup')!.click();
    await until(() => text(el).includes('Your current settings are in the backup ZIP you saved.'));
    expect(text(el)).not.toContain('factory reset');
    button(el, 'confirm-cancel')!.click();
    expect((await rejection(w)).code).toBe('cancelled');
    await until(() => el.shadowRoot!.querySelector('.notice'));
    expect(el.shadowRoot!.querySelector('.notice.fault')).toBeNull();
    expect(el.shadowRoot!.querySelector('.notice.info')!.textContent).toContain('cancelled');
  });

  it('shows the page\'s note with markup as literal text', async () => {
    const { el, w } = await confirmingBytes();
    const shown = el.shadowRoot!.querySelector('.note')!;
    expect(shown.textContent).toBe(note);
    expect(shown.querySelector('b')).toBeNull();
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });

  it('a differing version: one warning with the light\'s side, the page\'s build stated once', async () => {
    const { el, w } = await confirmingBytes({ madeFor: { model: '0281', build: '2024-04-20' }, version: 'warn', layoutMode: 'skip' });
    expect(warnTexts(el)).toEqual(['Your light runs different firmware: 0281 2026-10-26.']);
    const t = text(el);
    expect(t.split('2024-04-20').length - 1).toBe(1);
    expect(t).toContain('example.org says these settings are for firmware 0281 2024-04-20.');
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });

  it('says "this page" when the document has no host name', async () => {
    testHooks!.hostname = () => '';
    const { el, w } = await confirmingBytes();
    const t = text(el);
    expect(t).toContain('Write 1 byte of settings from this page to the light?');
    expect(t).toContain('this page says these settings are for firmware 0281 2026-10-26.');
    expect(t).toContain('Write only if you trust this page.');
    expect(t).toContain('Note from this page:');
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });

  it('writes nothing on a click dispatched by a script', async () => {
    const { el, fake, w } = await confirmingBytes();
    button(el, 'confirm-write')!.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.eepromWrites).toEqual([]);
    expect(el.state.phase.name).toBe('confirming');
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });

  it('shows the bytes written and verified', async () => {
    const { el, w } = await confirmingBytes();
    testHooks!.trusted = () => true;
    button(el, 'confirm-write')!.click();
    await w;
    await until(() => text(el).includes('1 byte written and verified'));
    expect(text(el)).not.toContain('settings written and verified');
  });

  it('by meaning: attribution, version warning and note above the changes (7.2)', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    const w = withGesture(() => el.writeEeprom({ eeprom: imageWith(fake, 120), madeFor: { model: '0281', build: '2020-01-01' }, version: 'warn', note }));
    await until(() => button(el, 'confirm-write'));
    const t = text(el);
    const order = ['example.org says these settings are for firmware 0281 2020-01-01.', 'Your light runs different firmware: 0281 2026-10-26.', 'Note from example.org:', 'ramp'];
    const idx = order.map((x) => t.lastIndexOf(x));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect(idx).toEqual([...idx].sort((p, q) => p - q));
    expect(warnTexts(el)).toEqual(['Your light runs different firmware: 0281 2026-10-26.']);
    expect(el.shadowRoot!.querySelector('.note')!.textContent).toBe(note);
    expect(t).not.toContain('has not checked');
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });

  it('write(): the confirmation is unchanged (no attribution, no note)', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    const w = withGesture(() => el.write({ eeprom: imageWith(fake, 120), madeFor }));
    await until(() => button(el, 'confirm-write'));
    const t = text(el);
    expect(t).toContain('Write 1 setting to the light?');
    expect(t).not.toContain('says this image');
    expect(el.shadowRoot!.querySelector('.confirm .warn, .confirm .note')).toBeNull();
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });
});

describe('writeEeprom layout mode in the view (add-host-layout-write 6.2)', () => {
  async function known(opts: Partial<Parameters<AndurilLightElement['writeEeprom']>[0]>, value = 120) {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    const w = withGesture(() => el.writeEeprom({ eeprom: imageWith(fake, value), madeFor, ...opts }));
    await until(() => button(el, 'confirm-write'));
    return { el, fake, w };
  }

  it('skip on a known build: no layout line, only the neutral identification; no warning (8.2)', async () => {
    const { el, w } = await known({ layoutMode: 'skip' });
    const t = text(el);
    expect(t).toContain('example.org says these settings are for firmware 0281 2026-10-26.');
    expect(t).toContain('Identified as 0281 hank-lume-x1, release r2026-10-26.');
    expect(t).not.toMatch(/The flasher (knows|does not know|checked|could not)/);
    expect(warnTexts(el)).toEqual([]);
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });

  it('skip on an unknown build: only the identification hint, no warning (8.2)', async () => {
    const fake = new Fake({ mcu: 'avr32dd20', flash: unmatchedFlash(hexOf('r2026-10-26', 'hank-lume-x1')), eeprom: eepromOf('avr32dd20', LUME) });
    lights.push(fake);
    const el = element();
    const w = withGesture(() => el.writeEeprom({ eeprom: imageWith(fake, 120), madeFor, layoutMode: 'skip' }));
    await until(() => button(el, 'confirm-write'));
    const t = text(el);
    expect(t).toContain('Identified only by its version string 0281.2026-10-26.');
    expect(t).not.toMatch(/The flasher (knows|does not know|checked|could not)/);
    expect(warnTexts(el)).toEqual([]);
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });

  it('advise with failures: the checked build and each failure, styled as a warning, above the bytes', async () => {
    const fake = lightOf('r2026-10-26', 'hank-lume-x1');
    lights.push(fake);
    const el = element();
    const image = fake.region('eeprom');
    image[LUME.eepStart + 1 + LUME.fields.find((f) => f.name === 'ramp_style')!.offset] = 7;
    const w = withGesture(() => el.writeEeprom({ eeprom: image, madeFor, layoutMode: 'advise' }));
    await until(() => button(el, 'confirm-write'));
    const items = [...el.shadowRoot!.querySelectorAll('.warn .warnings li')].map((li) => li.textContent);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatch(/^Ramp style = 7 is out of range/);
    const lead = 'The flasher found problems with these settings for 0281 hank-lume-x1 (release r2026-10-26):';
    expect(warnTexts(el)).toHaveLength(1);
    expect(warnTexts(el)[0]).toContain(lead);
    const t = text(el);
    expect(t.indexOf(lead)).toBeLessThan(t.indexOf('Byte at'));
    expect(t).not.toContain('Identified');
    button(el, 'confirm-cancel')!.click();
    await rejection(w);
  });
});

it('formats changed offsets as ranges (add-host-layout-write D4)', () => {
  expect(offsetRanges([0, 1, 2, 15, 0x22, 0x23, 0x100])).toBe('0x00–0x02, 0x0F, 0x22–0x23, 0x100');
  expect(offsetRanges([5])).toBe('0x05');
});

describe('read() of a build without release tags (add-commit-version-string 4.4)', () => {
  it('resolves model 0461 and build 0.7b19a51 for loneoceans\' Lume X1 build', async () => {
    const flash = parseIntelHex(fixture('loneoceans', 'anduril.fireflies-lume-x1-40w-2026-02-18.hex')).data;
    lights.push(new Fake({ mcu: 'attiny1616', flash, eeprom: eepromOf('attiny1616', null) }));
    const el = element();
    const r = await withGesture(() => el.read());
    expect(r).toMatchObject({ model: '0461', build: '0.7b19a51', mcu: 'attiny1616' });
    // add-fork-layouts: matched by defaults with the fork's layout and name
    expect(r).toMatchObject({ name: 'fireflies-lume-x1-40w', evidence: 'defaults', layout: { build: { commit: 'e1917f5' } } });
    // add-fork-layouts 4.2: the read hint names the fork and commit, not a release
    expect(text(el)).toContain('Its firmware was matched by default values, not by an identical build: 0461 fireflies-lume-x1-40w from loneoceans/anduril, commit 7b19a51.');
    expect(text(el)).not.toContain('release loneoceans');
  });
});

describe('UPDI adapter on Android (add-android-updi-webusb task 2.2)', () => {
  const CH340 = { vendorId: 0x1a86, productId: 0x7523 };
  let requestDevice: ReturnType<typeof vi.fn>;
  let devices: object[];
  let ports: unknown[];

  beforeEach(() => {
    devices = [];
    ports = [];
    requestDevice = vi.fn(async () => {
      if (!lights.length) throw Object.assign(new Error('No device selected.'), { name: 'NotFoundError' });
      return { ...CH340 };
    });
    // Android Chrome: Web Serial exists (Bluetooth only) and must never be asked.
    setNavigator({ serial: { getPorts: async () => granted, requestPort }, usb: { getDevices: async () => devices, requestDevice } });
    Object.defineProperty(navigator, 'userAgentData', { value: { platform: 'Android' }, configurable: true });
    testHooks!.makeUpdi = (port) => { ports.push(port); return lights.shift()!; };
  });
  afterEach(() => { delete (navigator as { userAgentData?: unknown }).userAgentData; });

  it('opens the CH340 chooser for adapter: updi, never the Web Serial chooser', async () => {
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    await expect(withGesture(() => el.read({ adapter: 'updi' }))).resolves.toMatchObject({ model: '0281' });
    expect(requestDevice).toHaveBeenCalledWith({ filters: [CH340] });
    expect(requestPort).not.toHaveBeenCalled();
    expect(ports[0]).toBeInstanceOf(Ch340Port);
  });

  it('opens the CH340 chooser from the "UPDI adapter (serial)" key', async () => {
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    const r = withGesture(() => el.read());
    // Both keys: on Android the UPDI key is the CH340 over WebUSB, the other the USBasp.
    await until(() => text(el).includes('Connect the light'));
    expect(requestDevice).not.toHaveBeenCalled();
    button(el, 'connect-updi')!.click();
    await expect(r).resolves.toMatchObject({ model: '0281' });
    expect(requestDevice).toHaveBeenCalledWith({ filters: [CH340] });
    expect(requestPort).not.toHaveBeenCalled();
  });

  it('reuses a single granted CH340 without a chooser', async () => {
    devices.push({ ...CH340 });
    lights.push(lightOf('r2026-10-26', 'hank-lume-x1'));
    const el = element();
    await expect(withGesture(() => el.read())).resolves.toMatchObject({ model: '0281' });
    expect(requestDevice).not.toHaveBeenCalled();
    expect(requestPort).not.toHaveBeenCalled();
    expect((ports[0] as Ch340Port).device).toBe(devices[0]);
  });

  it('names WebUSB when an Android browser has none', async () => {
    setNavigator({ serial: { getPorts: async () => [], requestPort } });
    const el = element();
    expect(text(el)).toMatch(/on Android, flashing needs a browser with WebUSB/);
    expect(button(el, 'connect-updi')).toBeNull();
    const e = await rejection(withGesture(() => el.read({ adapter: 'updi' })));
    expect(e.code).toBe('unsupported-browser');
    expect(e.message).toMatch(/WebUSB/);
    expect(requestPort).not.toHaveBeenCalled();
  });
});
