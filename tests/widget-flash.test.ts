// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import '../src/widget/index';
import { AndurilLightElement, testHooks } from '../src/widget/element';
import type { AndurilLightError } from '../src/core/session';
import type { FakeProgrammer } from '../src/workflow/fake-programmer';
import { toIntelHex } from '../src/lib/ihex';
import { eepromOf, hexOf, layoutOf, lightOf } from './session-helpers';

const PUBLIC = join(__dirname, '..', 'public');
const BASE = 'https://catalog.test/awf/';
const OLD = 'r2026-10-26';
const NEW = 'r2026-12-11';
const SP10 = 'sofirn-sp10-pro';

let lights: FakeProgrammer[] = [];
let active = false;

beforeEach(() => {
  lights = [];
  active = false;
  vi.stubGlobal('fetch', async (url: string) => {
    if (!url.startsWith(BASE)) return new Response('', { status: 404 });
    try {
      return new Response(readFileSync(join(PUBLIC, decodeURIComponent(url.slice(BASE.length)))));
    } catch {
      return new Response('', { status: 404 });
    }
  });
  const requestPort = vi.fn(async () => {
    if (!lights.length) throw Object.assign(new Error('No port selected by the user.'), { name: 'NotFoundError' });
    return { port: true };
  });
  for (const [k, v] of [['serial', { getPorts: async () => [], requestPort }], ['usb', undefined]] as const) {
    Object.defineProperty(navigator, k, { value: v, configurable: true });
  }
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
const button = (el: AndurilLightElement, action: string) => el.shadowRoot!.querySelector<HTMLButtonElement>(`button[data-action="${action}"]`);
const until = async (cond: () => unknown) => {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 2));
  if (!cond()) throw new Error('timed out');
};
const rejection = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return e as AndurilLightError; }
  throw new Error('expected a rejection');
};
function withGesture<T>(fn: () => T): T {
  active = true;
  try { return fn(); } finally { active = false; }
}
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const firmware = (version?: string) => {
  const img = new Uint8Array(512).fill(0x0c);
  if (version) img.set(ascii(version), 100);
  return toIntelHex(img);
};
const sp10 = () => lightOf(OLD, SP10);
const pressTrusted = (el: AndurilLightElement, action: string) => {
  testHooks!.trusted = (e) => e.type === 'click';
  button(el, action)!.click();
  testHooks!.trusted = undefined;
};

describe('<anduril-light> flash() and retry() (add-widget-flash 3.1)', () => {
  it('flash() resolves after a trusted press', async () => {
    const fake = sp10();
    lights.push(fake);
    const el = element();
    const f = withGesture(() => el.flash({ source: 'latest' }));
    await until(() => button(el, 'confirm-write'));
    pressTrusted(el, 'confirm-write');
    await expect(f).resolves.toMatchObject({ source: 'catalog', model: '0631', build: '2026-12-11', flashVerified: true });
    expect(fake.flashImage().subarray(0, 64)).toEqual(hexOf(NEW, SP10).subarray(0, 64));
  });

  it('retry() with nothing pending rejects with invalid-options', async () => {
    const el = element();
    expect((await rejection(el.retry())).code).toBe('invalid-options');
  });
});

