/**
 * What `<anduril-light>` shows (add-embeddable-widget, spec "What the component shows"): the
 * page's display, status line and keys (`src/ui/panel.ts`), the step with its progress, the
 * confirmation, the notice and the result. Pure: state in, HTML out.
 */
import { display, key, lampWord, notice, statusLine, type DisplayData, type StatusLineInput } from '../ui/panel';
import { html, type Raw } from '../ui/dom';
import { ISP_NO_DEVICE_CAUSES, NO_DEVICE_CAUSES } from '../ui/advice';
import { extractVersion } from '../lib/version';
import { NO_LAYOUT_WARNING, type ByteConfirmation, type Identified, type SessionState, type VersionCheck } from '../core/session';
import { sourceLabel } from '../lib/manifest';
import { writeCheck, writeCheckText } from '../lib/write-check';

export interface ViewInput {
  state: SessionState;
  /** UPDI ports (Web Serial, or WebUSB on Android) and WebUSB available in this browser. */
  apis: { serial: boolean; usb: boolean; android?: boolean };
  /** A call waits for the user to choose the adapter with a connect key (D4). */
  waitingForConnect: boolean;
  /** An operation runs (the confirmation waits for the user). */
  busy: boolean;
  /** The document's host name (`location.hostname`); empty for a page without one (D4). */
  host?: string;
  /** False right after a confirmation appears: its keys are not yet pressable (a double click on the host's button must not confirm). */
  armed?: boolean;
}

export const UNSUPPORTED_TEXT =
  'This browser cannot reach a light: it has neither Web Serial nor WebUSB. Use Chrome or Edge (UPDI and ISP lights) or a recent Firefox (UPDI lights only).';

/** On Android the UPDI adapter is reached over WebUSB (add-android-updi-webusb D2). */
export const ANDROID_UNSUPPORTED_TEXT =
  'This browser cannot reach a light: on Android, flashing needs a browser with WebUSB. Use Chrome.';

/** Display data of the connected light, from the session device, backup and build match. */
export function displayData(s: SessionState): DisplayData | null {
  const d = s.device;
  if (!d) return null;
  const out: DisplayData = { mcu: d.mcu, signature: d.signature, flashBytes: d.flashBytes, serial: d.protocol === 'isp' ? undefined : d.serial };
  if (s.backup) {
    const v = extractVersion(s.backup.sections.flash.data);
    if (v.status === 'found') {
      out.modelNumber = v.version.modelNumber;
      out.buildDate = v.version.buildDate;
      out.devSuffix = v.version.devSuffix;
    }
    if (s.match?.kind === 'matched') {
      out.modelNumber = s.match.entry.modelNumber;
      out.modelName = s.match.entry.name;
      out.vendor = s.match.entry.vendor;
    }
  }
  return out;
}

function readingWord(s: SessionState): string {
  const p = s.phase.name;
  if (p === 'connecting') return 'connecting';
  if (s.notice?.code === 'locked') return 'locked';
  return 'no device';
}

function progressBar(label: string, done: number, total: number): Raw {
  const p = total > 0 ? Math.round((done / total) * 100) : 0;
  // The width is set through the CSSOM after rendering (no inline style: host CSPs may forbid it).
  return html`<div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p}" aria-label="${label}">
    <div class="progress-fill" data-width="${p}"></div></div><p class="progress-text">${label}: ${p} %</p>`;
}

function statusOf(v: ViewInput): Raw {
  const s = v.state;
  // Nothing tried yet (or started over); after a failed connect the adapter lamp says why.
  if (!s.device && !s.backup && s.phase.name === 'idle' && !s.adapter) return html``;
  const p = s.phase;
  const link: StatusLineInput['link'] = p.name === 'connecting' ? 'connecting'
    : s.notice?.code === 'no-light' ? 'no-light'
      : s.notice?.code === 'locked' ? 'locked'
        : p.name === 'failed' && p.code === 'connection' ? 'lost'
          : s.device ? 'connected' : 'lost';
  const i: StatusLineInput = { link, busy: v.busy && p.name !== 'confirming', protocol: s.adapter ?? undefined };
  if (s.backup) {
    i.zipSaved = s.zipSaved;
    if (s.keep) i.keep = s.keep.kind === 'kept' ? { lamp: 'ok', word: s.keep.word } : { lamp: 'fault', word: `not kept by the page: ${s.keep.message}` };
  }
  return statusLine(i);
}

