import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Workflow, type WorkflowDeps } from '../src/workflow/machine';
import { WizardView, settingEdit, type WizardOptions } from '../src/ui/wizard-view';
import { AdapterError } from '../src/workflow/programmer';
import { MemoryLibrary } from '../src/lib/library';
import { FakeProgrammer, type FakeOptions } from '../src/workflow/fake-programmer';
import { parseIntelHex } from '../src/lib/ihex';
import type { EepromLayout, ManifestEntry, ReleaseIndex, ReleaseManifest } from '../src/lib/manifest';
import type { CatalogSource } from '../src/lib/build-match';
import type { DisplayData } from '../src/ui/panel';
import { defaultsOf } from '../src/lib/settings';
import { levelX } from '../src/ui/ramp-axis';
import { unmatchedFlash, vendorFlash } from './helpers';
import { JSDOM } from 'jsdom';

const ROOT = join(__dirname, '..', 'public');
const manifest = JSON.parse(readFileSync(join(ROOT, 'releases/r2026-10-26/manifest.json'), 'utf8')) as ReleaseManifest;
const hexOf = (e: ManifestEntry) => parseIntelHex(readFileSync(join(ROOT, 'releases', manifest.tag, 'hex', e.file), 'utf8')).data;

function firmware(model: string, date: string): Uint8Array {
  const img = new Uint8Array(0x1000).fill(0x5a);
  img.set(new TextEncoder().encode(`${model}.${date}\0`), 0x80);
  return img;
}

/** A wizard on a stub root: only `markup()` is used, no DOM needed. */
function setup(opts: FakeOptions = {}, extra: Partial<WorkflowDeps> = {}) {
  const wf = new Workflow({
    programmer: async () => new FakeProgrammer({ flash: firmware('0631', '2025-01-01'), ...opts }),
    loadHex: async (e) => hexOf(e),
    ...extra,
  });
  wf.setManifest(manifest);
  const root = { addEventListener() {}, innerHTML: '', querySelector: () => null } as unknown as HTMLElement;
  const view = new WizardView(root, wf, { serialSupported: true, onError: () => {} });
  return { wf, view, out: () => view.markup(wf.state) };
}

describe('wizard frame: status line', () => {
  it('is absent before connecting; then shows the link, and after the backup the kept state, the ZIP state and both keys', async () => {
    const t = setup({}, { library: new MemoryLibrary() });
    expect(t.out()).not.toContain('status-line');
    await t.wf.connect();
    expect(t.out()).toContain('UPDI connected');
    expect(t.out()).not.toContain('data-action="download-backup"');
    await t.wf.backup();
    const out = t.out();
    expect(out).toContain('kept in this browser');
    expect(out).toContain('ZIP not saved');
    expect(out).toContain('data-action="download-backup"');
    expect(out).toMatch(/data-action="start-over"\s*>/);
    t.wf.markZipSaved();
    expect(t.out()).toContain('ZIP saved');
  });

  it('says the backup is not kept without a library, and has no disconnect link', async () => {
    const t = setup();
    await t.wf.connect();
    await t.wf.backup();
    expect(t.out()).toContain('not kept in this browser');
    expect(t.out()).not.toContain('disconnect');
  });

  it('shows only the link and start over when no light was found', async () => {
    const t = setup({ absent: true });
    await t.wf.connect();
    expect(t.wf.state.phase.name).toBe('no-device');
    expect(t.out()).toContain('no light found');
    expect(t.out()).toContain('data-action="start-over"');
  });
});

describe('wizard frame: notices', () => {
  it('renders a refusal as a fault with lamp and word, and information quietly', async () => {
    const t = setup({ mcu: 'avr32dd20', flash: firmware('0281', '2025-01-01') });
    await t.wf.connect();
    await t.wf.backup();
    await t.wf.restoreFile('x_attiny1616_20261206-210509_flash.hex', new TextEncoder().encode(':00000001FF\n'));
    const out = t.out();
    expect(out).toContain('class="notice fault" role="alert"');
    expect(out).toContain('<strong class="notice-word">refused</strong> the backup is for attiny1616, but the connected light has avr32dd20.');
    expect(out).toContain('class="lamp fault"');
    t.wf.notify('connect first', 'info');
    expect(t.out()).toContain('<p class="notice info" role="status">connect first</p>');
  });

  it('an error without "Refused:" is labelled "error"', () => {
    const t = setup();
    t.wf.notify('The serial port could not be opened.');
    expect(t.out()).toContain('<strong class="notice-word">error</strong> The serial port could not be opened.');
  });
});

describe('wizard frame: expected path only (task 3.1)', () => {
  it('in "ready" has no library block, the checksums are collapsed and the firmware choice is the focus anchor', async () => {
    const t = setup({}, { library: new MemoryLibrary() });
    await t.wf.connect();
    await t.wf.backup();
    const out = t.out();
    expect(out).not.toContain('library-title');
    expect(out).not.toContain('<table class="states">');
    expect(out).not.toContain('chip-name');
    const sums = out.slice(out.indexOf('<details class="sums">'));
    expect(sums).toContain('checksums of this backup');
    for (const sec of ['flash', 'eeprom', 'fuses', 'userrow']) expect(sums).toContain(t.wf.state.backup!.sections[sec as 'flash'].sha256);
    expect(out.slice(0, out.indexOf('<details class="sums">'))).not.toContain('SHA-256');
    expect(out).toMatch(/<section class="block" data-focus><h3>Firmware<\/h3>/);
  });
});

describe('wizard frame: start over', () => {
  it('asks for confirmation only when the backup would be lost', async () => {
    const t = setup(); // no library: the backup is not kept
    await t.wf.connect();
    await t.wf.backup();
    await (t.view as any).act('start-over');
    expect(t.wf.state.phase.name).toBe('ready');
    expect(t.out()).toContain('Starting over loses it');
    expect(t.out()).toContain('data-action="confirm-start-over"');
    t.wf.markZipSaved();
    expect(t.out()).not.toContain('Starting over loses it');
    await (t.view as any).act('start-over');
    expect(t.wf.state.phase.name).toBe('disconnected');
  });

  it('starts over at once when the backup is kept in this browser', async () => {
    const t = setup({}, { library: new MemoryLibrary() });
    await t.wf.connect();
    await t.wf.backup();
    await (t.view as any).act('start-over');
    expect(t.wf.state.phase.name).toBe('disconnected');
  });
});

describe('wizard: reconnect reopens the last adapter (reopen-last-adapter D3, D4)', () => {
  function choiceSetup(opts: FakeOptions = {}) {
    const choices: (string | undefined)[] = [];
    let offered: 'updi' | 'usbasp' | null = null;
    const wf = new Workflow({
      programmer: async (choice) => { choices.push(choice); offered = 'updi'; return new FakeProgrammer({ flash: firmware('0631', '2025-01-01'), ...opts }); },
      loadHex: async (e) => hexOf(e),
      library: new MemoryLibrary(),
    });
    wf.setManifest(manifest);
    const root = { addEventListener() {}, innerHTML: '', querySelector: () => null } as unknown as HTMLElement;
    const view = new WizardView(root, wf, { serialSupported: true, usbSupported: true, onError: () => {}, grantedAdapter: async () => offered });
    const act = (a: string) => (view as any).act(a) as Promise<void>;
    return { wf, view, choices, act, out: () => view.markup(wf.state) };
  }

  it('reconnects with "last" after the user picked the port in the chooser', async () => {
    const t = choiceSetup();
    await t.act('connect-updi');
    await t.wf.backup();
    await t.act('connect');
    expect(t.choices).toEqual(['updi', 'last']);
  });

  it('tries again with "last" after no light was found', async () => {
    const t = choiceSetup({ absent: true });
    await t.act('connect-updi');
    expect(t.wf.state.phase.name).toBe('no-device');
    expect(t.out()).toContain('data-action="connect"');
    await t.act('connect');
    expect(t.choices).toEqual(['updi', 'last']);
  });

  it('offers the adapter used before after start over, and connects only when pressed', async () => {
    const t = choiceSetup();
    await t.act('connect-updi');
    await t.wf.backup();
    await t.act('start-over');
    expect(t.wf.state.phase.name).toBe('disconnected');
    const out = t.out();
    expect(out).toMatch(/connect the UPDI adapter/);
    expect(out.indexOf('data-action="connect-auto"')).toBeLessThan(out.indexOf('data-action="connect-updi"'));
    expect(t.choices).toEqual(['updi']);
    await t.act('connect-auto');
    expect(t.choices).toEqual(['updi', 'last']);
  });
});

describe('wizard frame: the display carries model and build (display-dedupe)', () => {
  it('shows the release status on the display and names only the release on the flash key', async () => {
    const t = setup();
    await t.wf.connect();
    await t.wf.backup();
    const out = t.out();
    expect(out).toMatch(/<span class="up-arrow" aria-hidden="true"><\/span><span>r2026-10-26 available/);
    expect(out).toContain('build date 2025-01-01');
    expect(out).not.toMatch(/<dt>model<\/dt><dd>0631/);
    expect(out).not.toContain('installed build');
    expect(out).toMatch(/data-action="flash"[^>]*>flash r2026-10-26</);
    expect(out).toMatch(/id="other-model-details"\s*>/);
  });

  it('says "latest" and "again" when the light is up to date', async () => {
    const t = setup({ flash: firmware('0631', '2026-10-26') });
    await t.wf.connect();
    await t.wf.backup();
    expect(t.out()).toContain('latest');
    expect(t.out()).toMatch(/>flash r2026-10-26 again</);
  });

  it('says "age unknown" with an unlit lamp for a commit build and names the release (add-commit-version-string 3.2)', async () => {
    const t = setup({ flash: firmware('0631', '0.7b19a51') });
    await t.wf.connect();
    await t.wf.backup();
    const out = t.out();
    expect(out).toMatch(/<span class="lamp " aria-hidden="true"><\/span><span>commit 7b19a51, age unknown · r2026-10-26 available</);
    expect(out).not.toContain('latest');
    expect(out).not.toContain('up-arrow');
    expect(out).toMatch(/data-action="flash"[^>]*>flash r2026-10-26</);
  });

  it('names the commit in the installed-build sentence (add-commit-version-string 3.2)', async () => {
    const t = setup({ flash: firmware('9999', '0.7b19a51') });
    await t.wf.connect();
    await t.wf.backup();
    const out = t.out();
    expect(out).toContain('Installed: model <span class="num">9999</span>, commit 7b19a51.');
    expect(out).not.toContain('build 0.7b19a51');
  });

  it('names the model on the key and opens the choice for a different model', async () => {
    const t = setup();
    await t.wf.connect();
    await t.wf.backup();
    const other = t.wf.choices().find((e) => e.modelNumber !== '0631')!;
    t.wf.select(other);
    expect(t.out()).toContain(`flash ${other.modelNumber} ${other.name} (different model)`);
    expect(t.out()).toMatch(/id="other-model-details" open/);
  });
});

