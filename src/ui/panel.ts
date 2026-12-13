/**
 * Front-panel parts: keys and the display readout. Pure string templates,
 * tested in tests/panel.test.ts.
 */
import { blinkBuild, blinkReadout } from './blink';
import { html, type Raw } from './dom';

export type KeyKind = 'primary' | 'danger' | 'plain';

export function key(label: string, action: string, kind: KeyKind = 'plain', disabled = false): Raw {
  return html`<button type="button" class="${kind === 'plain' ? '' : kind}" data-action="${action}" ${disabled ? 'disabled' : ''}>${label}</button>`;
}

export interface DisplayData {
  mcu: string;
  signature: string;
  /** Flash size in bytes. */
  flashBytes?: number;
  /** From the identified version string; absent until identified. */
  modelNumber?: string;
  /** Catalog name of that model, e.g. `hank-lume-x1`, and its vendor (`hank`). */
  modelName?: string;
  vendor?: string;
  buildDate?: string;
  devSuffix?: string;
  /** How the installed build compares with the release: a lamp and a word. */
  /** `up`: an amber up arrow, for an update waiting to be flashed (a lamp here would read as a blink dot). */
  buildStatus?: { lamp: LampKind | 'up'; word: string };
  experimental?: boolean;
  /** Name the user gave this chip in the backup library. */
  chipName?: string;
  /** Chip serial number (hex); null = could not be read; undefined = not shown. */
  serial?: string | null;
}

/** Serial number in groups of four hex digits, so it can be read and compared. */
export function formatSerialGroups(serial: string): string {
  return serial.match(/.{1,4}/g)!.join(' ');
}

const THIN = ' ';

/** Byte count with its unit: 16 KiB, 512 B. */
export function formatBytes(n: number): string {
  return n >= 1024 && n % 1024 === 0 ? `${n / 1024}${THIN}KiB` : `${n}${THIN}B`;
}

/** `hank-lume-x1` -> vendor `hank` set apart, then `lume-x1`. */
function modelName(name: string, vendor?: string): Raw {
  const rest = vendor && name.startsWith(`${vendor}-`) ? name.slice(vendor.length + 1) : null;
  return rest ? html`<span class="display-vendor">${vendor}</span> ${rest}` : html`${name}`;
}

/**
 * The device readout. Without device data it shows a neutral reading, by default
 * "no device" (or e.g. "locked", "connecting").
 */
export function display(d: DisplayData | null, reading = 'no device'): Raw {
  if (!d) {
    return html`<div class="display" role="group" aria-label="device readout">
      <span class="display-model-none" aria-hidden="true">----</span>
      <span class="display-empty">${reading}</span></div>`;
  }
  return html`<div class="display" role="group" aria-label="device readout">
    <div class="display-blinks">
      <p class="display-caption">model</p>
      ${d.modelNumber ? blinkReadout(d.modelNumber) : html`<span class="display-model-none" aria-hidden="true">----</span><span class="visually-hidden">model not read yet</span>`}
      ${d.buildDate ? html`<p class="display-caption">build</p>${blinkBuild(d.buildDate)}` : ''}
    </div>
    <dl class="readout">
      ${d.chipName ? html`<dt>name</dt><dd>${d.chipName}</dd>` : ''}
      ${d.modelNumber ? html`<dt>model</dt><dd>${d.modelName ? modelName(d.modelName, d.vendor) : 'not in catalog'}</dd>` : ''}
      <dt>mcu</dt><dd>${d.mcu}${d.experimental ? html` <span class="tag">experimental</span>` : ''}</dd>
      <dt>signature</dt><dd>${d.signature}</dd>
      ${d.serial !== undefined ? html`<dt>serial</dt><dd class="serial">${d.serial ? formatSerialGroups(d.serial) : 'not identified'}</dd>` : ''}
      ${d.flashBytes ? html`<dt>flash</dt><dd>${formatBytes(d.flashBytes)}</dd>` : ''}
      ${d.buildDate ? html`<dt>build</dt><dd class="build">${d.buildStatus ? buildStatusWord(d.buildStatus.lamp, d.buildStatus.word) : d.buildDate}${d.devSuffix ? html` <span class="tag">development build ${d.devSuffix}</span>` : ''}</dd>` : ''}
    </dl></div>`;
}

// ---------------------------------------------------------------- lamps with words

export type LampKind = 'ok' | 'active' | 'fault' | 'off';

/** A lamp in its bezel plus the status word: status never by colour alone. */
export function lampWord(kind: LampKind, word: string | Raw): Raw {
  return html`<span class="lamp-word"><span class="lamp ${kind === 'off' ? '' : kind}" aria-hidden="true"></span><span>${word}</span></span>`;
}

function buildStatusWord(lamp: LampKind | 'up', word: string): Raw {
  return lamp === 'up'
    ? html`<span class="lamp-word"><span class="up-arrow" aria-hidden="true"></span><span>${word}</span></span>`
    : lampWord(lamp, word);
}

// ---------------------------------------------------------------- status line

export type LinkState = 'connecting' | 'connected' | 'lost' | 'no-light' | 'unsupported' | 'locked';