function connectKeys(v: ViewInput, waiting: boolean): Raw {
  const keys = [
    v.apis.serial ? key('UPDI adapter (serial)', 'connect-updi', waiting ? 'primary' : 'plain') : '',
    v.apis.usb ? key('USBasp (ISP)', 'connect-usbasp') : '',
  ];
  return html`<p class="actions">${keys}${waiting ? key('cancel', 'connect-cancel') : ''}</p>`;
}

function step(v: ViewInput): Raw {
  const s = v.state;
  const p = s.phase;
  if (!v.apis.serial && !v.apis.usb) return html`<p>${v.apis.android ? ANDROID_UNSUPPORTED_TEXT : UNSUPPORTED_TEXT}</p>`;
  if (v.waitingForConnect) {
    return html`<h3>Connect the light</h3><p>Choose the adapter the light is connected to. The browser then asks which device to use.</p>${connectKeys(v, true)}`;
  }
  switch (p.name) {
    case 'connecting':
      return html`<h3>Connecting…</h3><p>Choose the adapter in the browser dialog.</p>`;
    case 'reading':
      return p.section === 'catalog'
        ? html`<h3>Identifying the build…</h3><p class="progress-text">Comparing the flash with the firmware catalog.</p>`
        : html`<h3>Reading the light…</h3>${progressBar(`reading ${p.section}`, p.progress.done, p.progress.total)}`;
    case 'confirming': {
      const host = pageName(v.host);
      const keys = confirmKeys(v.armed !== false);
      if (p.bytes) return byteConfirmation(p.bytes, p.version, host, backupHint(s, host), keys);
      const n = `${p.changes.length} ${p.changes.length === 1 ? 'setting' : 'settings'}`;
      return html`<div class="confirm" role="group" aria-label="confirm the settings write">
        <h3>${p.version ? `Write ${n} from ${host} to the light?` : `Write ${n} to the light?`}</h3>
        ${p.version ? attribution(p.version, p.note ?? null, host) : ''}
        <ul class="changes">${p.changes.map((c) => html`<li><strong>${c.text.label}</strong> ${c.text.from} → ${c.text.to}</li>`)}</ul>
        ${backupHint(s, host)}
        ${keys}</div>`;
    }
    case 'writing':
      return html`<h3>Writing settings…</h3>${progressBar('writing settings', p.progress.done, p.progress.total)}<p class="hint">Do not remove the adapter.</p>`;
    case 'verifying':
      return html`<h3>Writing settings…</h3>${progressBar('reading the EEPROM back to compare', p.progress.done, p.progress.total)}`;
    case 'failed':
      return html`<div class="result bad"><h3>${lampWord('fault', p.code === 'verify' ? 'settings not verified' : 'connection lost')}</h3>
        <p class="hint">${s.backup ? 'Save the backup taken before the write: it holds the previous settings.' : 'Reconnect the light and try again.'}</p></div>`;
    case 'ready':
      if (s.written !== null && s.writtenBytes) {
        return html`<div class="result ok"><h3>${lampWord('ok', `${s.written} ${s.written === 1 ? 'byte' : 'bytes'} written and verified`)}</h3>
          <p>The light starts with them after it is disconnected.</p></div>`;
      }
      if (s.written !== null) {
        return html`<div class="result ok"><h3>${lampWord('ok', 'settings written and verified')}</h3>
          <p>${s.written} ${s.written === 1 ? 'change' : 'changes'}. The light starts with them after it is disconnected.</p></div>`;
      }
      return s.backup ? readHint(s) : html``;
    case 'idle':
      return html`${connectKeys(v, false)}${s.notice?.code === 'no-light' ? noLightAdvice(s) : ''}`;
  }
}