describe('flash confirmation (add-widget-flash 3.2)', () => {
  async function confirmingFlash(opts: Parameters<AndurilLightElement['flash']>[0]) {
    const fake = sp10();
    lights.push(fake);
    const el = element();
    const f = withGesture(() => el.flash(opts));
    await until(() => button(el, 'confirm-write'));
    return { el, f, fake };
  }

  it('a page\'s hex: names the page, the firmware and the reset of the settings', async () => {
    const { el, f } = await confirmingFlash({ source: { hex: firmware('0631.2024-04-20') } });
    const t = text(el);
    expect(t).toContain('Flash firmware from example.org?');
    expect(t).toContain('example.org gives firmware 0631 2024-04-20 for the connected light.');
    expect(t).toContain('Connected light: 0631 sofirn-sp10-pro, build 2026-10-26.');
    expect(t).toContain('The light\'s settings are reset to the new firmware\'s defaults.');
    expect(button(el, 'confirm-write')!.textContent).toBe('flash');
    button(el, 'confirm-cancel')!.click();
    expect((await rejection(f)).code).toBe('cancelled');
  });

  it('advise: warns that the firmware is for another model', async () => {
    const { el, f } = await confirmingFlash({ source: { hex: firmware('0632.2024-04-20') } });
    expect(el.shadowRoot!.querySelector('.confirm .warn')!.textContent).toContain('the firmware is for model 0632, but this light is a 0631');
    button(el, 'confirm-cancel')!.click();
    await rejection(f);
  });

  it('skip: names only the light, no line about the firmware\'s model', async () => {
    const { el, f } = await confirmingFlash({ source: { hex: firmware('0632.2024-04-20') }, hexMode: 'skip' });
    const t = text(el);
    expect(t).toContain('Connected light: 0631');
    expect(t).not.toContain('0632');
    expect(el.shadowRoot!.querySelector('.confirm .warn')).toBeNull();
    button(el, 'confirm-cancel')!.click();
    await rejection(f);
  });

  it('1-step: one confirmation with a firmware and a settings section, one press starts both', async () => {
    const bytes = eepromOf('attiny1616', layoutOf(NEW, SP10));
    const { el, f, fake } = await confirmingFlash({ source: 'latest', eeprom: { bytes } });
    expect(el.shadowRoot!.querySelectorAll('.confirm section')).toHaveLength(2);
    const t = text(el);
    expect(t).toContain('Flash firmware and settings from example.org?');
    expect(t).toMatch(/Then \d+ bytes of settings from example.org are written\./);
    expect(t).toContain(`Checked against 0631 ${SP10}, release ${NEW}.`);
    pressTrusted(el, 'confirm-write');
    await expect(f).resolves.toMatchObject({ settings: { layoutChecked: true } });
    expect(fake.region('eeprom')).toEqual(bytes);
    expect(text(el)).toContain('firmware and settings written and verified');
  });

  it('a click dispatched by a script erases nothing', async () => {
    const { el, f, fake } = await confirmingFlash({ source: 'latest' });
    button(el, 'confirm-write')!.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.log).not.toContain('chipErase');
    button(el, 'confirm-cancel')!.click();
    await rejection(f);
  });

  it('a trusted press before the key is armed does nothing', async () => {
    testHooks!.armMs = 40;
    const { el, f, fake } = await confirmingFlash({ source: 'latest' });
    expect(button(el, 'confirm-write')!.disabled).toBe(true);
    button(el, 'confirm-write')!.disabled = false;
    pressTrusted(el, 'confirm-write');
    await new Promise((r) => setTimeout(r, 5));
    expect(fake.log).not.toContain('chipErase');
    (el as unknown as { render(): void }).render();
    expect(button(el, 'confirm-write')!.disabled).toBe(true); // rendered again, still not armed
    await new Promise((r) => setTimeout(r, 60));
    expect(button(el, 'confirm-write')!.disabled).toBe(false);
    pressTrusted(el, 'confirm-write');
    await expect(f).resolves.toMatchObject({ flashVerified: true });
  });
});

