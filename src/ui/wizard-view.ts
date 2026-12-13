import { buildBackupZip, sectionsOf, type Backup } from '../lib/backup';
import { isExperimentalMcu } from '../lib/mcu';
import { releaseDate } from '../lib/version';
import type { ManifestEntry } from '../lib/manifest';
import type { Identification } from '../workflow/identify';
import { MEMORY_MAPS } from '../workflow/memory-map';
import { protocolOf, STEPS, type Phase, type SettingEdit, type State, type StepId, type Workflow } from '../workflow/machine';
import type { AdapterChoice } from '../workflow/adapter';
import { usbaspDriverNote } from '../workflow/usbasp-programmer';
import { download, html, revealIfHidden, type Raw } from './dom';
import { caution, checksumDetails, display, key, notice, statusLine, type DisplayData, type StatusLineInput } from './panel';
import { helpKey, helpText } from './explain';
import { dragHandleOf, lightEditorOf, settingsBlock } from './settings-view';
import { afterFocusMoved, keepFocus, leftOnSpecial, trackPointer } from './focus';
import { dragLevel, type DragHandle } from './ramp-axis';
import { ISP_NO_DEVICE_CAUSES, NO_DEVICE_CAUSES } from './advice';

const STEP_TITLE: Record<StepId, string> = {
  connect: 'connect',
  backup: 'back up',
  identify: 'identify',
  offer: 'choose firmware',
  flash: 'flash',
  verify: 'verify',
};

const HELP_LINK = html`<a href="hardware.html" target="_blank" rel="noopener">Which adapter do I need?</a>`;

function pct(done: number, total: number): number {
  return total > 0 ? Math.round((done / total) * 100) : 0;
}

function progressBar(label: string, done: number, total: number): Raw {
  const p = pct(done, total);
  return html`<div class="progress" data-focus role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" aria-label="${label}">
    <div class="progress-fill" style="width:${p}%"></div></div><p class="progress-text">${label}: ${p}\u2009%</p>`;
}

function entryLabel(e: ManifestEntry): string {
  return `${e.modelNumber} ${e.name}`;
}

export interface WizardOptions {
  serialSupported: boolean;
  /** WebUSB, for a USBasp (ISP lights). */
  usbSupported?: boolean;
  /** Android: the UPDI adapter is reached over WebUSB (add-android-updi-webusb D2). */
  android?: boolean;
  /** Browser platform, for the USBasp driver note. */
  platform?: string;
  /** The one granted, plugged-in adapter that "connect" reuses without a chooser (design D1). */
  grantedAdapter?: () => Promise<'updi' | 'usbasp' | null>;
  /** Called with errors thrown by actions. */
  onError(message: string): void;
}

/** Whether the session backup is kept in this browser (its state is stored). */
function keptInBrowser(s: State): boolean {
  const l = s.library;
  if (!l || !l.current || l.error) return false;
  return l.states.some((st) => st.contentId === l.current);
}

/** Start over would lose the only copy of the session backup (design D5). */
function startOverLosesBackup(s: State): boolean {
  return !!s.backup && !s.zipSaved && !keptInBrowser(s);
}

export class WizardView {
  /** "start over" waits for confirmation because the backup would be lost. */
  private confirmStartOver = false;
  private lastPhase: State['phase']['name'] | null = null;
  private lastFault: State['notice'] = null;
  /** The settings confirmation was open at the last render (add-settings-after-flash D5). */
  private lastConfirming = false;
  /** The user opened "Restore a saved backup": keep it open across re-renders. */
  private restoreOpen = false;
  /** Open state of "flash a different model", kept across renders. */
  private otherOpen = false;
  /** Open state of "Settings of this light", kept across renders. */
  private settingsOpen = false;
  /** A ramp axis handle being dragged (add-settings-views D4). */
  private drag: DragHandle | null = null;
  /** The adapter a "connect" reuses without a chooser; null: offer both adapter keys. */
  private reuse: 'updi' | 'usbasp' | null = null;