/** `0x00–0x0F, 0x22`: the offsets of the changed bytes as ranges (add-host-layout-write D4). */
export function offsetRanges(offsets: number[]): string {
  const h = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;
  const out: string[] = [];
  for (let i = 0; i < offsets.length;) {
    let j = i;
    while (j + 1 < offsets.length && offsets[j + 1] === offsets[j] + 1) j++;
    out.push(i === j ? h(offsets[i]) : `${h(offsets[i])}–${h(offsets[j])}`);
    i = j + 1;
  }
  return out.join(', ');
}

/** The page as the confirmations name it: its host name, or "this page" without one (D4). */
function pageName(host: string | undefined): string {
  return host?.trim() || 'this page';
}

/** The confirmation's keys; not pressable until armed. */
function confirmKeys(armed: boolean): Raw {
  return html`<p class="actions">${key('write', 'confirm-write', 'primary', !armed)}${key('cancel', 'confirm-cancel')}</p>`;
}

/**
 * How the user gets back (add-host-layout-write review): the backup is only kept while the page is
 * open unless saved as a ZIP or kept by the page; a factory reset gives the defaults, not their settings.
 */
function backupHint(s: SessionState, host: string): Raw {
  if (s.zipSaved) return html`<p class="hint">Your current settings are in the backup ZIP you saved.</p>`;
  if (s.keep?.kind === 'kept') return html`<p class="hint">${host} kept a backup of your current settings (${s.keep.word}). Press "save ZIP" to keep your own copy.</p>`;
  return html`<p class="hint">Press "save ZIP" first to keep your current settings: the backup read before this write is kept only while this page is open. Without it, the only way back is a factory reset, which restores the firmware's defaults, not your settings.</p>`;
}

/** The version check when it did not match (`warn` mode): the light's side only; the page's is in the attribution. */
function versionLine(v: VersionCheck): string {
  return v.light
    ? `Your light runs different firmware: ${v.light.model} ${v.light.build}.`
    : 'Your light does not report its firmware version, so the flasher cannot tell whether these settings fit.';
}

/** Who supplied the image, the version line when it did not match, and the host's note (D4 lines 2, 3, 5). */
function attribution(v: VersionCheck, note: string | null, host: string): Raw {
  return html`<p>${host} says these settings are for firmware ${v.madeFor.model} ${v.madeFor.build}.</p>
    ${v.outcome !== 'match' ? html`<p class="warn">${versionLine(v)}</p>` : ''}
    ${note !== null ? html`<p class="hint">Note from ${host}:</p><blockquote class="note">${note}</blockquote>` : ''}`;
}

function catalogBuild(i: { model: string; name: string; source: string }): string {
  return `${i.model} ${i.name}${i.source ? `, ${i.source}` : ''}`;
}

/** How the light was identified (D4 line 4, neutral hint). */
function identifiedHint(i: Identified): string {
  switch (i.kind) {
    case 'known':
    case 'no-layout': return `Identified as ${catalogBuild(i)}.`;
    case 'version-only': return `Identified only by its version string ${i.versionString}.`;
    case 'no-version': return 'The firmware could not be identified: the light does not report its version.';
  }
}

/**
 * The layout line (D4 line 4): in `advise` a warning for a build the flasher has no layout for, or
 * for failed checks; in `skip` none. Then the neutral identification hint, unless the failed
 * checks' line already names the catalog build.
 */