describe('wizard: adapter choice and ISP lights (add-isp-usbasp, tasks 5.2/5.3)', () => {
  function ispSetup(opts: FakeOptions, wizard: Partial<WizardOptions> = {}) {
    const wf = new Workflow({ programmer: async () => new FakeProgrammer(opts), loadHex: async (e) => hexOf(e), autoBackup: true });
    wf.setManifest(manifest);
    const root = { addEventListener() {}, innerHTML: '', querySelector: () => null } as unknown as HTMLElement;
    const view = new WizardView(root, wf, { serialSupported: true, usbSupported: true, platform: 'Windows', onError: () => {}, ...wizard });
    return { wf, view, out: () => view.markup(wf.state) };
  }

  it('offers both adapter keys, the USBasp one experimental with the Windows driver note', () => {
    const out = ispSetup({ mcu: 'attiny85' }).out();
    expect(out).toContain('data-action="connect-updi"');
    expect(out).toContain('data-action="connect-usbasp"');
    expect(out).toContain('UPDI adapter (serial)');
    expect(out).toContain('USBasp (ISP)');
    expect(out).toContain('experimental');
    expect(out).toMatch(/WinUSB driver.*Zadig/);
    expect(out).toContain('USBasp: backs up, flashes and verifies ISP lights');
  });

  it('gives the Linux udev rule on Linux', () => {
    expect(ispSetup({ mcu: 'attiny85' }, { platform: 'Linux' }).out()).toContain('udev rule');
  });

  it('says that ISP lights need WebUSB in a browser without it, and keeps the UPDI key', () => {
    const out = ispSetup({ mcu: 'attiny85' }, { usbSupported: false }).out();
    expect(out).toContain('data-action="connect-updi"');
    expect(out).not.toContain('data-action="connect-usbasp"');
    expect(out).toContain('ISP lights need a browser with WebUSB');
  });

  it('offers one key for a single granted adapter, and the others below', async () => {
    const t = ispSetup({ mcu: 'attiny85' }, { grantedAdapter: async () => 'usbasp' });
    await t.view.refreshGranted();
    const out = t.out();
    expect(out).toContain('data-action="connect-auto"');
    expect(out).toContain('connect the USBasp');
    expect(out).toContain('data-action="connect-updi"');
  });

  it('shows the driver note again after the USBasp chooser was closed', async () => {
    const wf = new Workflow({
      programmer: async () => { throw new AdapterError('No USBasp was chosen. On Windows the USBasp needs the WinUSB driver', 'info'); },
      loadHex: async () => new Uint8Array(0),
    });
    await wf.connect('usbasp');
    expect(wf.state.phase.name).toBe('disconnected');
    expect(wf.state.notice).toEqual({ level: 'info', text: 'No USBasp was chosen. On Windows the USBasp needs the WinUSB driver' });
  });

  it('reads "USBasp connected", backup not kept (no serial or model number) when the flash has no model', async () => {
    const t = ispSetup({ mcu: 'attiny85', flash: new Uint8Array(0x2000).fill(0x11) });
    await t.wf.connect();
    expect(t.out()).toContain('not kept in this browser (no serial or model number)');
  });

  it('reads "kept in this browser by model" with a library', async () => {
    const wf = new Workflow({ programmer: async () => new FakeProgrammer({ mcu: 'attiny1634', flash: firmware('0113', '2021-12-13') }), loadHex: async (e) => hexOf(e), autoBackup: true, library: new MemoryLibrary() });
    wf.setManifest(manifest);
    const root = { addEventListener() {}, innerHTML: '', querySelector: () => null } as unknown as HTMLElement;
    const view = new WizardView(root, wf, { serialSupported: true, usbSupported: true, platform: 'Windows', onError: () => {} });
    await wf.connect();
    const out = view.markup(wf.state);
    expect(out).toContain('kept in this browser by model');
    expect(out).toContain('backups of this model');
  });

  it('reads "USBasp connected" and offers flash and restore for an identified ISP light, without the avrdude offer', async () => {
    const t = ispSetup({ mcu: 'attiny85', flash: firmware('0111', '2025-01-01') });
    await t.wf.connect();
    const out = t.out();
    expect(out).toContain('USBasp connected');
    expect(out).toContain('0111 hank-emisar-d4');
    expect(out).toMatch(/data-action="flash"(?![^>]*disabled)/);
    expect(out).toContain('restore-details');
    expect(out).toContain('Flashing attiny85 with this page has not yet been confirmed on real hardware');
    expect(out).not.toContain('avrdude -c usbasp');
    expect(out).not.toContain('not possible yet');
  });

  it('asks before restoring a file on an ISP light, naming the file instead of an unknown serial', async () => {
    const t = ispSetup({ mcu: 'attiny85', flash: firmware('0111', '2025-01-01') });
    await t.wf.connect();
    const hexName = '0111_attiny85_20261211-070000_flash.hex';
    await t.wf.restoreFile(hexName, new TextEncoder().encode(':00000001FF\n'));
    const out = t.out();
    expect(out).toContain(`Restore the file ${hexName}?`);
    expect(out).toContain('cannot tell whether the backup was taken from it');
    expect(out).toContain('data-action="confirm-restore"');
    expect(out).not.toContain('unknown serial number');
  });

  it('after an interrupted ISP write: reconnect advice, and the model group keeps the earlier backup', async () => {
    const fake = new FakeProgrammer({ mcu: 'attiny1634', flash: firmware('0273', '2024-04-20') });
    const wf = new Workflow({ programmer: async () => fake, loadHex: async (e) => hexOf(e), autoBackup: true, library: new MemoryLibrary() });
    wf.setManifest(manifest);
    const root = { addEventListener() {}, innerHTML: '', querySelector: () => null } as unknown as HTMLElement;
    const view = new WizardView(root, wf, { serialSupported: true, usbSupported: true, platform: 'Windows', onError: () => {} });
    await wf.connect();
    fake.failWriteAfter = 3;
    await wf.flash();
    const out = view.markup(wf.state);
    expect(out).toContain('Flashing was interrupted');
    expect(out).toContain('the page reads a new backup of it');
    expect(out).toContain('stays in this browser with the backups of model 0273; after reconnecting, the page lists them');
    expect(out).not.toContain('over UPDI');
  });

  it('after a reconnect and a second failed ISP write: "restore backup from before the write"', async () => {
    const fake = new FakeProgrammer({ mcu: 'attiny1634', flash: firmware('0273', '2024-04-20') });
    const wf = new Workflow({ programmer: async () => fake, loadHex: async (e) => hexOf(e), autoBackup: true, library: new MemoryLibrary() });
    wf.setManifest(manifest);
    const view = new WizardView({ addEventListener() {}, innerHTML: '', querySelector: () => null } as unknown as HTMLElement, wf, { serialSupported: true, usbSupported: true, onError: () => {} });
    await wf.connect();
    fake.failWriteAfter = 100;
    await wf.flash();
    expect(view.markup(wf.state)).toMatch(/>restore backup</);
    await wf.connect();
    fake.corruptWrites = true;
    await wf.flash();
    const out = view.markup(wf.state);
    expect(out).toContain('restore backup from before the write');
  });

  it('after an interrupted ISP write without a kept backup: offers the ZIP', async () => {
    const fake = new FakeProgrammer({ mcu: 'attiny85', flash: firmware('0111', '2025-01-01') });
    const wf = new Workflow({ programmer: async () => fake, loadHex: async (e) => hexOf(e), autoBackup: true });
    wf.setManifest(manifest);
    const view = new WizardView({ addEventListener() {}, innerHTML: '', querySelector: () => null } as unknown as HTMLElement, wf, { serialSupported: true, usbSupported: true, onError: () => {} });
    await wf.connect();
    fake.failWriteAfter = 0;
    await wf.flash();
    const out = view.markup(wf.state);
    expect(out).toContain('is not kept in this browser');
    expect(out).toContain('data-action="download-backup"');
  });

  it('lists ISP causes when the target does not answer', async () => {
    const t = ispSetup({ mcu: 'attiny1634', absent: true });
    await t.wf.connect();
    const out = t.out();
    expect(out).toContain('press the adapter on and try again');
    expect(out).toContain('The battery is still in');
    expect(out).not.toContain('series resistor');
  });

  it('reports a locked ISP light with the erase key and the decline key', async () => {
    const t = ispSetup({ mcu: 'attiny85', locked: true });
    await t.wf.connect();
    const out = t.out();
    expect(out).toContain('no backup can be made');
    expect(out).toContain('data-action="erase-locked"');
    expect(out).toContain('data-action="decline-erase"');
    expect(out).not.toContain('NVM P:');
    expect(out).not.toContain('cannot unlock');
  });
});