describe('flashing, result and retry (add-widget-flash 3.3)', () => {
  it('shows the stages and the verified result, with the new firmware on the display', async () => {
    const fake = sp10();
    lights.push(fake);
    const el = element();
    const stages = new Set<string>();
    el.addEventListener('state', (e) => {
      const d = (e as CustomEvent).detail;
      if (d.phase === 'flashing') stages.add(d.stage);
    });
    const f = withGesture(() => el.flash({ source: 'latest' }));
    await until(() => button(el, 'confirm-write'));
    pressTrusted(el, 'confirm-write');
    await f;
    expect([...stages]).toEqual(['erase', 'write', 'verify']);
    expect(text(el)).toContain('firmware written and verified');
    expect(text(el)).toContain('2026-12-11');
  });

  async function failedFlash() {
    const fake = sp10();
    lights.push(fake);
    const el = element();
    const f = withGesture(() => el.flash({ source: 'latest' }));
    await until(() => button(el, 'confirm-write'));
    fake.failWriteAfter = 3;
    pressTrusted(el, 'confirm-write');
    const e = await rejection(f);
    return { el, fake, e };
  }

  it('a lost connection: offers "reconnect and retry" and links the flasher page', async () => {
    const { el, e } = await failedFlash();
    expect(e.code).toBe('connection');
    expect(text(el)).toContain('firmware not written');
    expect(button(el, 'retry-flash')!.textContent).toBe('reconnect and retry');
    const link = el.shadowRoot!.querySelector<HTMLAnchorElement>('.result a')!;
    expect(link.href).toBe(BASE);
    expect(text(el)).toContain('restore the backup ZIP on the flasher page');
  });

  it('the component\'s own retry key: reconnect, check, one armed press, outcome through state events', async () => {
    const { el, fake } = await failedFlash();
    const phases: string[] = [];
    el.addEventListener('state', (e) => phases.push((e as CustomEvent).detail.phase));
    lights.push(fake);
    button(el, 'retry-flash')!.click();
    await until(() => el.state.phase.name === 'confirming');
    expect(text(el)).toContain('Flash the firmware again?');
    expect(button(el, 'confirm-write')!.textContent).toBe('retry');
    pressTrusted(el, 'confirm-write');
    await until(() => el.state.phase.name === 'ready');
    expect(phases).toContain('flashing');
    expect(el.state.retry).toBeNull();
    expect(text(el)).toContain('firmware written and verified');
    expect(fake.flashImage().subarray(0, 256)).toEqual(hexOf(NEW, SP10).subarray(0, 256));
  });

  it('the retry key stays while the retry fails again, finds no adapter, or is cancelled', async () => {
    const { el, fake } = await failedFlash();
    // the retry fails again: the key is offered again
    lights.push(fake);
    button(el, 'retry-flash')!.click();
    await until(() => button(el, 'confirm-write') && !button(el, 'confirm-write')!.disabled);
    fake.failWriteAfter = 4;
    pressTrusted(el, 'confirm-write');
    await until(() => el.state.phase.name === 'failed');
    expect(button(el, 'retry-flash')!.textContent).toBe('reconnect and retry');
    // no adapter chosen on the reconnect: the key stays
    button(el, 'retry-flash')!.click();
    await until(() => el.state.phase.name !== 'connecting' && el.state.notice?.code === 'no-adapter');
    expect(el.state.retry).toEqual({ stage: 'flash' });
    expect(button(el, 'retry-flash')!.textContent).toBe('reconnect and retry');
    // the retry's confirmation cancelled: the key stays, now without a reconnect
    lights.push(fake);
    button(el, 'retry-flash')!.click();
    await until(() => button(el, 'confirm-cancel'));
    button(el, 'confirm-cancel')!.click();
    await until(() => el.state.phase.name === 'ready');
    expect(button(el, 'retry-flash')!.textContent).toBe('retry');
    expect(text(el)).toContain('restore the backup ZIP on the flasher page');
    // and then it succeeds
    button(el, 'retry-flash')!.click();
    await until(() => button(el, 'confirm-write') && !button(el, 'confirm-write')!.disabled);
    pressTrusted(el, 'confirm-write');
    await until(() => el.state.phase.name === 'ready' && !el.state.retry);
    expect(text(el)).toContain('firmware written and verified');
  });

  it('el.retry() lets the host await the retry', async () => {
    const { el, fake } = await failedFlash();
    lights.push(fake);
    const r = withGesture(() => el.retry());
    await until(() => el.state.phase.name === 'confirming');
    pressTrusted(el, 'confirm-write');
    await expect(r).resolves.toMatchObject({ source: 'catalog', flashVerified: true });
  });

  it('start over drops the retry and shows the restore hint', async () => {
    const { el } = await failedFlash();
    button(el, 'start-over')!.click();
    await until(() => el.state.phase.name === 'idle' && !el.state.retry);
    expect(el.state.restoreHint).toBe(true);
    expect(text(el)).toContain('restore the backup ZIP on the flasher page');
    expect(button(el, 'retry-flash')).toBeNull();
  });

  it('removing the element drops the retry', async () => {
    const { el } = await failedFlash();
    el.remove();
    await until(() => !el.state.retry);
    expect((await rejection(el.retry())).code).toBe('invalid-options');
  });
});
