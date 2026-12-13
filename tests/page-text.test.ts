// @vitest-environment jsdom
/**
 * quiet-explanations: text tiers in the wizard and the settings editor. Cautions are in caution
 * frames, explanations behind [?], and nothing that must be seen is folded away.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Workflow, type WorkflowDeps } from '../src/workflow/machine';
import { WizardView, type WizardOptions } from '../src/ui/wizard-view';
import { FakeProgrammer, type FakeOptions } from '../src/workflow/fake-programmer';
import { parseIntelHex } from '../src/lib/ihex';
import type { EepromLayout, ManifestEntry, ReleaseIndex, ReleaseManifest } from '../src/lib/manifest';
import type { CatalogSource } from '../src/lib/build-match';
import { defaultsOf, valuesOf } from '../src/lib/settings';
import { settingsTable } from '../src/ui/settings-view';
import { caution, notice } from '../src/ui/panel';
import { applyExplain, resetExplainForTests } from '../src/ui/explain';
import { vendorFlash } from './helpers';
import { MATRICES, SEMANTICS } from '../src/lib/semantics';

const ROOT = join(__dirname, '..', 'public');
const json = <T>(p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8')) as T;
const manifest = json<ReleaseManifest>('releases/r2026-10-26/manifest.json');
const hexOf = (e: ManifestEntry) => parseIntelHex(readFileSync(join(ROOT, 'releases', manifest.tag, 'hex', e.file), 'utf8')).data;
const catalog: CatalogSource = {
  index: async () => json<ReleaseIndex>('releases.json'),
  layoutIndex: async () => ({ schema: 1, releases: [] }),
  manifest: async (p) => json<ReleaseManifest>(p),
  hexImage: async (e, m) => parseIntelHex(readFileSync(join(ROOT, 'releases', m.tag, 'hex', e.file), 'utf8')).data,
  layout: async (m, p) => json<EepromLayout>(`releases/${m.tag}/${p}`),
};
const LUME = manifest.entries.find((e) => e.name === 'hank-lume-x1')!;

function firmware(model: string, date: string): Uint8Array {
  const img = new Uint8Array(0x1000).fill(0x5a);
  img.set(new TextEncoder().encode(`${model}.${date}\0`), 0x80);
  return img;
}

function savedEeprom(layout: EepromLayout): Uint8Array {
  const e = new Uint8Array(256).fill(0xff);
  e[0] = 0xa5;
  e.set(defaultsOf(layout), 1);
  return e;
}

function setup(opts: FakeOptions = {}, extra: Partial<WorkflowDeps> = {}, wizard: Partial<WizardOptions> = {}, m = manifest) {
  const wf = new Workflow({
    programmer: async () => new FakeProgrammer({ flash: firmware('0631', '2025-01-01'), ...opts }),
    loadHex: async (e) => hexOf(e),
    autoBackup: true,
    ...extra,
  });
  wf.setManifest(m);
  const root = document.createElement('div');
  const view = new WizardView(root, wf, { serialSupported: true, onError: () => {}, ...wizard });
  return { wf, view, doc: () => new DOMParser().parseFromString(`<div>${view.markup(wf.state)}</div>`, 'text/html') };
}

async function backedUp(opts: FakeOptions, extra: Partial<WorkflowDeps> = {}, wizard: Partial<WizardOptions> = {}, m = manifest) {
  const t = setup(opts, extra, wizard, m);
  await t.wf.connect();
  if (!t.wf.state.backup) await t.wf.backup();
  return t;
}

/** The caution frame that holds `text`; fails when it is in another frame or in a [?]. */
function cautionOf(doc: Document, text: string): Element {
  const frames = [...doc.querySelectorAll('.notice.caution')].filter((f) => f.textContent!.includes(text));
  expect(frames, text).toHaveLength(1);
  const f = frames[0];
  expect(f.querySelector('.lamp.active')).not.toBeNull();
  expect(f.querySelector('.notice-word')!.textContent).toBe('caution');
  expect(f.closest('.explain'), text).toBeNull();
  expect(f.closest('.notice.fault'), text).toBeNull();
  for (const fault of doc.querySelectorAll('.notice.fault')) expect(fault.textContent).not.toContain(text);
  return f;
}