  constructor(private root: HTMLElement, private wf: Workflow, private opts: WizardOptions) {
    const pointerDown = trackPointer(root);
    // A number field left holding a special: draw its segments again, the special chosen (setting-segments D3).
    root.addEventListener('focusout', (ev) => {
      if (leftOnSpecial(ev.target)) afterFocusMoved(pointerDown(), () => this.render(this.wf.state), (ev.target as HTMLElement).id);
    });
    root.addEventListener('click', (ev) => {
      // Favourite toggle of a setting (add-favourite-settings D6): stores in the browser only.
      const fav = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-fav]');
      if (fav) {
        const [field, element] = fav.dataset.fav!.split(':').map(Number);
        void this.run(() => this.wf.toggleFavourite(field, element));
        return;
      }
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-action]');
      if (btn && !btn.disabled) void this.act(btn.dataset.action!);
    });
    // `toggle` does not bubble.
    root.addEventListener('toggle', (ev) => {
      const d = ev.target as HTMLElement;
      if (d.id === 'restore-details') this.restoreOpen = (d as HTMLDetailsElement).open;
      if (d.id === 'other-model-details') this.otherOpen = (d as HTMLDetailsElement).open;
      if (d.id === 'settings-details') this.settingsOpen = (d as HTMLDetailsElement).open;
    }, true);
    // Settings inputs: every keystroke updates the edits; render gives the focus back.
    root.addEventListener('input', (ev) => {
      const t = ev.target as HTMLElement;
      if (t instanceof HTMLInputElement && t.type === 'text' && t.dataset.field !== undefined && t.dataset.element !== undefined) {
        void this.run(() => this.wf.editSetting(Number(t.dataset.field), Number(t.dataset.element), t.value));
      }
    });
    root.addEventListener('change', (ev) => {
      const t = ev.target as HTMLElement;
      // Settings controls (add-settings-semantics D5): selects and checkboxes set raw numbers.
      if ((t instanceof HTMLSelectElement || t instanceof HTMLInputElement) && t.dataset.control && t.dataset.field !== undefined) {
        const edit = settingEdit(t);
        if (edit) void this.run(() => this.wf.editSettingControl(Number(t.dataset.field), Number(t.dataset.element), edit));
        return;
      }
      if (t instanceof HTMLSelectElement && t.id === 'manual-select') {
        const entry = this.wf.choices().find((e) => e.file === t.value) ?? null;
        this.wf.select(entry);
      }
      if (t instanceof HTMLInputElement && t.id === 'restore-file' && t.files?.[0]) {
        const f = t.files[0];
        t.value = ''; // choosing the same file again fires another change
        void f.arrayBuffer().then((buf) => this.run(() => this.wf.restoreFile(f.name, new Uint8Array(buf))));
      }
    });
    // Ramp axis (add-settings-views D4): a handle drag sends the same edit as typing the level.
    // Listening on the root, not by pointer capture: every edit re-renders and replaces the handle.
    root.addEventListener('pointerdown', (ev) => {
      const h = (ev.target as Element | null)?.closest?.('[data-handle]') as HTMLElement | null;
      if (!h || ev.button !== 0) return;
      this.drag = dragHandleOf(lightEditorOf(this.wf.state), Number(h.dataset.field), Number(h.dataset.element), h.dataset.handle ?? '');
      if (this.drag) ev.preventDefault();
    });
    root.addEventListener('pointermove', (ev) => {
      if (!this.drag) return;
      if (ev.buttons === 0) { this.drag = null; return; }
      this.dragTo(ev.clientX);
    });
    const end = (ev: PointerEvent) => {
      if (this.drag && ev.type === 'pointerup') this.dragTo(ev.clientX);
      this.drag = null;
    };
    root.addEventListener('pointerup', end);
    root.addEventListener('pointercancel', end);
    wf.subscribe((s) => this.render(s));
    void this.refreshGranted();
  }

  /** Move the dragged handle to the level under `clientX`, as an edit of its input (D4). */
  private dragTo(clientX: number): void {
    const d = this.drag!;
    const st = this.wf.state.settings;
    const svg = this.root.querySelector('#ramp-axis');
    if (st?.kind !== 'editable' || !svg || !st.layout.facts) { this.drag = null; return; }
    const level = dragLevel(clientX, svg.getBoundingClientRect(), st.layout.facts.rampSize, d);
    if (st.inputs[d.fi][d.index] !== String(level)) void this.run(() => this.wf.editSetting(d.fi, d.index, String(level)));
  }

  /** Ask again which adapter is granted and plugged in (on start and on USB plug events). */
  async refreshGranted(): Promise<void> {
    const next = this.opts.grantedAdapter ? await this.opts.grantedAdapter().catch(() => null) : null;
    if (next === this.reuse) return;
    this.reuse = next;
    this.render(this.wf.state);
  }

  private connect(choice: AdapterChoice): Promise<void> {
    return this.run(async () => {
      await this.wf.connect(choice);
      await this.refreshGranted();
    });
  }

  private async run(fn: () => Promise<void> | void): Promise<void> {
    try {
      await fn();
    } catch (e) {
      this.opts.onError((e as Error).message);
    }
  }

  private act(action: string): Promise<void> {
    const wf = this.wf;
    switch (action) {
      // Reconnect, try again and the one-press key reopen the adapter opened last; with none
      // opened yet, 'last' is 'auto'. Only the two adapter keys open a chooser (reopen-last-adapter D3).
      case 'connect': return this.connect('last');
      case 'connect-auto': return this.connect('last');
      case 'connect-updi': return this.connect('updi');
      case 'connect-usbasp': return this.connect('usbasp');
      case 'start-over': return this.run(() => this.startOver());
      case 'confirm-start-over': return this.run(() => { this.confirmStartOver = false; this.restoreOpen = false; this.otherOpen = false; this.settingsOpen = false; return wf.startOver(); });
      case 'cancel-start-over': return this.run(() => { this.confirmStartOver = false; this.render(wf.state); });
      case 'backup': return this.run(() => wf.backup());
      case 'download-backup': return this.run(() => this.downloadZip());
      case 'erase-locked': return this.run(() => wf.confirmEraseLocked());
      case 'decline-erase': return this.run(() => wf.declineEraseLocked());
      case 'confirm-other': return this.run(() => wf.confirmOtherModel());
      case 'flash': return this.run(() => wf.flash());
      case 'restore-session': return this.run(() => wf.restoreSessionBackup());
      case 'confirm-restore': return this.run(() => wf.confirmRestore());
      case 'cancel-restore': return this.run(() => wf.cancelRestore());
      case 'choose-again': return this.run(() => wf.chooseAgain());
      case 'review-settings': return this.run(() => wf.reviewSettings());
      case 'cancel-settings': return this.run(() => wf.cancelSettingsWrite());
      case 'reset-settings': return this.run(() => wf.resetSettingsEdits());
      case 'apply-favourites': return this.run(() => wf.applyFavourites());
      case 'write-settings': return this.run(() => wf.writeSettings());
      // One press: reconnect if needed, back up, write without a second review (retry-settings-write D1).
      case 'retry-settings': return this.run(async () => {
        await wf.retrySettingsWrite('last');
        await this.refreshGranted();
      });
      default: return Promise.resolve();
    }
  }

  private downloadZip(): void {
    const b = this.wf.state.backup;
    if (!b) return;
    const zip = buildBackupZip(b, { chipName: this.wf.state.library?.chip?.name });
    download(zip.name, zip.bytes, 'application/zip');
    this.wf.markZipSaved();
  }

  private async startOver(): Promise<void> {
    if (startOverLosesBackup(this.wf.state)) {
      this.confirmStartOver = true;
      this.render(this.wf.state);
      return;
    }
    this.restoreOpen = false;
    this.otherOpen = false;
    this.settingsOpen = false;
    await this.wf.startOver();
  }

  /** Per-section checksums of the session backup, collapsed (design D9). */
  private checksums(b: Backup): Raw {
    const sections = Object.fromEntries(sectionsOf(b.sections).map((sec) => [sec, b.sections[sec]!]));
    return checksumDetails(sections, 'checksums of this backup', 'SHA-256 of each file in the backup ZIP; compare them with a later read.');
  }

  // ------------------------------------------------------------------ render

  /** The frame's markup for a state; `render` puts it into the page. */
  markup(s: State): string {
    if (this.confirmStartOver && !startOverLosesBackup(s)) this.confirmStartOver = false;
    const steps = this.wf.steps();
    const faulted = ['no-device', 'unsupported', 'backup-failed', 'failed'].includes(s.phase.name);
    return html`
      <ol class="steps">${STEPS.map((id, i) => {
        const st = steps[id];
        const failed = st === 'active' && faulted;
        return html`<li class="step ${st}${failed ? ' failed' : ''}" ${st === 'active' ? html`aria-current="step"` : ''}>
          <span class="step-no">${i + 1}</span>
          <span class="step-title">${STEP_TITLE[id]}</span><span class="visually-hidden">(${failed ? 'failed' : st})</span></li>`;
      })}</ol>
      <div class="panel">
        ${this.opts.serialSupported ? display(this.displayData(s), this.reading(s)) : ''}
        ${this.opts.serialSupported ? this.status(s) : ''}
        ${this.confirmStartOver ? this.startOverConfirm() : ''}
        ${s.notice ? notice(s.notice) : ''}
        ${this.body(s)}
      </div>`.html;
  }

  private render(s: State): void {
    // Re-rendering replaces the inputs: keep the focused settings input and its caret.
    const restoreFocus = keepFocus(this.root);
    const previous = this.lastPhase;
    // After a flash the settings are the likely next step: open them (add-settings-after-flash D4).
    if (s.phase.name === 'verified' && previous === 'flashing') this.settingsOpen = true;
    this.root.innerHTML = this.markup(s);
    restoreFocus();
    // Scroll rules (design D4): a new fault is brought into view; otherwise a phase change
    // brings the active step's content (its data-focus anchor) into view. Never on page load.
    const first = this.lastPhase === null;
    const phaseChanged = s.phase.name !== this.lastPhase;
    const newFault = s.notice?.level === 'fault' && s.notice !== this.lastFault;
    this.lastPhase = s.phase.name;
    this.lastFault = s.notice?.level === 'fault' ? s.notice : null;
    const confirming = s.settings?.kind === 'editable' && !!s.settings.confirming;
    const newConfirm = confirming && !this.lastConfirming;
    this.lastConfirming = confirming;
    if (first) return;
    if (newFault) revealIfHidden(this.root.querySelector('.notice.fault'), 'whole');
    // The confirmation opens above the table, whichever review key was used: bring it to the user.
    else if (newConfirm) {
      const c = this.root.querySelector<HTMLElement>('#settings-details .confirm');
      c?.focus({ preventScroll: true });
      revealIfHidden(c, 'whole');
    }
    // After a settings write the result is the settings section, not the update step.
    else if (phaseChanged && previous === 'settings-writing' && (s.phase.name === 'ready' || s.phase.name === 'verified')) revealIfHidden(this.root.querySelector('#settings-details'), 'top');
    else if (phaseChanged) revealIfHidden(this.root.querySelector('.panel [data-focus]'), 'top');
  }

  /** Status line under the readout (design D2); absent before anything happened. */
  private status(s: State): Raw {
    const p = s.phase;
    if (p.name === 'disconnected') return html``;
    const link: StatusLineInput['link'] =
      p.name === 'connecting' ? 'connecting'
        : p.name === 'no-device' ? 'no-light'
          : p.name === 'unsupported' ? 'unsupported'
            : p.name === 'locked' ? 'locked'
              : (p.name === 'failed' || p.name === 'settings-failed') && p.kind === 'connection' ? 'lost'
                : 'connected';
    const i: StatusLineInput = { link, busy: this.wf.busy(), protocol: s.device ? protocolOf(s.device) : undefined };
    const isp = !!s.device && protocolOf(s.device) === 'isp';
    if (s.backup) {
      i.zipSaved = s.zipSaved;
      i.backup = keptInBrowser(s)
        ? { kept: true, unchanged: s.library?.stored === 'updated', byModel: isp }
        : { kept: false, word: isp && !s.backup.modelNumber ? 'not kept in this browser (no serial or model number)' : 'not kept in this browser' };
    } else if (s.lockedPath) {
      i.backup = { kept: false, word: 'no backup: the locked light was erased' };
    }
    return html`${statusLine(i)}${s.library?.error ? html`<p class="status-note hint">${s.library.error}</p>` : ''}`;
  }

  private startOverConfirm(): Raw {
    return html`<div class="confirm" role="alert">
      <p>The backup of this light is not kept in this browser and has not been saved as a ZIP. Starting over loses it.</p>
      <p class="actions">${key('save ZIP', 'download-backup')}
        ${key('start over without the backup', 'confirm-start-over', 'danger')}
        ${key('cancel', 'cancel-start-over')}</p></div>`;
  }

  private body(s: State): Raw {
    const p = s.phase;
    if (!this.opts.serialSupported && !this.opts.usbSupported && this.opts.android) {
      return html`<h3>Flashing on Android needs a browser with WebUSB (e.g. Chrome)</h3>
        <p>This browser has no WebUSB, so it cannot talk to the adapter. The catalog below works in any browser: download a hex there and flash it from a computer.</p>`;
    }
    if (!this.opts.serialSupported && !this.opts.usbSupported) {
      return html`<h3>Flashing needs a browser with Web Serial (e.g. Chrome, Edge, recent Firefox)</h3>
        <p>This browser has no Web Serial, so it cannot talk to the light. The catalog below works in any browser: download a hex there and flash it with avrdude.</p>`;
    }
    switch (p.name) {
      case 'disconnected':
        return this.connectStep();
      case 'connecting':
        return html`<h3 data-focus>Connecting…</h3><p>Choose the adapter in the browser dialog.</p>`;
      case 'no-device':
        return html`<h3 data-focus>No light found</h3><p>${p.error}</p><p>Likely causes:</p>
          <ul>${(p.protocol === 'isp' ? ISP_NO_DEVICE_CAUSES : NO_DEVICE_CAUSES).map((c) => html`<li>${c}</li>`)}</ul>
          <p>${HELP_LINK}</p>
          <p class="actions">${key('try again', 'connect', 'primary')}</p>`;
      case 'unsupported':
        return html`<h3 data-focus>This chip is not supported</h3>
          <p>Signature <span class="num">${p.signature}</span>${p.deviceName ? html` (${p.deviceName})` : ''} does not belong to any light in the catalog. Nothing will be written.</p>`;
      case 'locked':
        return html`<h3 data-focus>The light is locked</h3>
          <p>Its lock bits prevent reading memory${p.protocol === 'isp' ? '' : ` (${p.family}, NVM P:${p.nvm})`}, so <strong>no backup can be made</strong>.
          Unlocking erases flash and EEPROM. After that you choose the model by hand and flash it.</p>
          <p class="actions">${key('erase flash and EEPROM without backup', 'erase-locked', 'danger')}
          ${key('leave the light unchanged', 'decline-erase')}</p>`;
      case 'erasing':
        return html`<h3 data-focus>Erasing…</h3><p>Do not remove the adapter.</p>`;
      case 'connected':
        return html`<h3 data-focus aria-labelledby="backup-step-h"><span id="backup-step-h">Back up the light</span>${helpKey('backup:what', 'the backup')}</h3>
          ${helpText('backup:what', html`<p>The page reads ${s.device && protocolOf(s.device) === 'isp' ? 'flash, EEPROM, fuses and lock bits' : 'flash, EEPROM, fuses and user row'} and offers them as a ZIP.</p>`)}
          <p class="hint">Flashing is enabled once the backup is complete.</p>
          <p class="actions">${key('read backup', 'backup', 'primary')}</p>`;
      case 'backing-up':
        return html`<h3>Reading backup…</h3>${progressBar(`reading ${p.section}`, p.progress.done, p.progress.total)}`;
      case 'backup-failed':
        return html`<h3 data-focus>Backup failed</h3><p>${p.error}</p>
          <p>No backup was saved. Check the adapter contact, then try again.</p>
          <p class="actions">${key('read backup again', 'backup', 'primary')}
          ${key('reconnect', 'connect')}</p>`;
      case 'flashing':
        return html`<h3>${p.target.kind === 'update' ? `Flashing ${entryLabel(p.target.entry)}` : 'Restoring backup'}…</h3>
          <p>Do not remove the adapter.</p>${this.stageBar(p)}`;
      case 'verified':
        return html`${this.result(s)}${settingsBlock(s, this.wf, this.settingsOpen)}${this.restoreBlock(s)}${this.backupBlock(s)}`;
      case 'ready':
      case 'failed':
        return html`${this.result(s)}${this.offer(s, p.name === 'ready')}${this.flashBlock(s)}${settingsBlock(s, this.wf, this.settingsOpen)}${this.restoreBlock(s)}${this.backupBlock(s)}`;
      case 'settings-writing':
        return html`<h3 data-focus>Writing settings…</h3><p>Do not remove the adapter.</p>
          ${p.stage === 'write' ? progressBar('writing settings', p.progress.done, p.progress.total) : html`<p class="progress-text">Reading the EEPROM back to compare…</p>`}`;
      case 'settings-failed':
        return html`${this.settingsFailed(s, p)}${this.backupBlock(s)}`;
    }
  }

  /** First step: adapter keys (design D1/D6 of add-isp-usbasp). */
  private connectStep(): Raw {
    const serial = this.opts.serialSupported;
    const usb = !!this.opts.usbSupported;
    const one = this.reuse;
    const keys = html`${serial ? key('UPDI adapter (serial)', 'connect-updi', one ? 'plain' : 'primary') : ''}
      ${usb ? key('USBasp (ISP)', 'connect-usbasp', one || serial ? 'plain' : 'primary') : ''}`;
    return html`<h3 data-focus>Connect the light</h3>
      <p>Place the adapter on the programming pads of the driver in the head. ${HELP_LINK}${helpKey('connect:adapters', 'the adapters')}</p>
      ${helpText('connect:adapters', html`<p>The adapter powers the driver through its VCC pin. UPDI lights (attiny1616, avr32dd20) use a serial UPDI adapter; ISP lights (attiny85, attiny1634) use a USBasp such as the Hank kit.</p>
        ${usb ? html`<p>USBasp: backs up, flashes and verifies ISP lights. ${usbaspDriverNote(this.opts.platform)}</p>` : ''}`)}
      ${one ? html`<p class="actions">${key(one === 'usbasp' ? 'connect the USBasp' : 'connect the UPDI adapter', 'connect-auto', 'primary')}</p><p class="hint">Another adapter:</p>` : ''}
      <p class="actions">${keys}</p>
      ${usb
        ? html`<p class="hint"><span class="tag">experimental</span> USBasp (ISP lights)</p>`
        : html`<p class="hint">ISP lights need a browser with WebUSB (for example Chrome or Edge) to use a USBasp.</p>`}`;
  }

  private stageBar(p: Extract<Phase, { name: 'flashing' }>): Raw {
    const names = { erase: 'chip erase', write: 'writing', verify: 'verifying', fuses: 'checking fuses', settings: 'reading settings' };
    return progressBar(names[p.stage], p.progress.done, p.progress.total);
  }

  /** Display text while there is no device data. */
  private reading(s: State): string {
    const p = s.phase;
    if (p.name === 'connecting') return 'connecting';
    if (p.name === 'locked') return `locked ${p.family ?? s.device?.mcu ?? ''}`.trim();
    if (p.name === 'erasing') return 'erasing';
    if (p.name === 'unsupported') return `unsupported ${p.signature}`;
    return 'no device';
  }

  private displayData(s: State): DisplayData | null {
    if (!s.device) return null;
    const d: DisplayData = {
      mcu: s.device.mcu,
      signature: s.device.signature,
      serial: s.device.serial,
      chipName: s.library?.chip?.name ?? undefined,
      flashBytes: MEMORY_MAPS[s.device.mcu].regions.flash.size,
      experimental: isExperimentalMcu(s.device.mcu),
    };
    const p = s.phase;
    if (p.name === 'verified' && p.target.kind === 'update') {
      // The light now runs what was written, not what the backup said.
      d.modelNumber = p.target.entry.modelNumber;
      d.modelName = p.target.entry.name;
      d.vendor = p.target.entry.vendor;
      d.buildDate = releaseDate(p.target.release) ?? undefined;
      d.buildStatus = { lamp: 'ok', word: `flashed ${p.target.release}` };
      return d;
    }
    const id = s.identification;
    if (id && (id.kind === 'identified' || id.kind === 'not-in-release' || id.kind === 'not-flashable')) {
      d.modelNumber = id.version.modelNumber;
      d.buildDate = id.version.buildDate;
      if (id.version.isDevBuild) d.devSuffix = id.version.devSuffix;
      const rel = s.manifest?.tag;
      if (id.kind === 'identified') {
        d.buildStatus =
          id.status === 'update' ? { lamp: 'up', word: `${rel} available` }
          // a build without a date cannot be compared with the release: no arrow, no "latest"
          : id.status === 'age-unknown' ? { lamp: 'off', word: `commit ${id.version.commit}, age unknown · ${rel} available` }
          : { lamp: 'ok', word: 'latest' };
      } else if (id.kind === 'not-in-release') {
        d.buildStatus = { lamp: 'off', word: `not in ${rel}` };
      }
      if (id.kind !== 'not-in-release') {
        d.modelName = id.entry.name;
        d.vendor = id.entry.vendor;
      }
    }
    // A fork layout names the firmware better than the release entry of the same model number
    // (add-fork-layouts D5); it also names a fork-only model number.
    const st = s.settings;
    if ((st?.kind === 'editable' || st?.kind === 'blocked') && st.fork && (d.modelNumber === undefined || d.modelNumber === st.entry.modelNumber)) {
      d.modelNumber = st.entry.modelNumber;
      d.modelName = st.entry.name;
      d.vendor = st.entry.vendor;
    }
    return d;
  }

  /** The session backup's checksums, collapsed; the ZIP itself is on the status line. */
  private backupBlock(s: State): Raw {
    if (!s.backup) return html``;
    return html`<div class="block quiet">${this.checksums(s.backup)}</div>`;
  }

  private identificationText(id: Identification | null, s: State): Raw {
    const rel = s.manifest?.tag ?? '';
    if (!id) return html``;
    const dev = (v: { isDevBuild: boolean; devSuffix?: string }) => (v.isDevBuild ? html` <span class="tag">development build ${v.devSuffix}</span>` : '');
    switch (id.kind) {
      case 'identified':
        // Model, build and release status are on the display; nothing to restate.
        return html``;
      case 'not-in-release':
        return html`<div class="ident">
          <p>Installed: model <span class="num">${id.version.modelNumber}</span>, ${id.version.commit ? `commit ${id.version.commit}` : `build ${id.version.buildDate}`}${dev(id.version)}.</p>
          ${caution(html`Release ${rel} has no hex for model ${id.version.modelNumber}. No update is offered. Try another release, or choose a model by hand.`)}</div>`;
      case 'not-flashable':
        return html`<div class="ident">
          ${caution(html`${entryLabel(id.entry)} in ${rel} is not offered for browser flashing (its embedded model number did not match MODELS).`)}</div>`;
      case 'manual': {
        let why: Raw | string;
        if (id.reason === 'empty') {
          return html`<div class="ident">${caution(html`<strong>The flash is empty:</strong> no firmware is installed (every byte reads 0xFF, for example after an interrupted update). Choose the light's model below.`)}</div>`;
        }
        if (id.reason === 'mcu-mismatch') {
          why = html`The flash says model <span class="num">${id.version.modelNumber}</span>, but the catalog lists it for ${id.catalogMcu}, not ${s.device?.mcu}. The identification was rejected.`;
        } else if (id.reason === 'ambiguous') {
          why = html`Several version strings were found: ${id.candidates.map((c, i) => html`${i ? ', ' : ''}<span class="num">${c.raw}</span>`)}. The page does not guess.`;
        } else {
          why = 'No Anduril version string was found in the flash (older Anduril or other firmware).';
        }
        return html`<div class="ident">${caution(html`The firmware could not be identified. ${why}`)}</div>`;
      }
    }
  }

  private offer(s: State, focus = false): Raw {
    if (!s.device) return html``;
    const choices = this.wf.choices();
    const other = this.wf.otherModelPending();
    const needsManual = !s.identification || s.identification.kind !== 'identified';
    return html`<section class="block" ${focus ? html`data-focus` : ''}><h3>Firmware</h3>
      ${this.identificationText(s.identification, s)}
      ${s.identification?.kind === 'manual' && s.identification.reason === 'empty'
        ? html`<p class="hint">An empty light cannot blink its model number. If you made a backup earlier, its file names start with the model number, e.g. <span class="num">0281</span>_avr32dd20_…_flash.hex. You can also restore that backup below.</p>`
        : needsManual ? html`<p class="hint">To read the model number from the light: from Off, click the button 15 or more times. The light blinks its model number, then the build date. Each digit is a group of blinks; 0 is one short blink.</p>` : ''}
      ${needsManual ? this.modelSelect(s, choices, 'model', 'choose a model')
        : html`<details class="other-model" id="other-model-details" ${other || this.otherOpen ? 'open' : ''}><summary>flash a different model</summary>
          ${this.modelSelect(s, choices, 'model', 'keep the identified model')}</details>`}
      ${other && !s.otherModelConfirmed ? html`<div class="confirm" role="alert">
        <p>The light identified itself as model <span class="num">${other.identified}</span>, but you chose <span class="num">${other.selected}</span>. Flashing firmware for another light can make it misbehave or not turn on.</p>
        <p class="actions">${key(`flash ${other.selected} instead of ${other.identified}`, 'confirm-other', 'danger')}</p></div>` : ''}
      ${other && s.otherModelConfirmed ? caution(`Confirmed: flashing ${other.selected} instead of ${other.identified}.`) : ''}
    </section>`;
  }

  private modelSelect(s: State, choices: ManifestEntry[], label: string, none: string): Raw {
    return html`<label class="field">${label} (only ${s.device!.mcu} models are listed)
        <select id="manual-select">
          <option value="">${none}</option>
          ${choices.map((e) => html`<option value="${e.file}" ${s.selected?.file === e.file ? 'selected' : ''}>${entryLabel(e)}</option>`)}
        </select></label>`;
  }

  /**
   * Flash key label: the release, which is what changes. The model only when it
   * is not the identified one (chosen by hand, or a different model).
   */
  private flashLabel(s: State): string {
    const sel = s.selected;
    if (!sel) return 'flash';
    const id = s.identification;
    const rel = s.manifest?.tag;
    if (id?.kind === 'identified' && sel.file === id.entry.file && rel) {
      return id.status === 'up-to-date' ? `flash ${rel} again` : `flash ${rel}`;
    }
    const other = this.wf.otherModelPending();
    return other ? `flash ${entryLabel(sel)} (different model)` : `flash ${entryLabel(sel)}`;
  }

  private flashBlock(s: State): Raw {
    const blocker = this.wf.flashBlocker();
    const sel = s.selected;
    return html`<section class="block"><h3 aria-labelledby="flash-step-h"><span id="flash-step-h">Flash</span>${helpKey('flash:why', 'flashing')}</h3>
      ${helpText('flash:why', html`<p>Flashing starts with a chip erase, which also clears the settings (EEPROM). They are not restored from the backup, because the settings layout can change between versions. Fuses are not changed.</p>`)}
      ${caution('Settings are reset to the firmware\'s defaults.')}
      ${sel && isExperimentalMcu(sel.mcu) ? caution(html`<span class="tag">experimental</span> Flashing ${sel.mcu} with this page has not yet been confirmed on real hardware. Keep your backup.`) : ''}
      <p class="actions">${key(this.flashLabel(s), 'flash', s.phase.name === 'failed' ? 'plain' : 'primary', !!blocker)}</p>
      ${blocker ? html`<p class="muted">${blocker}</p>` : ''}</section>`;
  }

  private restoreBlock(s: State): Raw {
    if (!s.backup && !s.lockedPath) return html``;
    const p = s.restorePending;
    return html`<details class="block quiet" id="restore-details" ${p || this.restoreOpen ? 'open' : ''}><summary>Restore a saved backup</summary>
      <p>Choose a backup ZIP saved by this page, or a <code>…_flash.hex</code> from an older backup. Only the flash is written, and only backups for ${s.device?.mcu} are accepted.</p>
      <input type="file" id="restore-file" accept=".zip,.hex">
      ${p ? html`<div class="confirm" role="alert">
        ${p.unknownOrigin
          ? html`<p>Restore the ${p.backupChip}? This light has no serial number, so the page cannot tell whether the backup was taken from it. If it comes from another light, its firmware may not suit this one.</p>
            <p class="actions">${key(`restore the ${p.backupChip}`, 'confirm-restore', 'danger')} ${key('cancel', 'cancel-restore')}</p>`
          : html`<p>${p.label} is a backup of another chip (${p.backupChip}), not of the connected one (${p.connectedChip}). Its firmware may not suit this light.</p>
            <p class="actions">${key(`restore the backup of ${p.backupChip}`, 'confirm-restore', 'danger')} ${key('cancel', 'cancel-restore')}</p>`}</div>` : ''}</details>`;
  }

  /** What to do after a failed write; an ISP reconnect starts a new session (add-isp-flashing D4). */
  private failedAdvice(s: State, kind: 'verify' | 'connection'): Raw {
    if (kind === 'connection' && s.device && protocolOf(s.device) === 'isp') {
      // The recovery group exists only when the pre-write backup is stored (D4).
      const inBrowser = !!s.recovery || keptInBrowser(s);
      const kept = inBrowser
        ? html`The backup taken before flashing stays in this browser with the backups of model ${s.recovery?.modelNumber ?? s.backup?.modelNumber ?? ''}; after reconnecting, the page lists them for this light to restore.`
        : html`<strong>The backup taken before flashing is not kept in this browser.</strong> Save it as a ZIP now, then restore that file after reconnecting.`;
      return html`<p>Press the adapter on and reconnect. This light has no serial number, so the page reads a new backup of it. ${kept}</p>
        ${inBrowser ? '' : html`<p class="actions">${key('save ZIP', 'download-backup', 'primary')}</p>`}`;
    }
    const via = s.device && protocolOf(s.device) === 'isp' ? 'the USBasp' : 'UPDI';
    return html`<p>The light can still be reached over ${via}. ${kind === 'connection' ? 'Reconnect, then flash again or restore the backup.' : 'Flash again or restore the backup.'} The backup and the chosen hex are kept.</p>`;
  }

  /** A settings write that did not verify or lost the connection (add-eeprom-editor 5.2). */
  private settingsFailed(s: State, p: Extract<Phase, { name: 'settings-failed' }>): Raw {
    // Reconnecting reads a new backup; the one from before the write must not get lost.
    const safe = s.zipSaved || keptInBrowser(s);
    return html`<div class="result bad" role="alert" data-focus><h3><span class="lamp fault" aria-hidden="true"></span>${p.kind === 'verify' ? 'Settings write failed' : 'Writing settings was interrupted'}</h3>
      <p>${p.error}</p>
      ${p.retry ? html`<p><strong>${p.retry}</strong></p>` : ''}
      <p>The settings on the light are now not known. Your changes are kept.
        ${p.kind === 'verify'
          ? '"Retry write" writes again on this connection what still differs, without another review.'
          : '"Retry write" reconnects the same light, reads a new backup and writes what is still missing, without another review.'}
        "Reconnect" reads a new backup and puts your changes back in the editor, to review them first.
        ${safe ? (keptInBrowser(s) ? 'The backup from before the write stays in this browser.' : 'The backup from before the write is in the ZIP you saved.')
          : html`<strong>The backup from before the write is not kept in this browser.</strong> Save it as a ZIP first.`}</p>
      <p class="actions">${safe ? '' : html`${key('save ZIP', 'download-backup', 'primary')} `}${key('retry write', 'retry-settings', safe ? 'primary' : 'plain')}
        ${key('reconnect', 'connect')}</p></div>`;
  }

  private result(s: State): Raw {
    const p = s.phase;
    if (p.name === 'verified') {
      const what = p.target.kind === 'update' ? `${entryLabel(p.target.entry)} from ${p.target.release}` : `the backup (${p.target.label})`;
      return html`<div class="result ok" role="status" data-focus><h3><span class="lamp ok" aria-hidden="true"></span>Done: flashed and verified</h3>
        <p>The light now runs ${what}. The flash was read back and matches.</p>
        <p>${p.fusesUnchanged === true ? 'Fuses are unchanged.' : p.fusesUnchanged === false ? html`<strong>Fuses differ from the backup.</strong> The page never writes fuses; compare the fuse backup with avrdude.` : 'Fuses were not compared (no backup of this light).'}</p>
        <p>${settingsAfterFlash(s)}</p>
        <p class="actions">${key('flash something else', 'choose-again')}</p></div>`;
    }
    if (p.name === 'failed') {
      return html`<div class="result bad" role="alert" data-focus><h3><span class="lamp fault" aria-hidden="true"></span>${p.kind === 'verify' ? 'Verify failed' : 'Flashing was interrupted'}</h3>
        <p>${p.error}</p>
        ${this.failedAdvice(s, p.kind)}
        <p class="actions">${p.kind === 'connection' ? html`${key('reconnect', 'connect', 'primary')}` : ''}
        ${key('flash again', 'flash')}
        ${s.recovery?.reconnected ? key('restore backup from before the write', 'restore-session')
          : s.backup ? key('restore backup', 'restore-session') : ''}</p></div>`;
    }
    return html``;
  }
}

/** The result's settings line after a flash (add-settings-after-flash D4). */
function settingsAfterFlash(s: State): string {
  const k = s.settings?.kind;
  if (k === 'editable' || k === 'checking') return 'Settings are reset to the firmware\'s defaults; you can change them below.';
  if (k === 'error') return 'Settings are reset to defaults.';
  return 'Settings are reset to defaults; reconnect to see them.';
}

/** The edit a settings select or checkbox stands for (add-settings-semantics D5), or null. */
export function settingEdit(t: HTMLSelectElement | HTMLInputElement): SettingEdit | null {
  const n = Number(t.value);
  switch (t.dataset.control) {
    case 'set': return { set: n };
    case 'hi': return { hi: n };
    case 'lo': return { lo: n };
    case 'bit': return t instanceof HTMLInputElement ? { bit: Number(t.dataset.bit), on: t.checked } : null;
    // "level" keeps a level: the light's, else the build default's, else 1 (data-level)
    case 'tactical': return { set: t.value === 'level' ? Number(t.dataset.level) : n };
    default: return null;
  }
}