export interface StatusLineInput {
  link: LinkState;
  /** Backup of this session: absent before it is read. */
  /** `byModel`: kept in a model group (ISP light, no serial number; add-isp-usbasp D8). */
  backup?: { kept: true; unchanged: boolean; byModel?: boolean } | { kept: false; word: string };
  /** The host page's keeping of the backup (the widget's keep lamp, add-embeddable-widget D10); absent on the page. */
  keep?: { lamp: LampKind; word: string };
  /** Whether the session backup was saved as a ZIP; absent without a backup. */
  zipSaved?: boolean;
  /** "start over" disabled (while the light is read, written or the port is chosen). */
  busy: boolean;
  /** Which link is connected; default UPDI. */
  protocol?: 'updi' | 'isp';
}

const LINK: Record<LinkState, [LampKind, string]> = {
  connecting: ['active', 'connecting'],
  connected: ['ok', 'UPDI connected'],
  lost: ['off', 'connection lost'],
  'no-light': ['off', 'no light found'],
  unsupported: ['off', 'chip not supported'],
  locked: ['off', 'light locked'],
};

/**
 * Fixed line under the readout (design D2): link, backup kept, ZIP saved, and the
 * standing keys "save ZIP" and "start over".
 */
export function statusLine(i: StatusLineInput): Raw {
  const [lamp, linkWord] = LINK[i.link];
  const word = i.link === 'connected' && i.protocol === 'isp' ? 'USBasp connected' : linkWord;
  const b = i.backup;
  return html`<div class="status-line" role="group" aria-label="status of this session">
    <p class="status-lamps">${lampWord(lamp, word)}
      ${b ? (b.kept
        ? lampWord('ok', html`kept in this browser${b.byModel ? ' by model' : ''}${b.unchanged ? ' (unchanged)' : ''} <a href="#backups" class="status-link">${b.byModel ? 'backups of this model' : 'backups of this light'}</a>`)
        : lampWord('off', b.word)) : ''}
      ${i.keep ? lampWord(i.keep.lamp, i.keep.word) : ''}
      ${i.zipSaved !== undefined ? lampWord(i.zipSaved ? 'ok' : 'off', i.zipSaved ? 'ZIP saved' : 'ZIP not saved') : ''}</p>
    <p class="status-keys">${i.zipSaved !== undefined ? key('save ZIP', 'download-backup') : ''}
      ${key('start over', 'start-over', 'plain', i.busy)}</p>
  </div>`;
}

// ---------------------------------------------------------------- checksums

/**
 * Fingerprint mark (design D8): the first 16 bits of a SHA-256 as a 2 × 8 strip of
 * filled and empty cells, in the text colour only. Helps to tell rows apart at a glance;
 * the hex digits next to it stay the identifier.
 */
export function fingerprint(sha256Hex: string): Raw {
  const bits = parseInt(sha256Hex.slice(0, 4), 16);
  const cells = Array.from({ length: 16 }, (_, i) => ((bits >> (15 - i)) & 1 ? html`<i class="on"></i>` : html`<i></i>`));
  return html`<span class="fp" role="img" aria-label="fingerprint">${cells}</span>`;
}

/** Short checksum: fingerprint mark plus the first 8 hex digits. */
export function shortSum(label: string, sha256Hex: string): Raw {
  return html`<span class="sum">${label} ${fingerprint(sha256Hex)}<span class="num">${sha256Hex.slice(0, 8)}</span></span>`;
}

/** Full SHA-256 per section, collapsed until opened (design D9). */
export function checksumDetails(sections: Record<string, { sha256: string }>, summary = 'checksums', note?: string): Raw {
  return html`<details class="sums"><summary>${summary}</summary>
    ${note ? html`<p class="hint">${note}</p>` : ''}
    <dl class="sums-list">${Object.entries(sections).map(([name, s]) => html`<dt>${name}.hex</dt><dd class="sha">SHA-256 ${s.sha256}</dd>`)}</dl></details>`;
}

// ---------------------------------------------------------------- notices

export interface NoticeInput {
  level: 'fault' | 'info';
  text: string;
}

/**
 * A notice by level (design D3): faults in a fault frame with lamp and status word
 * ("refused" lifted from a "Refused:" prefix, else "error"); information quiet.
 */
export function notice(n: NoticeInput): Raw {
  if (n.level === 'info') return html`<p class="notice info" role="status">${n.text}</p>`;
  const refused = /^Refused:\s*/.exec(n.text);
  const word = refused ? 'refused' : 'error';
  const text = refused ? n.text.slice(refused[0].length) : n.text;
  return html`<div class="notice fault" role="alert"><span class="lamp fault" aria-hidden="true"></span>
    <p><strong class="notice-word">${word}</strong> ${text}</p></div>`;
}

/**
 * A caution (quiet-explanations D4): a consequence or risk to know before acting, in an amber
 * frame with the active lamp and the word "caution". A standing condition of the step, not an
 * event: no alert role, and the views do not scroll to it.
 */
export function caution(content: Raw | string): Raw {
  return html`<div class="notice caution"><span class="lamp active" aria-hidden="true"></span>
    <p><strong class="notice-word">caution</strong> ${content}</p></div>`;
}