beforeEach(() => resetExplainForTests());
afterEach(() => resetExplainForTests());

describe('caution frame (page-text "Cautions are shown in a caution frame")', () => {
  it('has the active lamp and the word, and is no alert', () => {
    const d = new DOMParser().parseFromString(caution('Settings are reset.').html, 'text/html');
    const f = d.querySelector('.notice.caution')!;
    expect(f.querySelector('.lamp.active')!.getAttribute('aria-hidden')).toBe('true');
    expect(f.querySelector('.notice-word')!.textContent).toBe('caution');
    expect(f.getAttribute('role')).toBeNull();
    expect(f.querySelector('[role="alert"]')).toBeNull();
    expect(notice({ level: 'fault', text: 'x' }).html).toContain('role="alert"');
  });

  it('a caution outside the visible page does not trigger the fault scroll', async () => {
    const scrolled: Element[] = [];
    // jsdom has no scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ top: 5000, bottom: 5100 } as DOMRect);
    const wf = new Workflow({ programmer: async () => new FakeProgrammer({ flash: new Uint8Array(0x1000).fill(0xff) }), loadHex: async (e) => hexOf(e), autoBackup: true });
    wf.setManifest(manifest);
    const root = document.createElement('div');
    document.body.append(root);
    new WizardView(root, wf, { serialSupported: true, onError: () => {} });
    await wf.connect();
    expect(root.querySelector('.notice.caution')).not.toBeNull();
    expect(scrolled.length).toBeGreaterThan(0); // the step's content, as before
    expect(scrolled.some((el) => el.matches('.notice.caution') || el.closest('.notice.caution'))).toBe(false);
    vi.restoreAllMocks();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    root.remove();
  });
});

describe('cautions of the wizard and the editor are in caution frames, none in fault frames', () => {
  it('no hex in the release', async () => {
    const t = await backedUp({ flash: firmware('9999', '2025-01-01') });
    cautionOf(t.doc(), 'has no hex for model 9999');
  });

  it('not flashable', async () => {
    const m = { ...manifest, entries: manifest.entries.map((e) => (e.modelNumber === '0631' ? { ...e, verified: false } : e)) };
    const t = await backedUp({}, {}, {}, m);
    cautionOf(t.doc(), 'is not offered for browser flashing');
  });

  it('empty flash', async () => {
    const t = await backedUp({ flash: new Uint8Array(0x1000).fill(0xff) });
    cautionOf(t.doc(), 'The flash is empty');
  });

  it('not identified', async () => {
    const t = await backedUp({ flash: new Uint8Array(0x1000).fill(0x5a) });
    cautionOf(t.doc(), 'The firmware could not be identified');
  });

  it('other model confirmed', async () => {
    const t = await backedUp({});
    t.wf.select(t.wf.choices().find((e) => e.modelNumber !== '0631')!);
    t.wf.confirmOtherModel();
    cautionOf(t.doc(), 'Confirmed: flashing');
  });

  it('experimental MCU flash, with the tag inside the frame', async () => {
    const t = await backedUp({ mcu: 'attiny85', flash: firmware('0111', '2025-01-01') }, {}, { usbSupported: true });
    const f = cautionOf(t.doc(), 'has not yet been confirmed on real hardware');
    expect(f.querySelector('.tag')!.textContent).toBe('experimental');
  });

  it('settings never saved', async () => {
    const t = await backedUp({ mcu: 'avr32dd20', flash: hexOf(LUME) }, { catalog });
    cautionOf(t.doc(), 'No settings have been saved on this light yet');
  });

  it('match by default values', async () => {
    const layout = json<EepromLayout>(`releases/${manifest.tag}/${LUME.layout}`);
    const t = await backedUp({ mcu: 'avr32dd20', flash: vendorFlash(hexOf(LUME)), eeprom: savedEeprom(layout) }, { catalog });
    const f = cautionOf(t.doc(), 'matched by default values');
    expect(f.querySelector('.tag')!.textContent).toBe('experimental');
  });

  it('experimental settings write, visible with every explanation closed (page-text "Experimental write")', async () => {
    const isp = manifest.entries.find((e) => e.mcu === 'attiny1634' && e.layout)!;
    const layout = json<EepromLayout>(`releases/${manifest.tag}/${isp.layout}`);
    const t = await backedUp({ mcu: 'attiny1634', flash: hexOf(isp), eeprom: savedEeprom(layout) }, { catalog }, { usbSupported: true });
    const f = cautionOf(t.doc(), 'Writing settings on attiny1634');
    expect(f.textContent).toContain('Keep your backup.');
  });
});