describe('wizard frame: settings of this light (add-eeprom-editor 5.1-5.3)', () => {
  const json = <T>(p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8')) as T;
  const catalog: CatalogSource = {
    index: async () => json<ReleaseIndex>('releases.json'),
    layoutIndex: async () => ({ schema: 1, releases: [] }),
    manifest: async (p) => json<ReleaseManifest>(p),
    hexImage: async (e, m) => parseIntelHex(readFileSync(join(ROOT, 'releases', m.tag, 'hex', e.file), 'utf8')).data,
    layout: async (m, p) => json<EepromLayout>(`releases/${m.tag}/${p}`),
  };
  const LUME = manifest.entries.find((e) => e.name === 'hank-lume-x1')!;
  const layout = json<EepromLayout>(`releases/${manifest.tag}/${LUME.layout}`);
  const ceil = layout.fields.findIndex((f) => f.name === 'ramp_ceils');
  const saved = () => {
    const e = new Uint8Array(256).fill(0xff);
    e[0] = 0xa5;
    e.set(defaultsOf(layout), 1);
    return e;
  };
  async function light(opts: FakeOptions, extra: Partial<WorkflowDeps> = {}) {
    const t = setup({ mcu: 'avr32dd20', ...opts }, { catalog, ...extra });
    await t.wf.connect();
    await t.wf.backup();
    return t;
  }

  it('shows the fields of a matched light with their saved values, collapsed, naming entry and release', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    const out = t.out();
    expect(out).toMatch(/<details class="block" id="settings-details"\s*>\s*<summary>Settings of this light<\/summary>/);
    expect(out).toContain(`Firmware <strong>${LUME.modelNumber} hank-lume-x1</strong> from release r2026-10-26`);
    expect(out).toMatch(new RegExp(`<input type="text" inputmode="numeric" id="setting-${ceil}-0"[^>]*value="130"[^>]*aria-label="Ceiling, smooth ramp"`));
    expect(out).toContain('<td title="ramp_ceils[0]">');
    expect(out).toContain('<span class="setting-label" title="ramp_ceils[…]">ceiling</span>');
    expect(out).toContain(`id="setting-${ceil}-2"`);
    expect(out).not.toContain('No settings have been saved');
    expect(out).toMatch(/data-action="review-settings"[^>]*disabled/);
    // the settings come after the update step
    expect(out.indexOf('id="flash-step-h"')).toBeGreaterThan(0);
    expect(out.indexOf('id="flash-step-h"')).toBeLessThan(out.indexOf('settings-details'));
  });

  it('says the light runs on its defaults when the marker is missing', async () => {
    const t = await light({ flash: hexOf(LUME) });
    expect(t.out()).toContain('No settings have been saved on this light yet: it runs on the defaults of its firmware');
  });

  it('marks an out-of-range value invalid and blocks the review', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    t.wf.editSetting(ceil, 0, '160');
    const out = t.out();
    expect(out).toContain(`aria-invalid="true" aria-describedby="setting-${ceil}-0-err"`);
    expect(out).toContain(`<span class="field-error" id="setting-${ceil}-0-err">1 to 150</span>`);
    expect(out).toContain('Correct the marked values first.');
    expect(out).toMatch(/data-action="review-settings"[^>]*disabled/);
  });

  it('lists the changes for confirmation, then shows progress and the verified result', async () => {
    let release!: () => void;
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    t.wf.editSetting(ceil, 0, '120');
    expect(t.out()).toMatch(/<td title="ramp_ceils\[0\]" class="changed"><input[^>]*id="setting-\d+-0"[^>]*value="120"/);
    expect(t.out()).toContain('<span class="hint was">was level 130</span>');
    expect(t.out()).toContain('review 1 change');
    t.wf.reviewSettings();
    const confirm = t.out();
    expect(confirm).toMatch(/<details class="block" id="settings-details"\s*open/);
    expect(confirm).toContain('Write 1 change to the light?');
    expect(confirm).toContain('<li>Ceiling, smooth ramp <code>ramp_ceils[0]</code>: level 130 → level 120</li>');
    expect(confirm).toContain('data-action="write-settings"');
    expect(confirm).toContain('data-action="cancel-settings"');
    // hold the read-back to see the writing phase
    const prog = (t.wf as unknown as { prog: FakeProgrammer }).prog;
    const readSection = prog.readSection.bind(prog);
    prog.readSection = async (...a) => { await new Promise<void>((r) => { release = r; }); return readSection(...a); };
    const done = t.wf.writeSettings();
    await new Promise((r) => setTimeout(r, 0));
    expect(t.out()).toContain('Writing settings…');
    expect(t.out()).toContain('Reading the EEPROM back to compare');
    release();
    await done;
    const out = t.out();
    expect(out).toContain('Settings written and verified (1 change)');
    // the written value is the light's value now: the cell shows it, unchanged
    expect(cellOf(out, 'ramp_ceils[0]')).toMatch(/^<td title="ramp_ceils\[0\]"><input[^>]*value="120"/);
  });

  it('names the first differing field after a failed verify and points to the backup', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    (t.wf as unknown as { prog: FakeProgrammer }).prog.corruptEepromWrites = true;
    t.wf.editSetting(ceil, 0, '120');
    t.wf.reviewSettings();
    await t.wf.writeSettings();
    const out = t.out();
    expect(out).toContain('Settings write failed');
    expect(out).toContain('first at ramp_ceils[0]');
    expect(out).toContain('backup taken before');
    expect(out).toContain('<strong>The backup from before the write is not kept in this browser.</strong>');
    // the backup is not safe yet: "save ZIP" is primary, the retry and reconnect keys plain
    expect(out).toContain('<button type="button" class="primary" data-action="download-backup"');
    expect(out).toContain('<button type="button" class="" data-action="retry-settings" >retry write</button>');
    expect(out).toContain('<button type="button" class="" data-action="connect" >reconnect</button>');
    expect(out.replace(/\s+/g, ' ')).toContain('Your changes are kept. &quot;Retry write&quot; writes again on this connection what still differs, without another review.');
    expect(out.replace(/\s+/g, ' ')).toContain('"Reconnect" reads a new backup and puts your changes back in the editor, to review them first.');
    expect(out).not.toContain('settings-details');
  });

  it('retries a write whose read-back differed in one press, on the same connection', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() }, { library: new MemoryLibrary() });
    const prog = (t.wf as unknown as { prog: FakeProgrammer }).prog;
    prog.corruptEepromWrites = true;
    t.wf.editSetting(ceil, 0, '120');
    t.wf.reviewSettings();
    await t.wf.writeSettings();
    expect(t.out()).toContain('<button type="button" class="primary" data-action="retry-settings" >retry write</button>');
    prog.corruptEepromWrites = false;
    await (t.view as any).act('retry-settings');
    expect(t.wf.state.phase.name).toBe('ready');
    expect(prog.log.filter((l) => l === 'connect')).toHaveLength(1);
    expect(t.out()).toContain('Settings written and verified (1 change)');
  });

  it('reports an interrupted write as a lost link, and the kept backup when it is in the library', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() }, { library: new MemoryLibrary() });
    (t.wf as unknown as { prog: FakeProgrammer }).prog.failEepromWriteAfter = 0;
    t.wf.editSetting(ceil, 0, '120');
    t.wf.reviewSettings();
    await t.wf.writeSettings();
    const out = t.out();
    expect(out).toContain('Writing settings was interrupted');
    expect(out).toContain('connection lost');
    expect(out).toContain('The backup from before the write stays in this browser.');
    expect(out.replace(/\s+/g, ' ')).toContain('Your changes are kept. &quot;Retry write&quot; reconnects the same light, reads a new backup and writes what is still missing, without another review.');
    expect(out).toContain('<button type="button" class="primary" data-action="retry-settings" >retry write</button>');
    expect(out).toContain('<button type="button" class="" data-action="connect" >reconnect</button>');
    expect(out).not.toContain('class="primary" data-action="download-backup"');
    // one press: reconnect, back up, write and verify, without the change list
    await (t.view as any).act('retry-settings');
    expect(t.wf.state.phase.name).toBe('ready');
    const after = t.out();
    expect(after).toContain('Settings written and verified (1 change)');
    expect(after).not.toContain('class="confirm"');
  });

  it('says when no light answered on a retry, and keeps the retry key', async () => {
    const h = { absent: false };
    const t = setup({ mcu: 'avr32dd20' }, {
      catalog, library: new MemoryLibrary(),
      programmer: async () => new FakeProgrammer({ mcu: 'avr32dd20', flash: hexOf(LUME), eeprom: saved(), absent: h.absent }),
    });
    await t.wf.connect();
    await t.wf.backup();
    (t.wf as unknown as { prog: FakeProgrammer }).prog.failEepromWriteAfter = 0;
    t.wf.editSetting(ceil, 0, '120');
    t.wf.reviewSettings();
    await t.wf.writeSettings();
    h.absent = true;
    await (t.view as any).act('retry-settings');
    const out = t.out();
    expect(out).toContain('Writing settings was interrupted');
    expect(out).toMatch(/<p><strong>No light answered on the adapter \(.+\)\. Check the contact and press &quot;retry write&quot; again\.<\/strong><\/p>/);
    expect(out).toContain('data-action="retry-settings"');
    h.absent = false;
    await (t.view as any).act('retry-settings');
    expect(t.wf.state.phase.name).toBe('ready');
    expect(t.out()).toContain('Settings written and verified (1 change)');
  });

  it('shows an unknown build read-only with the reason, the issue link and the EEPROM dump', async () => {
    const flash = unmatchedFlash(hexOf(LUME));
    const t = await light({ flash, eeprom: saved() });
    const out = t.out();
    expect(out).toContain('cannot be edited here: the page does not know its firmware build');
    expect(out).toContain('not byte for byte one of the release hex files');
    expect(out).toMatch(/<a href="https:\/\/github\.com\/zeroflow\/anduril-webflasher\/issues\/new\?[^"]+" target="_blank" rel="noopener">Report this build on GitHub<\/a>/);
    expect(out).toContain('<pre class="eeprom-dump num">0000: A5 ');
    expect(out).not.toContain('<input type="text" inputmode="numeric"');
  });

  it('shows no settings for an empty or a locked light', async () => {
    const empty = await light({ flash: new Uint8Array(0x1000).fill(0xff) });
    expect(empty.out()).not.toContain('Settings of this light');
    const locked = setup({ mcu: 'avr32dd20', locked: true }, { catalog });
    await locked.wf.connect();
    expect(locked.out()).not.toContain('Settings of this light');
    expect(locked.out()).not.toContain('issues/new');
  });

  // ---- settings by meaning (add-settings-semantics 5.1-5.3) ----
  const off = (name: string) => layout.fields.find((f) => f.name === name)!.offset;
  const fieldIx = (name: string) => layout.fields.findIndex((f) => f.name === name);
  const savedWith = (tweak: (struct: Uint8Array) => void) => {
    const e = saved();
    const s = e.subarray(1, 1 + layout.size);
    tweak(s);
    return e;
  };
  const rowOf = (out: string, name: string) => {
    const at = Math.max(out.indexOf(`<span class="setting-label" title="${name}">`), out.indexOf(`<code class="setting-label">${name}</code>`));
    expect(at, name).toBeGreaterThan(0);
    return out.slice(out.lastIndexOf('<tr', at), out.indexOf('</tr>', at));
  };
  /** The matrix cell of `needle` (an Anduril name, its title, or an id of its control). */
  const cellOf = (out: string, needle: string) => {
    const at = out.indexOf(needle.startsWith('setting-') ? `id="${needle}"` : `<td title="${needle}"`);
    expect(at, needle).toBeGreaterThan(0);
    return out.slice(out.lastIndexOf('<td', at + 3), out.indexOf('</td>', at) + 5);
  };
  const matrixOf = (out: string, id: string) => {
    const at = out.indexOf(`<table class="matrix" id="matrix-${id}">`);
    expect(at, id).toBeGreaterThan(0);
    return out.slice(at, out.indexOf('</table>', at) + 8);
  };

  /** The aux blocks of matrix `id`. */
  const auxOf = (out: string, id: string) => {
    const at = out.indexOf(`<div class="aux" id="aux-${id}">`);
    expect(at, id).toBeGreaterThan(0);
    return out.slice(at, out.indexOf('</td></tr>', at));
  };
  /** One part (pattern or colour) of a block: its fieldset and the "was" note after it. */
  const partOf = (out: string, id: string, row: string, what: 'pattern' | 'colour') => {
    const block = auxOf(out, id);
    const at = block.indexOf(`<legend class="visually-hidden">${id === 'aux-rgb' ? 'RGB aux LEDs' : 'Single-colour aux LED'}, ${row}, ${what}</legend>`);
    expect(at, `${row} ${what}`).toBeGreaterThan(0);
    const from = block.lastIndexOf('<fieldset', at);
    const end = block.indexOf('</fieldset>', at) + 11;
    const was = /^<span class="hint was">[^<]*<\/span>/.exec(block.slice(end));
    return block.slice(from, end) + (was ? was[0] : '');
  };

  it('shows groups in table order, each a tbody with a heading row', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    const out = t.out();
    const heads = [...out.matchAll(/<tbody><tr class="group"><th scope="colgroup" colspan="3">([^<]+)<(?:\/th|button)/g)].map((m) => m[1]);
    expect(heads).toEqual(['Ramp', 'Simple UI', 'Thermal', 'Voltage', 'Aux LEDs', 'Channels', 'Strobes and blinkies', 'Lockout', 'Tactical mode']);
    const at = (n: string) => Math.max(out.indexOf(`title="${n}">`), out.indexOf(`<td title="${n}"`));
    // matrices first in their group, then the rows
    expect(at('ramp_floors[0]')).toBeLessThan(at('ramp_style'));
    expect(at('ramp_ceils[0]')).toBeLessThan(at('ramp_floors[1]'));
    expect(at('ramp_style')).toBeLessThan(at('simple_ui_active'));
    expect(rowOf(out, 'ramp_style')).toContain('<p>Whether holding the button ramps smoothly or in steps.</p>');
    expect(out).toContain('Each setting is shown by what it means in this build');
    expect(out).not.toContain('only checked against their type');
  });

  it('shows a field without meaning with its raw value and a type-range input', async () => {
    const renamed: EepromLayout = { ...layout, fields: layout.fields.map((f) => (f.name === 'beacon_seconds' ? { ...f, name: 'fancy_new_setting' } : f)) };
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('beacon_seconds')] = 7; }) },
      { catalog: { ...catalog, layout: async () => renamed } });
    const out = t.out();
    expect(out).toContain('<tbody><tr class="group"><th scope="colgroup" colspan="3">Other</th></tr>');
    const row = rowOf(out, 'fancy_new_setting');
    // its Anduril name is its visible label, without a [?] (no help)
    expect(row).toMatch(/<code class="setting-label">fancy_new_setting<\/code>/);
    expect(row).not.toContain('help-key');
    expect(row).toContain('<td>7</td>');
    expect(row).toMatch(/<input type="text"[^>]*value="7"/);
    t.wf.editSetting(fieldIx('beacon_seconds'), 0, '300');
    expect(rowOf(t.out(), 'fancy_new_setting')).toContain('>0 to 255</span>');
  });

  it('renders one control per kind', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    const out = t.out();
    const id = (n: string, i = 0) => `setting-${fieldIx(n)}-${i}`;
    // level: number input with "of N"
    expect(cellOf(out, 'ramp_ceils[0]')).toMatch(new RegExp(`<input type="text" inputmode="numeric" id="${id('ramp_ceils')}"[^>]*value="130"[^>]*>\\s*<span class="hint">of 150</span>`));
    // fixed choice of up to four: segments (setting-segments 3.1)
    expect(rowOf(out, 'ramp_style')).toMatch(new RegExp(`<input type="radio"[^>]*id="${id('ramp_style')}-seg-1"[^>]*data-control="set" value="1"`));
    expect(rowOf(out, 'ramp_style')).toContain('<span class="seg-name">stepped</span>');
    // build choice: a select of the build's channel modes; in the strobe matrix one row per strobe mode of the build
    expect(rowOf(out, 'blink_channel')).toContain('>HSV</option>');
    expect(cellOf(out, 'strobe_channels[2]')).toMatch(/<select id="setting-\d+-2"[^>]*data-control="set"[^>]*>.*>HSV<\/option>/s);
    const strobes = matrixOf(out, 'strobes');
    expect(strobes).toContain('<th scope="row">police colour strobe</th>');
    expect(strobes).toContain('<th scope="row">lightning storm</th>');
    expect(strobes).toMatch(new RegExp(`<input type="radio" name="${id('strobe_type')}" id="${id('strobe_type')}-opt-2"[^>]*data-control="set" value="2"`));
    // packed aux: a radio per pattern and colour (aux-led-editor 2.2)
    expect(out).toMatch(new RegExp(`<input type="radio"[^>]*id="${id('auxrgb_off_mode')}-hi-1" data-field="${fieldIx('auxrgb_off_mode')}" data-element="0" data-control="hi" value="1" checked`));
    expect(out).toMatch(new RegExp(`<input type="radio"[^>]*id="${id('auxrgb_off_mode')}-lo-8" data-field="${fieldIx('auxrgb_off_mode')}" data-element="0" data-control="lo" value="8" checked`));
    // channel modes: a checkbox per row of the build's channel modes
    const ch = matrixOf(out, 'channels');
    expect(ch).toContain('<th scope="row">HSV</th>');
    expect(ch).toMatch(new RegExp(`<input type="checkbox" id="${id('channel_modes_enabled')}-bit-1"[^>]*data-control="bit" data-bit="1" aria-label="HSV, in rotation"`));
    // tactical: kind select plus level input for a level, no input for a strobe
    const tac = (i: number) => rowOf(out, `tactical_levels[${i}]`);
    expect(tac(0)).toMatch(/data-control="tactical"[^>]*>\s*<option value="level" selected>level<\/option>/);
    expect(tac(0)).toContain(`id="${id('tactical_levels', 0)}"`);
    expect(tac(2)).not.toContain(`id="${id('tactical_levels', 2)}"`);
    expect(tac(2)).toMatch(/<option value="152" selected>tactical strobe<\/option>/);
    expect(tac(2)).toMatch(/<option value="153" >police colour strobe<\/option>/);
    // number with unit, number with converted display
    expect(rowOf(out, 'therm_ceil')).toMatch(/<td>50 °C<\/td>/);
    expect(rowOf(out, 'therm_ceil')).toContain('<span class="hint">°C</span>');
    expect(rowOf(out, 'voltage_correction')).toContain('<span class="hint">= +0.00 V</span>');
  });

  it('shows an unnamed value as a chosen extra text choice and keeps it', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('auxrgb_off_mode')] = 15; }) });
    const lo = `setting-${fieldIx('auxrgb_off_mode')}-0-lo`;
    const colours = (out: string) => partOf(out, 'aux-rgb', 'while off', 'colour');
    expect(colours(t.out())).toMatch(new RegExp(`^<fieldset class="aux-choices aux-colours aux-dim"><legend[^>]*>[^<]*</legend><label class="aux-text"><input type="radio"[^>]*id="${lo}-15"[^>]*value="15" checked><span class="aux-name">15 \\(not named by this build\\)</span></label>`));
    t.wf.editSettingControl(fieldIx('auxrgb_off_mode'), 0, { hi: 1 });
    const out = t.out();
    expect(partOf(out, 'aux-rgb', 'while off', 'pattern')).toMatch(/^<fieldset class="aux-choices aux-patterns changed">.*<\/fieldset><span class="hint was">was off<\/span>$/s);
    // the colour is unchanged and no longer dimmed
    expect(colours(out)).toMatch(/^<fieldset class="aux-choices aux-colours">/);
    expect(colours(out)).toMatch(new RegExp(`id="${lo}-15"[^>]*value="15" checked>`));
    t.wf.reviewSettings();
    expect(t.out()).toContain('<li>RGB aux LEDs while off <code>auxrgb_off_mode</code>: off → low, 15 (not named by this build)</li>');
  });

  // ---- aux LEDs (aux-led-editor 2.2-2.5) ----
  const radios = (out: string, name: string) => {
    const d = new JSDOM(out).window.document;
    return [...d.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${name}"]`)];
  };
  const auxName = (n: string, part: 'hi' | 'lo', l = layout) => `light-aux-${l.fields.findIndex((f) => f.name === n)}-0-${part}`;
  const labelOf = (i: HTMLInputElement) => i.closest('label')!.textContent!.trim();

  it('edits the RGB aux LEDs with pattern segments and colour lamps instead of selects', async () => {
    // low (1) + voltage (9)
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('auxrgb_off_mode')] = 0x19; }) });
    const out = t.out();
    const block = auxOf(out, 'aux-rgb');
    expect(block).not.toContain('<select');
    expect(block).toContain('<span class="setting-label" title="auxrgb_off_mode">while off</span>');
    expect(block).toContain('<span class="setting-label" title="auxrgb_lockout_mode">in lockout</span>');
    const hi = radios(out, auxName('auxrgb_off_mode', 'hi'));
    const lo = radios(out, auxName('auxrgb_off_mode', 'lo'));
    expect(hi.map(labelOf)).toEqual(['off', 'low', 'high', 'blinking', 'blinking 2', 'blinking 3']);
    expect(hi.filter((x) => x.checked).map(labelOf)).toEqual(['low']);
    expect(lo.filter((x) => x.checked).map(labelOf)).toEqual(['voltage']);
    // a sketch per known pattern: blinking has 19 bars
    expect(hi[3].closest('label')!.querySelectorAll('svg rect')).toHaveLength(19);
    expect(hi[1].closest('label')!.querySelectorAll('svg rect')).toHaveLength(1);
    // a lamp per colour, filled with the LED colour
    expect(lo[0].closest('label')!.querySelector('.lamp')!.getAttribute('style')).toBe('background: var(--led-red)');
    // a radio sends the edit the select did
    const blinking = hi[3];
    expect(settingEdit(blinking)).toEqual({ hi: 3 });
    expect(settingEdit(lo.find((x) => labelOf(x) === 'blue')!)).toEqual({ lo: 4 });
    t.wf.editSettingControl(Number(blinking.dataset.field), Number(blinking.dataset.element), settingEdit(blinking)!);
    t.wf.reviewSettings();
    expect(t.out()).toContain('<li>RGB aux LEDs while off <code>auxrgb_off_mode</code>: low, voltage → blinking, voltage</li>');
  });

  it('keeps one radio group per part and editor', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    const d = new JSDOM(t.out()).window.document;
    const names = new Set([...d.querySelectorAll<HTMLInputElement>('.aux input[type="radio"]')].map((x) => x.name));
    expect([...names].sort()).toEqual([auxName('auxrgb_lockout_mode', 'hi'), auxName('auxrgb_lockout_mode', 'lo'), auxName('auxrgb_off_mode', 'hi'), auxName('auxrgb_off_mode', 'lo')].sort());
  });

  it('shows a stored voltage again as voltage, offers no voltage again and leaves the byte', async () => {
    // blinking (3) + voltage again (10)
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('auxrgb_lockout_mode')] = 0x3a; }) });
    const lo = radios(t.out(), auxName('auxrgb_lockout_mode', 'lo'));
    expect(lo.map(labelOf)).not.toContain('voltage (again)');
    expect(lo.map(labelOf)).not.toContain('10 (not named by this build)');
    expect(lo.filter((x) => x.checked).map(labelOf)).toEqual(['voltage']);
    // an unrelated edit: the confirmation lists only it
    t.wf.editSetting(ceil, 0, '120');
    t.wf.reviewSettings();
    expect(t.out()).not.toContain('auxrgb_lockout_mode</code>');
    expect(t.out()).toContain('Write 1 change to the light?');
  });

  it('lists a changed aux colour in the confirmation', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    t.wf.editSettingControl(fieldIx('auxrgb_lockout_mode'), 0, { lo: 4 });
    expect(partOf(t.out(), 'aux-rgb', 'in lockout', 'colour')).toMatch(/^<fieldset class="aux-choices aux-colours changed">.*<span class="hint was">was blinking, voltage<\/span>$/s);
    t.wf.reviewSettings();
    expect(t.out()).toContain('<li>RGB aux LEDs in lockout <code>auxrgb_lockout_mode</code>: blinking, voltage → blinking, blue</li>');
  });

  const otherLight = (l: EepromLayout) => {
    const e = new Uint8Array(512).fill(0xff);
    e[0] = 0xa5;
    e.set(defaultsOf(l), 1);
    return light({ flash: hexOf(LUME), eeprom: e }, { catalog: { ...catalog, layout: async () => l } });
  };

  it('follows the build: AW2016 order, black first, breathing without a sketch', async () => {
    const l = json<EepromLayout>('releases/r2026-12-11/layouts/fireflies-lume10.json');
    const t = await otherLight(l);
    const out = t.out();
    const hi = radios(out, auxName('auxrgb_off_mode', 'hi', l));
    // the build's order and numbers
    expect(hi.map((x) => Number(x.value))).toEqual(l.facts!.auxPatterns!.map((p) => p.value));
    for (const p of l.facts!.auxPatterns!) {
      const r = hi.find((x) => Number(x.value) === p.value)!;
      expect(r.closest('label')!.querySelector('svg') !== null, p.name).toBe(!p.name.includes('breathing'));
    }
    const lo = radios(out, auxName('auxrgb_off_mode', 'lo', l));
    expect(labelOf(lo[0])).toBe('black');
    expect(lo[0].closest('label')!.querySelector('.lamp')!.getAttribute('style')).toBe('background: var(--led-black)');
    const red = lo.find((x) => labelOf(x) === 'red')!;
    expect(settingEdit(red)).toEqual({ lo: l.facts!.auxColours!.find((c) => c.name === 'aux_rgb_red_e')!.value });
  });

  it('edits the single-colour aux LED with segments only, each block its own nibble', async () => {
    const l = json<EepromLayout>(`releases/${manifest.tag}/layouts/fireflies-pl47-219.json`);
    const t = await otherLight(l);
    const fi = l.fields.findIndex((f) => f.name === 'aux1_mode');
    const out = t.out();
    const block = auxOf(out, 'aux1');
    expect(block).not.toContain('class="lamp');
    expect(block).not.toContain('<select');
    const offR = radios(out, `light-aux-${fi}-0-lo`);
    const lockR = radios(out, `light-aux-${fi}-0-hi`);
    // the single-colour LED's own 16-frame blink, not the RGB animations
    const bars = (i: HTMLInputElement) => i.closest('label')!.querySelectorAll('svg rect').length;
    const blink = lockR.find((x) => labelOf(x) === 'blinking')!;
    expect(bars(blink)).toBe(16);
    const before = (t.wf.state.settings as { current: number[][] }).current[fi][0];
    t.wf.editSettingControl(fi, 0, settingEdit(lockR.find((x) => labelOf(x) === 'high')!)!);
    const after = Number((t.wf.state.settings as { inputs: string[][] }).inputs[fi][0]);
    expect(after & 0x0f).toBe(before & 0x0f);
    expect(after >> 4).toBe(2);
    expect(offR.filter((x) => x.checked).map((x) => Number(x.value))).toEqual([before & 0x0f]);
  });

  // ---- matrices (add-settings-views 3.1, 3.2) ----
  const TWO_CH = json<EepromLayout>(`releases/${manifest.tag}/layouts/hank-emisar-2ch-fet.json`);
  /** A light matched to the hank-emisar-2ch-fet layout, with its defaults saved. */
  const twoChannel = () => {
    const e = new Uint8Array(512).fill(0xff);
    e[0] = 0xa5;
    e.set(defaultsOf(TWO_CH), 1);
    return light({ flash: hexOf(LUME), eeprom: e }, { catalog: { ...catalog, layout: async () => TWO_CH } });
  };

  it('shows the ramps as a 3×3 table instead of nine rows', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    const out = t.out();
    const m = matrixOf(out, 'ramps');
    expect([...m.matchAll(/<th scope="row">([^<]+)<\/th>/g)].map((x) => x[1])).toEqual(['smooth ramp', 'stepped ramp', 'Simple UI ramp']);
    expect([...m.matchAll(/<th scope="col"><span class="setting-label"[^>]*>([^<]+)<\/span>/g)].map((x) => x[1])).toEqual(['floor', 'ceiling', 'steps']);
    for (const n of ['ramp_floors', 'ramp_ceils', 'ramp_stepss']) for (const i of [0, 1, 2]) expect(cellOf(m, `${n}[${i}]`)).toContain(`id="setting-${fieldIx(n)}-${i}"`);
    expect(out).not.toMatch(/<span class="setting-label">Floor, /);
    expect(out).not.toMatch(/<span class="setting-label">Steps, /);
    // the smooth ramp's steps are its speed: its own help under the table
    expect(out).toContain('<p>Steps, smooth ramp speed: 1 is full speed (about 2.5 s from floor to ceiling), 2 half speed (about 5 s), and so on.</p>');
  });

  it('shows a row per channel mode of a two-channel build, with choices, rotation and tint', async () => {
    const t = await twoChannel();
    const m = matrixOf(t.out(), 'channels');
    const ix = (n: string) => TWO_CH.fields.findIndex((f) => f.name === n);
    expect([...m.matchAll(/<th scope="row">([^<]+)<\/th>/g)].map((x) => x[1])).toEqual(
      ['channel 1', 'channel 2', 'both channels', 'blend', 'auto', 'aux red', 'aux yellow', 'aux green', 'aux cyan', 'aux blue', 'aux purple', 'aux white']);
    expect(m).toContain('title="channel_mode">now<');
    expect(m).toContain('title="manual_memory_channel_mode">manual memory<');
    expect(m).toContain('title="channel_mode_args[…]">tint<');
    expect(m.match(new RegExp(`type="radio" name="setting-${ix('channel_mode')}-0"`, 'g'))).toHaveLength(12);
    expect(m.match(/type="checkbox"/g)).toHaveLength(12);
    expect(m).toContain('<td title="channel_mode_args[3]">');
    expect(m).toContain('<td title="manual_memory_channel_args[11]">');
    // the column's help is in the [?] of its header, inside the matrix
    expect(m).toContain('<p>Extra value per channel mode, such as the tint of a blend mode.</p>');
    // choosing a row: both rows' cells are marked
    t.wf.editSettingControl(ix('channel_mode'), 0, { set: 3 });
    const after = matrixOf(t.out(), 'channels');
    const was = TWO_CH.fields[ix('channel_mode')];
    expect(was.count).toBe(1);
    expect(cellOf(after, `setting-${ix('channel_mode')}-0-opt-3`)).toMatch(/^<td title="[^"]*" class="changed"><input type="radio"[^>]*checked>/);
    expect(after.match(/<td title="channel_mode" class="changed">/g)).toHaveLength(2);
  });

  it('marks an invalid cell with its range and a changed cell', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    t.wf.editSetting(ceil, 0, '160');
    const bad = cellOf(t.out(), 'ramp_ceils[0]');
    expect(bad).toContain(`aria-invalid="true" aria-describedby="setting-${ceil}-0-err"`);
    expect(bad).toContain(`<span class="field-error" id="setting-${ceil}-0-err">1 to 150</span>`);
    expect(t.out()).toMatch(/data-action="review-settings"[^>]*disabled/);
    t.wf.editSetting(ceil, 0, '140');
    expect(cellOf(t.out(), 'ramp_ceils[0]')).toMatch(/^<td title="[^"]*" class="changed">.*<span class="hint was">was level 130<\/span><\/td>$/s);
    expect(cellOf(t.out(), 'ramp_ceils[1]')).toMatch(/^<td title="[^"]*">/);
  });

  it('lists a cell edit in the confirmation with its label, name and values', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('ramp_stepss') + 1] = 7; }) });
    const steps = fieldIx('ramp_stepss');
    expect(cellOf(t.out(), 'ramp_stepss[1]')).toContain('value="7"');
    t.wf.editSetting(steps, 1, '5');
    expect(cellOf(t.out(), 'ramp_stepss[1]')).toMatch(/^<td title="[^"]*" class="changed">/);
    t.wf.reviewSettings();
    expect(t.out()).toContain('<li>Steps, stepped ramp <code>ramp_stepss[1]</code>: 7 steps → 5 steps</li>');
  });

  // ---- ramp axis (add-settings-views 4.1) ----
  const axisOf = (out: string) => {
    const at = out.indexOf('<div class="ramp-axis">');
    expect(at).toBeGreaterThan(0);
    return out.slice(at, out.indexOf('</div>', at));
  };
  const stepped = (s: Uint8Array) => {
    s[off('ramp_floors') + 1] = 20; s[off('ramp_ceils') + 1] = 120; s[off('ramp_stepss') + 1] = 5;
    s[off('ramp_floors')] = 1; s[off('ramp_ceils')] = 150;
    s[off('ramp_style')] = 1; s[off('simple_ui_active')] = 0; s[off('manual_memory')] = 65;
  };

  it('draws the ramp axis above the ramp matrix, in levels, with the stops of the stepped ramp', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith(stepped) });
    const out = t.out();
    expect(out.indexOf('<div class="ramp-axis">')).toBeLessThan(out.indexOf('id="matrix-ramps"'));
    const a = axisOf(out);
    expect(a).toContain('Ramp levels 1 to 150 of this build.');
    const lane = (i: number) => a.slice(a.indexOf(`data-ramp="${i}"`), a.indexOf('</g>', a.indexOf(`data-ramp="${i}"`)));
    const stops = [...lane(1).matchAll(/<line class="stop" data-level="(\d+)" x1="([\d.]+)"/g)].map((m) => [Number(m[1]), Number(m[2])]);
    expect(stops).toEqual([20, 45, 70, 95, 120].map((l) => [l, levelX(l, 150)]));
    expect(levelX(1, 150)).toBeLessThan(levelX(150, 150));
    // the smooth ramp: one span, no stops
    expect(lane(0)).not.toContain('class="stop"');
    expect(lane(0)).toContain(`<line class="span" x1="${levelX(1, 150)}"`);
    // the stepped ramp is in use
    expect(a).toMatch(/<g class="lane active" data-ramp="1">/);
    expect(a).toContain('stepped ramp (in use)</text>');
    // the manual memory marker
    expect(a).toMatch(/<g class="marker" data-field-name="manual_memory" data-level="65">/);
    // text alternative
    expect(a).toContain('aria-describedby="ramp-axis-desc"');
    expect(a).toContain('<li>stepped ramp (in use): level 20 to 120, stops at levels 20, 45, 70, 95, 120.</li>');
    expect(a).toContain('<li>smooth ramp: level 1 to 150, smooth.</li>');
    expect(a).toContain('<li>manual memory: level 65.</li>');
  });

  it('follows edits: Simple UI on makes its ramp the one in use, an invalid value is not drawn', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith(stepped) });
    t.wf.editSettingControl(fieldIx('simple_ui_active'), 0, { set: 1 });
    expect(axisOf(t.out())).toMatch(/<g class="lane active" data-ramp="2">/);
    t.wf.editSetting(ceil, 0, '160');
    const a = axisOf(t.out());
    expect(a).toContain('<li>smooth ramp: not drawn, a value is invalid.</li>');
    expect(a).toContain('Not drawn until corrected: Ceiling, smooth ramp.');
    expect(a).not.toMatch(/data-handle="ceil" data-field="\d+" data-element="0"/);
    expect(a).toMatch(/data-handle="ceil" data-field="\d+" data-element="1"/);
  });

  it('drags floor and ceiling handles to whole levels, within the range and the other end (add-settings-views 4.2)', async () => {
    const listeners: Record<string, (ev: Record<string, unknown>) => void> = {};
    let html = '';
    // the SVG is drawn 320 px wide at x 100: half the viewBox scale
    const svg = { getBoundingClientRect: () => ({ left: 100, width: 320, top: 0, height: 100 }) };
    const root = {
      addEventListener: (type: string, fn: (ev: Record<string, unknown>) => void) => { listeners[type] = fn; },
      get innerHTML() { return html; }, set innerHTML(v: string) { html = v; },
      querySelector: (q: string) => (q === '#ramp-axis' ? svg : null), contains: () => true,
    } as unknown as HTMLElement;
    const wf = new Workflow({ programmer: async () => new FakeProgrammer({ mcu: 'avr32dd20', flash: hexOf(LUME), eeprom: savedWith(stepped) }), loadHex: async (e) => hexOf(e), catalog });
    wf.setManifest(manifest);
    new WizardView(root, wf, { serialSupported: true, onError: () => {} });
    await wf.connect();
    await wf.backup();
    const floors = fieldIx('ramp_floors');
    const handle = (end: 'floor' | 'ceil', element: number) => {
      const el = { dataset: { handle: end, field: String(end === 'floor' ? floors : ceil), element: String(element) } };
      return { closest: () => el };
    };
    const clientX = (level: number) => 100 + levelX(level, 150) / 2;
    const tick = () => new Promise((r) => setTimeout(r, 0));
    const drag = async (end: 'floor' | 'ceil', element: number, to: number) => {
      listeners.pointerdown({ target: handle(end, element), button: 0, preventDefault: () => {} });
      listeners.pointermove({ clientX: clientX(to) - 7, buttons: 1 });
      await tick();
      listeners.pointerup({ type: 'pointerup', clientX: clientX(to) });
      await tick();
    };
    const inputs = () => (wf.state.settings as { inputs: string[][] }).inputs;

    await drag('ceil', 0, 130);
    expect(inputs()[ceil][0]).toBe('130');
    expect(cellOf(html, 'ramp_ceils[0]')).toMatch(/^<td title="[^"]*" class="changed"><input[^>]*value="130"/);
    expect(wf.settingsChanges()).toEqual([expect.objectContaining({ field: layout.fields[ceil], index: 0, old: 150, new: 130 })]);
    // below level 1: stops at 1 (the smooth floor is 1 already; use the stepped floor at 20)
    await drag('floor', 1, -40);
    expect(inputs()[floors][1]).toBe('1');
    // a floor cannot pass its ceiling (120)
    await drag('floor', 1, 140);
    expect(inputs()[floors][1]).toBe('120');
    // a ceiling cannot go below its floor, nor above the ramp size
    await drag('ceil', 1, 300);
    expect(inputs()[ceil][1]).toBe('150');
    // moving without a pressed button ends the drag
    listeners.pointerdown({ target: handle('ceil', 2), button: 0, preventDefault: () => {} });
    listeners.pointermove({ clientX: clientX(10), buttons: 0 });
    listeners.pointermove({ clientX: clientX(10), buttons: 1 });
    await tick();
    expect(inputs()[ceil][2]).toBe(String((wf.state.settings as { current: number[][] }).current[ceil][2]));
  });

  // ---- segments (setting-segments 3-5) ----
  const segRadios = (out: string, name: string) => {
    const d = new JSDOM(out).window.document;
    return [...d.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="light-seg-${fieldIx(name)}-0"]`)];
  };
  const segLabel = (i: HTMLInputElement) => i.closest('label')!.textContent!.replace(/\s+/g, ' ').trim();
  const rowDom = (out: string, name: string) => new JSDOM(`<table><tbody>${rowOf(out, name)}</tr></tbody></table>`).window.document;

  it('shows a fixed choice of up to four as segments, a build choice as a select (3.1)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    const out = t.out();
    const style = segRadios(out, 'ramp_style');
    expect(style.map(segLabel)).toEqual(['smooth', 'stepped']);
    expect(style.map((r) => r.checked)).toEqual([true, false]);
    expect(style.every((r) => r.dataset.control === 'set')).toBe(true);
    expect(rowOf(out, 'ramp_style')).not.toContain('<select');
    expect(rowOf(out, 'ramp_style')).toContain('<fieldset class="segs"><legend class="visually-hidden">Ramp style</legend>');
    expect(segRadios(out, 'aux_while_on').map(segLabel)).toEqual(['off', 'single-colour aux on', 'RGB aux on', 'all aux on']);
    // named by the build: a select (strobe_type is shown in the strobe matrix; blink_channel is a row)
    expect(rowOf(out, 'blink_channel')).toMatch(/<select id="setting-\d+-0"[^>]*data-control="set"/);
    expect(segRadios(out, 'blink_channel')).toHaveLength(0);
    // a long option label has its short form, the full one in title and for assistive technology
    const turbo = segRadios(out, 'ramp_2c_style').find((r) => r.value === '2')!.closest('label')!;
    expect(turbo.getAttribute('title')).toBe('ceiling, turbo from ceiling (Anduril 2 style)');
    expect(turbo.querySelector('.seg-name')!.textContent).toBe('ceiling → turbo');
    expect(turbo.querySelector('span.visually-hidden')!.textContent).toBe('ceiling, turbo from ceiling (Anduril 2 style)');
  });

  it('shows an unnamed stored choice as an extra chosen segment first and keeps its byte (3.1)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('ramp_style')] = 7; }) });
    const style = segRadios(t.out(), 'ramp_style');
    expect(style.map(segLabel)).toEqual(['7 (not named by this build)', 'smooth', 'stepped']);
    expect(style.map((r) => r.checked)).toEqual([true, false, false]);
    t.wf.editSetting(ceil, 0, '120');
    expect(t.wf.editedValues()![fieldIx('ramp_style')][0]).toBe(7);
    expect(t.wf.settingsChanges()).toHaveLength(1);
  });

  it('draws the behaviour sketches in the segments that have one (3.2)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    const out = t.out();
    for (const r of segRadios(out, 'ramp_style')) expect(r.closest('label')!.querySelector('svg[aria-hidden="true"]'), r.value).not.toBeNull();
    for (const n of ['smooth_steps_style', 'dont_ramp_after_moon', 'ramp_2c_style', 'ramp_2c_style_simple']) {
      for (const r of segRadios(out, n)) expect(r.closest('label')!.querySelector('svg'), `${n} ${r.value}`).not.toBeNull();
    }
    const ui = segRadios(out, 'simple_ui_active');
    expect(ui.map(segLabel)).toEqual(['full UI', 'Simple UI']);
    for (const r of ui) expect(r.closest('label')!.querySelector('svg')).toBeNull();
    for (const r of segRadios(out, 'aux_while_on')) expect(r.closest('label')!.querySelector('svg')).toBeNull();
  });

  it('sends the same edit from a radio as from the select, with the same confirmation (3.3)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    const stepped = segRadios(t.out(), 'ramp_style').find((r) => r.value === '1')!;
    expect(settingEdit(stepped)).toEqual({ set: 1 });
    t.wf.editSettingControl(fieldIx('ramp_style'), 0, settingEdit(stepped)!);
    expect(rowOf(t.out(), 'ramp_style')).toMatch(/^<tr class="changed">/);
    expect(segRadios(t.out(), 'ramp_style').map((r) => r.checked)).toEqual([false, true]);
    t.wf.reviewSettings();
    expect(t.out()).toContain('<li>Ramp style <code>ramp_style</code>: smooth → stepped</li>');
  });

  it('shows auto lock off as a chosen "off" segment without a number field (4.2)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('autolock_time')] = 0; }) });
    const out = t.out();
    const r = segRadios(out, 'autolock_time');
    expect(r.map(segLabel)).toEqual(['off', 'after … min']);
    expect(r.map((x) => x.checked)).toEqual([true, false]);
    expect(rowDom(out, 'autolock_time').querySelector('input[type="text"]')).toBeNull();
  });

  it('turns auto lock on at the lowest number when light and default are off (4.2)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('autolock_time')] = 0; }) });
    expect(defaultsOf(layout)[off('autolock_time')]).toBe(0);
    const num = segRadios(t.out(), 'autolock_time')[1];
    expect(num.value).toBe('1');
    t.wf.editSettingControl(fieldIx('autolock_time'), 0, settingEdit(num)!);
    const out = t.out();
    expect(rowOf(out, 'autolock_time')).toMatch(/^<tr class="changed">/);
    const field = rowDom(out, 'autolock_time').querySelector<HTMLInputElement>('input[type="text"]')!;
    expect(field.value).toBe('1');
    expect(field.closest('label')!.querySelector('input[type="radio"]')!.hasAttribute('checked')).toBe(true);
    expect(segLabel(field)).toBe('after min');
    // and it is checked like any number
    t.wf.editSetting(fieldIx('autolock_time'), 0, '300');
    expect(rowOf(t.out(), 'autolock_time')).toContain('<span class="field-error"');
  });

  it('brings back the light\'s manual memory level after off (4.2)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('manual_memory')] = 65; }) });
    const fi = fieldIx('manual_memory');
    const [offR, level] = segRadios(t.out(), 'manual_memory');
    expect([segLabel(offR), offR.checked, level.checked]).toEqual(['off (last level)', false, true]);
    t.wf.editSettingControl(fi, 0, settingEdit(offR)!);
    expect(rowOf(t.out(), 'manual_memory')).toMatch(/^<tr class="changed">/);
    const again = segRadios(t.out(), 'manual_memory')[1];
    expect(segLabel(again)).toBe('level …');
    t.wf.editSettingControl(fi, 0, settingEdit(again)!);
    const out = t.out();
    expect(rowDom(out, 'manual_memory').querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe('65');
    expect(rowOf(out, 'manual_memory')).not.toMatch(/^<tr class="changed">/);
  });

  it('shows the tint ramp as smooth, middle only and steps (4.2)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('tint_ramp_style')] = 5; }) });
    const out = t.out();
    const r = segRadios(out, 'tint_ramp_style');
    expect(r).toHaveLength(3);
    expect(r.map((x) => x.checked)).toEqual([false, false, true]);
    expect(segLabel(r[0])).toBe('smooth');
    expect(segLabel(r[1])).toBe('middle only');
    expect(r[2].closest('label')!.querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe('5');
    expect(r[2].closest('label')!.textContent).toContain('steps');
    for (const x of [r[0], r[2]]) expect(x.closest('label')!.querySelector('svg')).not.toBeNull();
  });

  it('keeps the smooth ramp speed a plain number with "= full speed" (4.1, 4.2)', async () => {
    // without the ramp matrix the speed is a row of its own; it still has no segments
    const renamed: EepromLayout = { ...layout, fields: layout.fields.map((f) => (f.name === 'ramp_floors' ? { ...f, name: 'fancy_floors' } : f)) };
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('ramp_stepss')] = 1; }) },
      { catalog: { ...catalog, layout: async () => renamed } });
    const row = rowOf(t.out(), 'ramp_stepss[0]');
    expect(row).toMatch(/<input type="text"[^>]*value="1"/);
    expect(row).toContain('= full speed');
    expect(row).not.toContain('type="radio"');
  });

  it('draws the manual memory marker only while manual memory is a level (4.4)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('manual_memory')] = 65; }) });
    expect(t.out()).toContain('<g class="marker" data-field-name="manual_memory" data-level="65">');
    t.wf.editSettingControl(fieldIx('manual_memory'), 0, settingEdit(segRadios(t.out(), 'manual_memory')[0])!);
    expect(t.out()).not.toContain('data-field-name="manual_memory"');
    t.wf.editSettingControl(fieldIx('aux_low_ramp_level'), 0, settingEdit(segRadios(t.out(), 'aux_low_ramp_level')[1])!);
    expect(t.out()).toMatch(/<g class="marker" data-field-name="aux_low_ramp_level" data-level="\d+">/);
  });

  it('dims the manual memory timer while manual memory is off, still editable (5.2)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('manual_memory')] = 0; s[off('manual_memory_timer')] = 0; }) });
    const row = rowOf(t.out(), 'manual_memory_timer');
    expect(row).toMatch(/^<tr class="inert-setting">/);
    expect(row).toContain('<p class="inert-note">No effect while Manual memory is off (last level).</p>');
    expect(row).not.toMatch(/ disabled/);
    const timer = segRadios(t.out(), 'manual_memory_timer');
    expect(timer.map(segLabel)).toEqual(['always', '… min']);
    t.wf.editSettingControl(fieldIx('manual_memory_timer'), 0, settingEdit(timer[1])!);
    expect(rowOf(t.out(), 'manual_memory_timer')).toMatch(/^<tr class="changed inert-setting">/);
    t.wf.reviewSettings();
    expect(t.out()).toContain('<li>Manual memory timer <code>manual_memory_timer</code>: always → 1 min</li>');
  });

  it('undims aux low and high while on once "Aux LEDs while on" turns them on (5.2)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: savedWith((s) => { s[off('aux_while_on')] = 0; }) });
    for (const n of ['aux_low_ramp_level', 'aux_high_ramp_level']) {
      expect(rowOf(t.out(), n), n).toMatch(/^<tr class="inert-setting">/);
      expect(rowOf(t.out(), n), n).toContain('No effect while Aux LEDs while on is off.');
    }
    const rgb = segRadios(t.out(), 'aux_while_on').find((r) => segLabel(r) === 'RGB aux on')!;
    t.wf.editSettingControl(fieldIx('aux_while_on'), 0, settingEdit(rgb)!);
    for (const n of ['aux_low_ramp_level', 'aux_high_ramp_level']) {
      expect(rowOf(t.out(), n), n).not.toContain('inert-setting');
      expect(rowOf(t.out(), n), n).not.toContain('No effect while');
    }
  });

  it('keeps a typed special in its field while focused, then shows it as chosen (4.3)', async () => {
    const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>', { pretendToBeVisual: true });
    const w = dom.window;
    const g = globalThis as Record<string, unknown>;
    const names = ['window', 'document', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLElement'] as const;
    const saved_ = Object.fromEntries(names.map((n) => [n, g[n]]));
    for (const n of names) g[n] = n === 'document' ? w.document : n === 'window' ? w : (w as unknown as Record<string, unknown>)[n];
    try {
      const wf = new Workflow({ programmer: async () => new FakeProgrammer({ mcu: 'avr32dd20', flash: hexOf(LUME), eeprom: saved() }), loadHex: async (e) => hexOf(e), catalog });
      wf.setManifest(manifest);
      const root = w.document.getElementById('root')!;
      new WizardView(root, wf, { serialSupported: true, onError: () => {} });
      await wf.connect();
      await wf.backup();
      const fi = fieldIx('post_off_voltage');
      const id = `setting-${fi}-0`;
      let field = w.document.getElementById(id) as HTMLInputElement;
      expect(field).not.toBeNull();
      field.focus();
      field.value = '0';
      field.dispatchEvent(new w.Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 0));
      field = w.document.getElementById(id) as HTMLInputElement;
      expect(field).not.toBeNull();
      expect(w.document.activeElement).toBe(field);
      expect(field.value).toBe('0');
      expect((w.document.getElementById(`${id}-seg-0`) as HTMLInputElement).checked).toBe(false);
      expect(field.closest('label')!.textContent).toContain('= off');
      field.blur();
      await new Promise((r) => setTimeout(r, 5));
      expect(w.document.getElementById(id)).toBeNull();
      expect((w.document.getElementById(`${id}-seg-0`) as HTMLInputElement).checked).toBe(true);
      wf.reviewSettings();
      expect(root.innerHTML).toContain('<li>Voltage after off <code>post_off_voltage</code>: 4 s → off</li>');
    } finally {
      for (const n of names) g[n] = saved_[n];
    }
  });

  it('maps selects and checkboxes to edits', () => {
    const el = (props: Record<string, unknown>, dataset: Record<string, string>) => ({ ...props, dataset }) as unknown as HTMLSelectElement;
    expect(settingEdit(el({ value: '3' }, { control: 'set' }))).toEqual({ set: 3 });
    expect(settingEdit(el({ value: '0' }, { control: 'hi' }))).toEqual({ hi: 0 });
    expect(settingEdit(el({ value: '9' }, { control: 'lo' }))).toEqual({ lo: 9 });
    expect(settingEdit(el({ value: 'level' }, { control: 'tactical', level: '120' }))).toEqual({ set: 120 });
    expect(settingEdit(el({ value: '152' }, { control: 'tactical', level: '120' }))).toEqual({ set: 152 });
  });

  it('keeps the focus and caret in a level input while typing', async () => {
    // a minimal DOM: the view checks `instanceof HTMLInputElement` and asks `document` for the focus
    class FakeInput { type = 'text'; id = ''; value = ''; selectionStart: number | null = 2; selectionEnd: number | null = 2; disabled = false; dataset: Record<string, string> = {}; focused = false; range: [number | null, number | null] | null = null;
      focus() { this.focused = true; } setSelectionRange(a: number | null, b: number | null) { this.range = [a, b]; } }
    class FakeSelect {}
    const g = globalThis as Record<string, unknown>;
    const saved_ = { input: g.HTMLInputElement, select: g.HTMLSelectElement, document: g.document };
    const listeners: Record<string, (ev: { target: unknown }) => void> = {};
    let html = '';
    const typed = new FakeInput();
    const fresh = new FakeInput();
    g.HTMLInputElement = FakeInput;
    g.HTMLSelectElement = FakeSelect;
    try {
      const wf = new Workflow({ programmer: async () => new FakeProgrammer({ mcu: 'avr32dd20', flash: hexOf(LUME), eeprom: saved() }), loadHex: async (e) => hexOf(e), catalog });
      wf.setManifest(manifest);
      const root = {
        addEventListener: (type: string, fn: (ev: { target: unknown }) => void) => { listeners[type] = fn; },
        get innerHTML() { return html; }, set innerHTML(v: string) { html = v; },
        querySelector: () => null, contains: () => true,
      } as unknown as HTMLElement;
      new WizardView(root, wf, { serialSupported: true, onError: () => {} });
      await wf.connect();
      await wf.backup();
      typed.id = fresh.id = `setting-${ceil}-0`;
      typed.dataset = { field: String(ceil), element: '0' };
      typed.value = '12';
      g.document = { activeElement: typed, getElementById: (x: string) => (x === typed.id ? fresh : null) };
      listeners.input({ target: typed });
      await new Promise((r) => setTimeout(r, 0));
      expect((wf.state.settings as { inputs: string[][] }).inputs[ceil][0]).toBe('12');
      expect(html).toContain(`id="setting-${ceil}-0"`);
      // the input is a cell of the ramp matrix (add-settings-views 3.2)
      expect(html.indexOf('id="matrix-ramps"')).toBeLessThan(html.indexOf(`id="setting-${ceil}-0"`));
      expect(html.indexOf(`id="setting-${ceil}-0"`)).toBeLessThan(html.indexOf('</table>', html.indexOf('id="matrix-ramps"')));
      expect(fresh.focused).toBe(true);
      expect(fresh.range).toEqual([2, 2]);
    } finally {
      g.HTMLInputElement = saved_.input;
      g.HTMLSelectElement = saved_.select;
      g.document = saved_.document;
    }
  });

  it('brings the confirmation into view and focuses it when it opens (add-settings-after-flash 3.2)', async () => {
    const t = await light({ flash: hexOf(LUME), eeprom: saved() });
    const asked: string[] = [];
    (t.view as unknown as { root: { querySelector: (q: string) => null } }).root.querySelector = (q) => { asked.push(q); return null; };
    t.wf.editSetting(ceil, 0, '120');
    expect(asked).not.toContain('#settings-details .confirm');
    t.wf.reviewSettings();
    expect(asked).toContain('#settings-details .confirm');
    asked.length = 0;
    t.wf.editSetting(ceil, 0, '121');
    expect(asked).not.toContain('#settings-details .confirm');
  });

  /** What the panel shows (add-fork-layouts 4.6); the flash-target dropdown keeps the release's entry. */
  const panelData = (t: { view: unknown; wf: { state: unknown } }) =>
    (t.view as unknown as { displayData(s: unknown): DisplayData | null }).displayData(t.wf.state);

  it('names a fork match by fork and commit in the wizard frame (add-fork-layouts 4.2)', async () => {
    const fork = { ...catalog, layoutIndex: async () => json<ReleaseIndex>('layout-releases.json') };
    const hex = readFileSync(join(import.meta.dirname, 'fixtures', 'loneoceans', 'anduril.fireflies-lume-x1-40w-2026-02-18.hex'), 'utf8');
    const flash = new Uint8Array(16384).fill(0xff);
    flash.set(parseIntelHex(hex).data);
    const t = await light({ mcu: 'attiny1616', flash, eeprom: new Uint8Array(256).fill(0xff) }, { catalog: fork });
    const out = t.out();
    expect(out).toMatch(/<span class="tag">experimental<\/span> This light's firmware was matched by default values, not by an identical build: <strong>0461 fireflies-lume-x1-40w<\/strong> from loneoceans\/anduril, commit 7b19a51/);
    expect(out).not.toContain('release loneoceans');
    // 4.6: the panel names the fork entry, not the selected release's entry of model 0461
    expect(manifest.entries.some((e) => e.modelNumber === '0461' && e.name === 'fireflies-lume-x1-attiny1616')).toBe(true);
    expect(panelData(t)).toMatchObject({ modelNumber: '0461', modelName: 'fireflies-lume-x1-40w', vendor: 'fireflies' });
  });

  it('the panel names a fork-only model number from its fork layout (add-fork-layouts 4.6)', async () => {
    const fork = { ...catalog, layoutIndex: async () => json<ReleaseIndex>('layout-releases.json') };
    const hex = readFileSync(join(import.meta.dirname, 'fixtures', 'loneoceans', 'anduril.fireflies-e12c-2024-01-20.hex'), 'utf8');
    const flash = new Uint8Array(8192).fill(0xff);
    flash.set(parseIntelHex(hex).data);
    const t = await light({ mcu: 'attiny85', flash, eeprom: new Uint8Array(512).fill(0xff) }, { catalog: fork });
    expect(manifest.entries.some((e) => e.modelNumber === '0445')).toBe(false);
    expect(panelData(t)).toMatchObject({ modelNumber: '0445', modelName: 'fireflies-e12c', vendor: 'fireflies' });
    expect(t.out()).toContain('from loneoceans/anduril, commit fb58c40');
  });

  describe('matched by default values (add-defaults-match 5.2)', () => {
    const at = (name: string) => 1 + layout.fields.find((f) => f.name === name)!.offset;

    it('writable: experimental notice naming entry, release and the match by default values', async () => {
      const t = await light({ flash: vendorFlash(hexOf(LUME)), eeprom: saved() });
      const out = t.out();
      expect(out).toMatch(/<span class="tag">experimental<\/span> This light's firmware was matched by default values, not by an identical build: <strong>0281 hank-lume-x1<\/strong> from release r2026-10-26/);
      expect(out).toContain('data-action="review-settings"');
    });

    it('blocked: settings by name, read-only, with the reason and the issue link', async () => {
      const e = saved();
      e[at('ramp_style')] = 7;
      const t = await light({ flash: vendorFlash(hexOf(LUME)), eeprom: e });
      const out = t.out();
      expect(out).toContain('The settings of this light cannot be written here.');
      expect(out).toContain('ramp_style');
      expect(out).toContain('Report this build on GitHub');
      expect(out).toContain('title="ramp_style">');
      expect(out).not.toContain('data-action="review-settings"');
      const section = out.slice(out.indexOf('id="settings-details"'), out.indexOf('</details>', out.indexOf('id="settings-details"')));
      expect(section).not.toMatch(/<input|<select|<textarea/);
    });

    it('an identical match shows no such notice', async () => {
      const t = await light({ flash: hexOf(LUME), eeprom: saved() });
      expect(t.out()).not.toContain('matched by default values');
    });
  });

  describe('after a verified flash (add-settings-after-flash 2.1, 2.2)', () => {
    const oldManifest = json<ReleaseManifest>('releases/r2026-09-12/manifest.json');
    const oldLume = () => {
      const e = oldManifest.entries.find((x) => x.name === 'hank-lume-x1')!;
      return parseIntelHex(readFileSync(join(ROOT, 'releases', oldManifest.tag, 'hex', e.file), 'utf8')).data;
    };

    it('shows the new build\'s editor open below the result, with no settings saved yet', async () => {
      const t = await light({ flash: oldLume(), eeprom: saved() });
      expect(t.out()).toContain('from release r2026-09-12');
      await t.wf.flash();
      const out = t.out();
      expect(out).toContain('Done: flashed and verified');
      expect(out).toContain('you can change them below');
      expect(out).toMatch(/<details class="block" id="settings-details"\s*open/);
      expect(out.indexOf('Done: flashed and verified')).toBeLessThan(out.indexOf('settings-details'));
      expect(out).toContain('from release r2026-10-26');
      expect(out).toContain('No settings have been saved on this light yet');
    });

    it('shows no editor after restoring an unmatched image, and says to reconnect', async () => {
      const flash = unmatchedFlash(hexOf(LUME));
      const t = await light({ flash, eeprom: saved() });
      expect(t.out()).toContain('settings-details');
      await t.wf.restoreSessionBackup();
      const out = t.out();
      expect(out).toContain('Done: flashed and verified');
      expect(out).toContain('Settings are reset to defaults; reconnect to see them.');
      expect(out).not.toContain('settings-details');
    });

    it('keeps the flash result after a settings write and brings the settings into view', async () => {
      const t = await light({ flash: oldLume(), eeprom: saved() });
      await t.wf.flash();
      const asked: string[] = [];
      (t.view as unknown as { root: { querySelector: (q: string) => null } }).root.querySelector = (q) => { asked.push(q); return null; };
      t.wf.editSetting(ceil, 0, '120');
      t.wf.reviewSettings();
      asked.length = 0;
      await t.wf.writeSettings();
      const out = t.out();
      expect(out).toContain('Done: flashed and verified');
      expect(out).toContain('Settings written and verified (1 change)');
      expect(cellOf(out, 'ramp_ceils[0]')).toMatch(/value="120"/);
      expect(asked).toContain('#settings-details');
    });
  });
});