function layoutLine(b: ByteConfirmation, host: string): Raw {
  const i = b.identified;
  const hint = html`<p class="hint">${identifiedHint(i)}</p>`;
  if (b.layoutMode === 'skip' || !b.warnings.length) return hint;
  if (b.warnings.length === 1 && b.warnings[0] === NO_LAYOUT_WARNING) {
    return html`<p class="warn">The flasher does not know where this firmware keeps its settings, so it cannot check what ${host} changes. Write only if you trust ${host}.</p>${hint}`;
  }
  const known = i.kind === 'known';
  const lead = known
    ? `The flasher found problems with these settings for ${i.model} ${i.name}${i.source ? ` (${i.source})` : ''}:`
    : 'The flasher could not check these settings:';
  return html`<div class="warn"><p>${lead}</p><ul class="warnings">${b.warnings.map((w) => html`<li>${w}</li>`)}</ul>
    <p>${known ? `Write only if ${host} told you to expect this.` : `Write only if you trust ${host}.`}</p></div>
    ${known ? '' : hint}`;
}

/** The confirmation of a write without the flasher's layout (add-host-layout-write D4). */
function byteConfirmation(b: ByteConfirmation, version: VersionCheck | undefined, host: string, backup: Raw, keys: Raw): Raw {
  const n = b.bytes.length;
  const v: VersionCheck = version ?? { outcome: 'match', madeFor: b.madeFor, light: null };
  return html`<div class="confirm" role="group" aria-label="confirm the EEPROM write">
    <h3>Write ${n} ${n === 1 ? 'byte' : 'bytes'} of settings from ${host} to the light?</h3>
    <p>${host} says these settings are for firmware ${b.madeFor.model} ${b.madeFor.build}.</p>
    ${v.outcome !== 'match' ? html`<p class="warn">${versionLine(v)}</p>` : ''}
    ${layoutLine(b, host)}
    ${b.note !== null
      ? html`<p class="hint">Note from ${host}:</p><blockquote class="note">${b.note}</blockquote>`
      : html`<p class="hint">${host} did not say what this changes.</p>`}
    <p class="hint small">${n === 1 ? 'Byte' : 'Bytes'} at <span class="num">${offsetRanges(b.bytes.map((x) => x.offset))}</span></p>
    ${backup}
    ${keys}</div>`;
}

/** After reading: whether the build is known, and how (add-defaults-match D6, D7). */
function readHint(s: SessionState): Raw {
  const m = s.match;
  if (m?.kind !== 'matched') return html`<p class="hint">The light is read. The flasher does not know where this firmware keeps its settings.</p>`;
  if (m.evidence === 'identical') return html`<p class="hint">The light is read.</p>`;
  const which = html`matched by default values, not by an identical build: ${m.entry.modelNumber} ${m.entry.name} from ${sourceLabel(m.manifest)}`;
  const fits = writeCheck(m.layout, s.eeprom ?? s.backup!.sections.eeprom.data, m.evidence);
  if (!fits.writable) return html`<p class="hint">The light is read. Its firmware was ${which}. Its settings cannot be written: ${writeCheckText(fits)}</p>`;
  return html`<p class="hint">The light is read.</p><p class="hint"><span class="tag">experimental</span> Its firmware was ${which}. Keep the backup.</p>`;
}

function noLightAdvice(s: SessionState): Raw {
  const causes = s.adapter === 'isp' ? ISP_NO_DEVICE_CAUSES : NO_DEVICE_CAUSES;
  return html`<p>Likely causes:</p><ul>${causes.map((c) => html`<li>${c}</li>`)}</ul>`;
}

/** The whole view inside the shadow root. */
export function view(v: ViewInput): Raw {
  const s = v.state;
  // The result of a write is the result panel; the same words in the notice would repeat it.
  const shownNotice = s.notice && !(s.phase.name === 'ready' && s.written !== null) ? notice(s.notice) : '';
  return html`<div class="root" part="panel">
    ${display(displayData(s), readingWord(s))}
    ${statusOf(v)}
    <div class="step" aria-live="polite">${step(v)}</div>
    ${shownNotice}
  </div>`;
}