describe('the wizard\'s text tiers (page-text "Text is sorted into four tiers")', () => {
  it('Connect step: the instruction and adapter keys visible, the adapter choice and udev rule in a [?]', () => {
    const t = setup({}, {}, { usbSupported: true, platform: 'Linux' });
    const d = t.doc();
    const udev = [...d.querySelectorAll('p')].find((p) => p.textContent!.includes('udev rule'))!;
    expect(udev.closest('.explain')).not.toBeNull();
    const adapters = [...d.querySelectorAll('p')].find((p) => p.textContent!.includes('UPDI lights (attiny1616, avr32dd20)'))!;
    expect(adapters.closest('.explain')).not.toBeNull();
    const instruction = [...d.querySelectorAll('p')].find((p) => p.textContent!.includes('Place the adapter on the programming pads'))!;
    expect(instruction.closest('.explain')).toBeNull();
    expect(instruction.querySelector('a[href="hardware.html"]')).not.toBeNull();
    expect(instruction.querySelector('.help-key')!.getAttribute('aria-controls')).toBe(udev.closest('.explain')!.id);
    expect(d.querySelector('[data-action="connect-usbasp"]')!.closest('.explain')).toBeNull();
    const tag = [...d.querySelectorAll('.tag')].find((x) => x.textContent === 'experimental')!;
    expect(tag.closest('.explain')).toBeNull();
    expect(d.body.textContent).not.toMatch(/battery/i);
  });

  it('Flash step: the reset as a caution, erase, reason and fuses in the step\'s [?]', async () => {
    const t = await backedUp({});
    const d = t.doc();
    const h = [...d.querySelectorAll('h3')].find((x) => x.textContent!.startsWith('Flash'))!;
    const key = h.querySelector('.help-key')!;
    const region = d.getElementById(key.getAttribute('aria-controls')!)!;
    expect(region.classList.contains('explain')).toBe(true);
    expect(region.textContent).toContain('chip erase');
    expect(region.textContent).toContain('not restored from the backup');
    expect(region.textContent).toContain('Fuses are not changed');
    const f = cautionOf(d, 'Settings are reset to the firmware\'s defaults.');
    expect(f.compareDocumentPosition(d.querySelector('[data-action="flash"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('no fault frame is ever inside a [?]', async () => {
    const t = await backedUp({ flash: new Uint8Array(0x1000).fill(0x5a) });
    t.wf.notify('Refused: this backup is of an attiny1616');
    const d = t.doc();
    expect(d.querySelectorAll('.notice.fault').length).toBeGreaterThan(0);
    expect(d.querySelectorAll('.explain .notice.fault, .explain .result.bad, .explain [role="alert"]')).toHaveLength(0);
  });
});

describe('settings editor (eeprom-editing "Setting help is behind its [?]")', () => {
  async function editor() {
    const layout = json<EepromLayout>(`releases/${manifest.tag}/${LUME.layout}`);
    return backedUp({ mcu: 'avr32dd20', flash: hexOf(LUME), eeprom: savedEeprom(layout) }, { catalog });
  }
  const visible = (el: Element) => !el.closest('.explain');
  const row = (d: Document, name: string) => [...d.querySelectorAll('.settings-table > tbody > tr')].find((r) => r.querySelector(`th [title="${name}"]`))!;

  it('compact: with the switch off no description, Anduril name or column list is shown', async () => {
    const t = await editor();
    const d = t.doc();
    const table = d.querySelector('.settings-table')!;
    expect(d.querySelector('.matrix-notes')).toBeNull();
    expect(d.querySelector('.setting-help')).toBeNull();
    for (const c of table.querySelectorAll('code')) expect(visible(c), c.textContent!).toBe(false);
    for (const r of table.querySelectorAll('.explain')) expect(r.className).toBe('explain');
    // a single-value row: label, [?], favourite mark and values
    const style = row(d, 'ramp_style');
    const th = style.querySelector('th')!;
    expect([...th.children].filter(visible).map((c) => c.className)).toEqual(['setting-label', 'help-key']);
    expect(th.querySelector('.help-key')!.getAttribute('aria-label')).toBe('about Ramp style');
    expect(th.querySelector('.help-key')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('Anduril name on hover: the label\'s tooltip is ramp_style; the [?] of "Ramp style" says what it does', async () => {
    const t = await editor();
    const th = row(t.doc(), 'ramp_style').querySelector('th')!;
    expect(th.querySelector('.setting-label')!.getAttribute('title')).toBe('ramp_style');
    const region = th.querySelector('.explain')!;
    expect(region.textContent).toBe('Whether holding the button ramps smoothly or in steps.');
    // short: also the key's tooltip
    expect(th.querySelector('.help-key')!.getAttribute('title')).toBe('Whether holding the button ramps smoothly or in steps.');
  });

  it('explanations switch on: every key is expanded', async () => {
    applyExplain('on');
    const t = await editor();
    const d = t.doc();
    const keys = [...d.querySelectorAll('#settings-details .help-key')];
    expect(keys.length).toBeGreaterThan(20);
    for (const k of keys) expect(k.getAttribute('aria-expanded')).toBe('true');
  });

  it('the editor intro is in a [?]; status lines stay visible', async () => {
    const t = await editor();
    const d = t.doc();
    const intro = [...d.querySelectorAll('#settings-details p')].find((p) => p.textContent!.includes('Each setting is shown by what it means'))!;
    expect(intro.closest('.explain')).not.toBeNull();
    const status = [...d.querySelectorAll('#settings-details p')].find((p) => p.textContent === 'Change a value to write it.')!;
    expect(visible(status)).toBe(true);
  });

  it('obvious explanations get no [?]: the ramp caption, floor and ceiling', async () => {
    const t = await editor();
    const d = t.doc();
    expect(d.querySelector('#matrix-ramps caption .help-key')).toBeNull();
    expect(d.querySelector('#matrix-ramps caption')!.textContent!.trim()).toBe('Per ramp');
    const heads = [...d.querySelectorAll('#matrix-ramps thead th')];
    for (const l of ['floor', 'ceiling']) expect(heads.find((x) => x.querySelector('.setting-label')?.textContent === l)!.querySelector('.help-key')).toBeNull();
  });

  it('no firmware name is shown inside an explanation', async () => {
    applyExplain('on');
    const d = (await editor()).doc();
    for (const r of d.querySelectorAll('#settings-details .explain')) expect(r.textContent).not.toMatch(/firmware name|[a-z]+_[a-z_]+/);
  });

  it('column explanation: the [?] of the steps column explains steps; the name ramp_stepss[…] is the header\'s tooltip', async () => {
    const t = await editor();
    const d = t.doc();
    const th = [...d.querySelectorAll('#matrix-ramps thead th')].find((x) => x.querySelector('.setting-label')?.textContent === 'steps')!;
    const region = th.querySelector('.explain')!;
    expect(region.textContent).toMatch(/smooth ramp/i);
    expect(region.textContent).toMatch(/stepped/i);
    expect(region.textContent).not.toContain('ramp_stepss');
    expect(th.querySelector('.setting-label')!.getAttribute('title')).toBe('ramp_stepss[…]');
    expect(th.querySelector('.help-key')!.getAttribute('aria-label')).toBe('about steps');
  });

  it('ramp axis: labelled in levels; "not brightness" in its [?]; ramps as hidden text', async () => {
    const t = await editor();
    const d = t.doc();
    const axis = d.querySelector('.ramp-axis')!;
    expect(axis.querySelector('p.hint')!.textContent).toBe('Ramp levels 1 to 150 of this build.');
    const head = [...d.querySelectorAll('tr.group th')].find((x) => x.textContent!.startsWith('Ramp'))!;
    const region = head.querySelector('.explain')!;
    expect(region.textContent).toContain('not brightness');
    expect(region.textContent).toContain('far less than half');
    const desc = d.getElementById('ramp-axis-desc')!;
    expect(desc.classList.contains('visually-hidden')).toBe(true);
    expect(desc.textContent).toMatch(/smooth ramp.*level \d+ to \d+/);
  });

  it('ramp axis: its [?] no longer says how to drag', async () => {
    const d = (await editor()).doc();
    const head = [...d.querySelectorAll('tr.group th')].find((x) => x.textContent!.startsWith('Ramp'))!;
    expect(head.querySelector('.explain')!.textContent).not.toMatch(/drag/i);
  });

  it('channel modes explained: the table\'s [?] names 3C and 9H while on (eeprom-editing "Channel modes explained")', async () => {
    const d = (await editor()).doc();
    const region = d.querySelector('#matrix-channels caption .explain')!;
    expect(region.textContent).toMatch(/While the light is on, 3C/);
    expect(region.textContent).toContain('9H opens a menu');
  });

  it('two kinds of aux LEDs: distinct headings, and each [?] says why both exist', () => {
    const rgb = MATRICES.find((m) => m.id === 'aux-rgb')!;
    const one = MATRICES.find((m) => m.id === 'aux1')!;
    expect([rgb.label, one.label]).toEqual(['RGB aux LEDs', 'Single-colour aux LED']);
    expect(rgb.help).toMatch(/single-colour aux LED/);
    expect(one.help).toMatch(/patterns only/);
    // rendered as aux blocks under their own headings, each with its [?] (aux-led-editor 2.7)
    const layout = json<EepromLayout>('releases/r2026-12-11/settings-combined.json');
    const current = valuesOf(layout, defaultsOf(layout));
    const box = document.createElement('div');
    box.innerHTML = settingsTable({ layout, current, inputs: current.map((f) => f.map(String)), mode: { kind: 'light', favourites: null } }).html;
    const heads = [...box.querySelectorAll('.aux-head')];
    expect(heads.map((h) => h.querySelector('.setting-label')!.textContent)).toEqual(['RGB aux LEDs', 'Single-colour aux LED']);
    expect(heads.every((h) => h.querySelector('.help-key'))).toBe(true);
    expect(box.querySelector('#aux-aux-rgb .explain')!.textContent).toContain(rgb.help);
    expect(box.querySelector('#aux-aux1 .explain')!.textContent).toContain(one.help);
    expect(box.querySelector('#matrix-aux-rgb, #matrix-aux1')).toBeNull();
  });

  it('tactical slots are holds, not clicks', () => {
    expect(SEMANTICS.tactical_levels.elements!.map((e) => e.label)).toEqual(['1H', '2H', '3H']);
    expect(SEMANTICS.tactical_levels.help).toContain('only while held');
  });

  it('an opened explanation stays open after another value is edited (page-text "Editing a setting")', async () => {
    const t = await editor();
    document.body.innerHTML = t.view.markup(t.wf.state);
    const { listenForHelpKeys } = await import('../src/ui/explain');
    listenForHelpKeys(document);
    const key = [...document.querySelectorAll<HTMLButtonElement>('.help-key')].find((k) => k.getAttribute('aria-label') === 'about Manual memory')!;
    key.click();
    const ceil = json<EepromLayout>(`releases/${manifest.tag}/${LUME.layout}`).fields.findIndex((f) => f.name === 'ramp_ceils');
    t.wf.editSetting(ceil, 0, '120');
    document.body.innerHTML = t.view.markup(t.wf.state);
    const again = [...document.querySelectorAll<HTMLButtonElement>('.help-key')].find((k) => k.getAttribute('aria-label') === 'about Manual memory')!;
    expect(again.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(again.getAttribute('aria-controls')!)!.className).toBe('explain is-open');
    document.body.innerHTML = '';
  });
});

describe('section intros (page-text "Section intro", quiet-explanations 6.1, 6.4)', () => {
  const page = new DOMParser().parseFromString(readFileSync(join(__dirname, '..', 'index.html'), 'utf8'), 'text/html');
  const sections: [string, string, string][] = [
    ['favourites', 'Favourite settings', 'Settings you want on every light'],
    ['backups', 'Backups in this browser', 'Every light whose backup this browser keeps'],
    ['catalog', 'All firmware in this release', 'Every hex file of the release'],
  ];

  it.each(sections)('%s: the intro is in a [?] of its heading, closed in the static markup', (id, heading, intro) => {
    const h = page.getElementById(id === 'catalog' ? 'cat-h' : `${id}-h`)!.closest('h2')!;
    expect(h.textContent).toContain(heading);
    const key = h.querySelector('.help-key')!;
    expect(key.getAttribute('aria-label')).toBe(`about ${heading}`);
    expect(key.getAttribute('aria-expanded')).toBe('false');
    expect(key.getAttribute('type')).toBe('button');
    const region = page.getElementById(key.getAttribute('aria-controls')!)!;
    expect(region.classList.contains('explain')).toBe(true);
    expect(region.textContent).toContain(intro);
    expect(h.nextElementSibling).toBe(region);
    // the section is named by the heading's text, not by the key
    const section = h.closest('section')!;
    expect(page.getElementById(section.getAttribute('aria-labelledby')!)!.textContent).toBe(heading);
    expect(page.getElementById(h.getAttribute('aria-labelledby')!)!.textContent).toBe(heading);
  });

  it('no intro paragraph is left outside a [?]', () => {
    for (const p of page.querySelectorAll('main section > p')) expect(p.className).not.toBe('muted');
  });

  it('section intros are too long for a tooltip', () => {
    for (const k of page.querySelectorAll('h2 .help-key')) expect(k.hasAttribute('title')).toBe(false);
  });

  it('catalog: the USBasp sentence is in the intro\'s [?], each ISP row still says it needs a USBasp', async () => {
    expect(page.getElementById('help-section-catalog')!.textContent).toContain('flashed through a USBasp (experimental)');
    const { CatalogView } = await import('../src/ui/catalog-view');
    const root = document.createElement('div');
    new CatalogView(root, { onFlash: () => {} }).setManifest(manifest);
    const needs = [...root.querySelectorAll('.status-detail')].filter((x) => x.textContent === 'Needs a USBasp.');
    expect(needs.length).toBeGreaterThan(0);
    for (const n of needs) expect(n.closest('.explain')).toBeNull();
    // no visible "N entries in <release>" line: the count is only announced to assistive technology
    const count = root.querySelector('#cat-count')!;
    expect(count.className).toBe('visually-hidden');
    expect(count.getAttribute('aria-live')).toBe('polite');
  });

  it('the inline head script shows the intros from the first paint when the switch is on', () => {
    const css = readFileSync(join(__dirname, '..', 'src/ui/styles.css'), 'utf8');
    expect(css).toMatch(/:root\[data-explain='on'\] \.explain, \.explain\.is-open \{ display: block; \}/);
    expect(css).toMatch(/\.explain \{ display: none; \}/);
  });
});

describe('UPDI on Android (add-android-updi-webusb 2.2, 2.3)', () => {
  it('the wizard names WebUSB on Android without it, and Web Serial elsewhere', () => {
    const android = setup({}, {}, { serialSupported: false, usbSupported: false, android: true }).doc().body.textContent!;
    expect(android).toMatch(/Flashing on Android needs a browser with WebUSB/);
    expect(android).not.toMatch(/Web Serial/);
    const desktop = setup({}, {}, { serialSupported: false, usbSupported: false }).doc().body.textContent!;
    expect(desktop).toMatch(/needs a browser with Web Serial/);
  });

  it('the hardware help explains the CH340 over USB OTG on Android', () => {
    const page = new DOMParser().parseFromString(readFileSync(join(__dirname, '..', 'hardware.html'), 'utf8'), 'text/html');
    const h = page.getElementById('android')!;
    expect(h.tagName).toBe('H3');
    let text = '';
    for (let n = h.nextElementSibling; n && !/^H[23]$/.test(n.tagName); n = n.nextElementSibling) text += n.textContent;
    const t = text.replace(/\s+/g, ' ');
    expect(t).toMatch(/Chrome/);
    expect(t).toMatch(/CH340/);
    expect(t).toMatch(/USB OTG/);
    expect(t).toMatch(/do not work on Android/);
    expect(t).toMatch(/lists only Bluetooth devices/);
    expect(t).toMatch(/as long as it stays plugged in/);
    expect(t).toMatch(/"Desktop site" off/);
    expect(page.querySelectorAll('a[href="#android"]').length).toBeGreaterThanOrEqual(2);
  });
});
