/**
 * Workflow state machine (design D6).
 *
 *   disconnected -> connected(signature) -> backedUp -> identified | manual
 *                -> offered -> flashing -> verified | failed
 *   locked -> eraseConfirmed -> manual
 *
 * The UI renders from `state` and calls the action methods; every action checks that
 * it is allowed in the current state, so the spec's ordering and gating rules
 * (backup before write, MCU check, confirmation for another model, locked path)
 * hold no matter what the UI does.
 */
import type { Mcu } from '../lib/mcu';
import type { AnyReleaseManifest, EepromLayout, ForkOrigin, LayoutEvidence, LayoutOnlyEntry, ManifestEntry, ReleaseManifest } from '../lib/manifest';
import { matchBuild, type CatalogSource } from '../lib/build-match';
import { decode, diff, planWrite, type Change, type Values } from '../lib/settings';
import { writeCheck, writeCheckText } from '../lib/write-check';
import { writeSettingsBlock } from '../core/settings-write';
import {
  describeChange, elementInfo, favouriteLabel, favouriteValueText, findFavourite, fromFavourite, toFavourite, validate, valueOf,
  type ChangeText, type Favourite,
} from '../lib/settings-model';
import { withFavourite, withoutFavourite, type FavouritesHub } from '../lib/favourites';
import { unknownBuildIssueUrl } from '../lib/issue-link';
import { matchFingerprints, type FingerprintMatch } from '../lib/fingerprints';
import { isBrowserFlashable, sourceLabel } from '../lib/manifest';
import { extractVersion } from '../lib/version';
import { sha256Hex } from '../lib/hash';
import { formatSeen, isZip, mcuFromBackupFileName, readBackupZip, type Backup, type BackupSection } from '../lib/backup';
import type { Persistence, PersistenceStatus } from '../lib/persistence';
import { libraryKey, loadBackup, type BackupLibrary, type PutInput, type StoredChip, type StoredState } from '../lib/library';
import { parseIntelHex } from '../lib/ihex';
import { LibraryStore, touches } from '../lib/library-store';
import { identify, identifiedModelNumber, manualChoices, type Identification } from './identify';
import { MEMORY_MAPS, formatSerial, formatSignature, knownDeviceName, mcuForSignature, regionOf, type Protocol } from './memory-map';
import { AdapterError, NoDeviceError, type Programmer } from './programmer';
import { isReadProtected } from './usbasp-programmer';
import type { AdapterChoice } from './adapter';

export type StepId = 'connect' | 'backup' | 'identify' | 'offer' | 'flash' | 'verify';
export const STEPS: readonly StepId[] = ['connect', 'backup', 'identify', 'offer', 'flash', 'verify'];
export type StepStatus = 'done' | 'active' | 'pending';

export interface Device {
  mcu: Mcu;
  signature: string;
  /** Factory serial number as uppercase hex; null when it could not be read (chip not identified). */
  serial: string | null;
}

/** How the page talks to a device's MCU: serial UPDI or ISP through a USBasp. */
export function protocolOf(device: Pick<Device, 'mcu'>): Protocol {
  return MEMORY_MAPS[device.mcu].protocol;
}

/**
 * Library key of the connected light: MCU plus serial number; for an ISP light MCU plus the
 * model number of the backup read (add-isp-usbasp D8), so null until that backup exists.
 */
export function chipIdOf(device: Pick<Device, 'mcu' | 'serial'>, modelNumber: string | null = null): string | null {
  return libraryKey({ mcu: device.mcu, serial: device.serial, modelNumber });
}

export const DIFFERENT_LIGHT_NOTICE =
  'A different light is connected. The backup and firmware choice of the previous light were discarded; a new backup of this light is read before flashing.';

export const SERIAL_UNREADABLE_NOTICE =
  'This chip cannot be identified: its serial number could not be read. The backup is still read and can be downloaded, but it is not kept in this browser.';

/** ISP MCUs have no factory serial number (not a read failure; spec firmware-identification). */
export const ISP_NO_SERIAL_NOTICE =
  'This MCU has no serial number, so this light cannot be told apart from other lights of the same model. Its backup is kept in this browser under the model number of its firmware, together with the backups of other lights of that model.';

/** An ISP backup without a model number has no library key (D8). */
export const ISP_NO_MODEL_NOTICE =
  'No model number was found in the flash of this light, and its MCU has no serial number, so the backup is not kept in this browser. Save it as a ZIP to keep it.';

/** Shown after reconnecting an ISP light whose write failed (add-isp-flashing D4). */
export function recoveryNotice(modelNumber: string): string {
  return `The last write to this light did not finish. The backups of model ${modelNumber} from before that write are listed below; "restore backup" writes the one taken just before it. The backup read now is not kept in this browser; save it as a ZIP if you need it.`;
}

/** The stored backup of an ISP light from before a failed write (add-isp-flashing D4). */
export interface Recovery {
  /** Library group (MCU plus model number) and the stored state of the pre-write backup. */
  chipId: string;
  contentId: string;
  mcu: Mcu;
  modelNumber: string;
  /** The light was reconnected since: the session backup is a read of the half-written flash. */
  reconnected: boolean;
}

export interface Progress {
  done: number;
  total: number;
}

/** What is being written: a catalog entry or a flash backup. */
export type FlashTarget =
  | { kind: 'update'; entry: ManifestEntry; release: string }
  | { kind: 'restore'; label: string; data: Uint8Array };

export type Phase =
  | { name: 'disconnected' }
  | { name: 'connecting' }
  | { name: 'no-device'; error: string; protocol?: Protocol }
  | { name: 'unsupported'; signature: string; deviceName: string | null }
  | { name: 'locked'; protocol: Protocol; family?: string; nvm?: string }
  | { name: 'erasing' }
  | { name: 'connected' }
  | { name: 'backing-up'; section: BackupSection; progress: Progress }
  | { name: 'backup-failed'; error: string }
  | { name: 'ready' }
  | { name: 'flashing'; target: FlashTarget; stage: 'erase' | 'write' | 'verify' | 'fuses' | 'settings'; progress: Progress }
  | { name: 'verified'; target: FlashTarget; fusesUnchanged: boolean | null }
  | { name: 'failed'; target: FlashTarget; kind: 'verify' | 'connection'; error: string }
  /** Settings write (add-eeprom-editor D7). */
  | { name: 'settings-writing'; stage: 'write' | 'verify'; progress: Progress }
  /** `retry`: a "retry write" found no light (retry-settings-write D4). */
  | { name: 'settings-failed'; kind: 'verify' | 'connection'; error: string; retry?: string };

/** A change waiting for confirmation, with its text by meaning (add-settings-semantics D4). */
export interface PendingChange extends Change {
  text: ChangeText;
}

/**
 * An edit from a control, on one field element's raw number (add-settings-semantics D4): a whole
 * value (number input, select), one nibble of a packed byte, or one bit of a mask.
 */
export type SettingEdit = { set: number } | { hi: number } | { lo: number } | { bit: number; on: boolean };

/** One favourite in the apply report, by meaning. */
export interface ReportItem {
  label: string;
  value: string;
  /** Why it was left out (not available items only). */
  reason?: string;
}

/** The result of applying favourites to the editor (add-favourite-settings D6). */
export interface ApplyReport {
  applied: ReportItem[];
  alreadySet: ReportItem[];
  notAvailable: ReportItem[];
}

/** The settings editor of the session (add-eeprom-editor D7). */
/** `{ fork }` of a fork manifest, else nothing (add-fork-layouts D5). */
const forkOf = (m: AnyReleaseManifest): { fork?: ForkOrigin } => ('fork' in m && m.fork ? { fork: m.fork } : {});

export type SettingsState =
  | { kind: 'checking' }
  | {
    kind: 'editable';
    /** A layout-only entry (no hex) when matched by defaults from a layout-only release (add-defaults-match). */
    entry: ManifestEntry | LayoutOnlyEntry;
    /** Tag of the matched manifest: a key (favourites, unwritten edits), not for display. */
    release: string;
    /** The match's source for display, as `sourceLabel` names it (add-fork-layouts D5). */
    source: string;
    /** Set when the layout comes from a fork (add-fork-layouts D5): the panel then names the fork entry. */
    fork?: ForkOrigin;
    /** How the build was matched (add-defaults-match D4): `defaults` carries the experimental notice. */
    evidence: LayoutEvidence;
    layout: EepromLayout;
    /** The light's EEPROM as last read or written in this session. */
    eeprom: Uint8Array;
    /** The marker is present (else the values are the build's defaults). */
    saved: boolean;
    current: Values;
    /** The edit state: raw numbers as text, per field and element (number inputs keep what is typed). */
    inputs: string[][];
    /** Changes waiting for the user's confirmation. */
    confirming: PendingChange[] | null;
    /** What the last "apply favourites" did (add-favourite-settings D6); null before. */
    applied?: ApplyReport | null;
  }
  /**
   * Matched by default values, but the EEPROM does not fit the layout (add-defaults-match D6): the
   * settings are shown by name (when saved), read-only, with the reason and the issue link.
   */
  | {
    kind: 'blocked'; entry: ManifestEntry | LayoutOnlyEntry; release: string; source: string; fork?: ForkOrigin; layout: EepromLayout; eeprom: Uint8Array;
    saved: boolean; current: Values; why: string; issueUrl: string;
  }
  /** `fingerprint`: upstream release hex files the flash equals (add-defaults-match D8), empty for none. */
  | { kind: 'unknown'; reason: 'no-version' | 'no-match' | 'no-layout' | 'ambiguous'; eeprom: Uint8Array; issueUrl: string; fingerprint: FingerprintMatch[] }
  | { kind: 'error'; message: string };

export interface State {
  phase: Phase;
  /** Survives a reconnect to the same device. */
  device: Device | null;
  backup: Backup | null;
  identification: Identification | null;
  /** Device was erased through the locked path; flashing allowed without backup. */
  lockedPath: boolean;
  selected: ManifestEntry | null;
  /** User confirmed flashing a model other than the identified one. */
  otherModelConfirmed: boolean;
  /** The connected chip in the backup library; null without a library or an identified chip. */
  library: LibraryView | null;
  /** A restore of another chip's backup waiting for the user's confirmation. */
  restorePending: RestorePending | null;
  /** Last refusal, error or information for the user (design D3 of rework-page-hierarchy). */
  notice: Notice | null;
  /** The session backup was saved as a ZIP in this session. */
  zipSaved: boolean;
  /**
   * ISP: the model group of the backup taken before a write that failed. Kept across the
   * reconnect, whose new backup may lack the model number or belong to another model, so the
   * earlier backup stays listed and restorable until a write is verified or the user starts over.
   */
  recovery: Recovery | null;
  manifest: ReleaseManifest | null;
  /** Settings of the connected light; null when not offered (no backup, empty flash, after a flash write). */
  settings: SettingsState | null;
  /** The stored favourite settings (add-favourite-settings D6); null without favourites storage. */
  favourites: Favourite[] | null;
}

/** A refusal or error (`fault`) or a plain message (`info`). */
export interface Notice {
  level: 'fault' | 'info';
  text: string;
}

/** Model numbers of a release (with or without hex), for legacy version strings (design D7). */
function knownModels(manifest: ReleaseManifest | null): ((model: string) => boolean) | undefined {
  if (!manifest) return undefined;
  const models = new Set([...manifest.entries.map((e) => e.modelNumber), ...manifest.modelsWithoutHex.map((m) => m.modelNumber)]);
  return (model) => models.has(model);
}

const faultNotice = (text: string): Notice => ({ level: 'fault', text });
const infoNotice = (text: string): Notice => ({ level: 'info', text });

/**
 * The edits of a failed settings write, kept in memory for the same light
 * (keep-settings-edits-after-failed-write D1): put back or discarded after the next backup.
 */
interface Unwritten {
  device: Device;
  layout: EepromLayout;
  modelNumber: string;
  release: string;
  edited: Values;
  /** The EEPROM the write was planned from. */
  before: Uint8Array;
  /** `before` with every planned write step applied: the EEPROM after a complete write. */
  after: Uint8Array;
  /** The (field, element) pairs of the change list the user confirmed (retry-settings-write D3). */
  confirmed: { field: number; element: number }[];
  /** The phase the write started from: a retry on the same connection returns to it (D2). */
  from: Extract<Phase, { name: 'ready' | 'verified' }>;
  /** The EEPROM read back after the write, when it differed (D2). */
  readBack?: Uint8Array;
}

/** What the last `settleUnwritten()` did with the kept edits (retry-settings-write D1). */
type Settled = 'restored' | 'discarded' | null;

const sameLayout = (a: EepromLayout, b: EepromLayout) =>
  a.eepStart === b.eepStart && a.size === b.size && a.marker === b.marker && a.fields.length === b.fields.length
  && a.fields.every((f, i) => { const g = b.fields[i]; return f.name === g.name && f.type === g.type && f.offset === g.offset && f.count === g.count; });

const UNWRITTEN_DISCARDED = 'The changes that were not written were discarded:';
export const UNWRITTEN_REASONS = {
  otherLight: 'another light is connected.',
  unconfirmed: 'the light could not be confirmed as the one the write was meant for.',
  otherLayout: 'the settings layout of the light differs.',
} as const;

export interface LibraryView {
  /** The stored chip; null until its first backup is stored. */
  chip: StoredChip | null;
  /** Its stored states, newest first. */
  states: StoredState[];
  /** What storing this session's backup did; null before (or when it was not stored). */
  stored: 'added' | 'updated' | null;
  /** Content id of this session's backup among `states`. */
  current: string | null;
  /** Why the library could not be read or written; flashing is not affected. */
  error: string | null;
  /** Whether the browser keeps the library until the user deletes it; null if unknown. */
  persistence: PersistenceStatus | null;
}

export interface RestorePending {
  label: string;
  /** The chip the backup was taken from, and the connected one: name or serial number. */
  backupChip: string;
  connectedChip: string;
  /**
   * ISP light (no serial number): the page cannot tell whether the backup came from this light;
   * `backupChip` then names the source, e.g. "stored backup of model 0273" (add-isp-flashing D5).
   */
  unknownOrigin?: boolean;
}

/** How a chip is named in messages: its name, else its serial number. */
export function chipLabel(serial: string | null, name?: string | null): string {
  if (name?.trim()) return name.trim();
  return serial ? `serial ${serial}` : 'a chip with unknown serial number';
}

export interface WorkflowDeps {
  /** Creates a programmer for the chosen adapter (the UI asks the browser for it; design D1). */
  programmer: (choice?: AdapterChoice) => Promise<Programmer>;
  /** Loads the flash image (offset 0) of a catalog entry. */
  loadHex: (entry: ManifestEntry, manifest: ReleaseManifest) => Promise<Uint8Array>;
  now?: () => Date;
  /** Start the backup right after a supported, unlocked device connects (it only reads). */
  autoBackup?: boolean;
  /**
   * Backup library (browser storage). A rejected promise means storage could not be
   * opened: every use then reports that the backup was not kept. Without it nothing is stored.
   * A `LibraryStore` also tells the workflow about changes made elsewhere on the page.
   */
  library?: BackupLibrary | Promise<BackupLibrary>;
  /** Persistent-storage handling; asked after the first stored backup (design D7). */
  persistence?: Persistence;
  /** Catalog for the settings editor's build match (add-eeprom-editor D4); without it no settings are shown. */
  catalog?: CatalogSource;
  /** Favourite settings of this browser, shared with the favourites section (add-favourite-settings D6). */
  favourites?: FavouritesHub;
}

export class WorkflowError extends Error {}

const READ_CHUNK = 256;

const initialState = (): State => ({
  phase: { name: 'disconnected' },
  device: null,
  backup: null,
  identification: null,
  lockedPath: false,
  selected: null,
  otherModelConfirmed: false,
  restorePending: null,
  library: null,
  notice: null,
  zipSaved: false,
  recovery: null,
  manifest: null,
  settings: null,
  favourites: null,
});

export class Workflow {
  private s: State = initialState();
  private prog: Programmer | null = null;
  private listeners = new Set<(s: State) => void>();
  /** Flash image of `state.restorePending`. */
  private pendingImage: Uint8Array | null = null;
  /** Identifies the latest settings check; an older one that finishes later is dropped (add-settings-after-flash D2). */
  private settingsToken = 0;
  /** The edits of a failed settings write (keep-settings-edits-after-failed-write D1); not in `State`. */
  private unwritten: Unwritten | null = null;
  /** Outcome of the last `settleUnwritten()`; a retry resets it before it starts (retry-settings-write D1). */
  private settled: Settled = null;

  constructor(private deps: WorkflowDeps) {
    if (deps.favourites) {
      const hub = deps.favourites;
      this.s = { ...this.s, favourites: hub.items };
      hub.subscribe(() => this.set({ favourites: hub.items }));
    }
    // Changes made elsewhere on the page (the overview) to the connected chip (design D1).
    if (deps.library instanceof LibraryStore) {
      deps.library.subscribe((touched) => {
        if (touches(touched, this.chipId())) void this.refreshLibrary();
      });
    }
  }

  get state(): State {
    return this.s;
  }

  subscribe(fn: (s: State) => void): () => void {
    this.listeners.add(fn);
    fn(this.s);
    return () => this.listeners.delete(fn);
  }

  private set(patch: Partial<State>): void {
    this.s = { ...this.s, ...patch };
    for (const fn of this.listeners) fn(this.s);
  }

  private require(cond: boolean, msg: string): void {
    if (!cond) throw new WorkflowError(msg);
  }

  // ---------------------------------------------------------------- derived

  /** Which steps are done / active (spec: show active and done steps). */
  steps(): Record<StepId, StepStatus> {
    const p = this.s.phase.name;
    let active: StepId;
    if (['disconnected', 'connecting', 'no-device', 'unsupported', 'locked', 'erasing'].includes(p)) active = 'connect';
    else if (p === 'connected' || p === 'backing-up' || p === 'backup-failed') active = this.s.lockedPath ? 'offer' : 'backup';
    // A settings write is not an update step: the steps stay where the update path stands.
    else if (p === 'ready' || p === 'settings-writing' || p === 'settings-failed') active = this.s.selected ? 'flash' : this.s.identification || this.s.lockedPath ? 'offer' : 'identify';
    else if (p === 'flashing') active = ['verify', 'fuses', 'settings'].includes(this.s.phase.stage) ? 'verify' : 'flash';
    else if (p === 'failed') active = 'flash';
    else active = 'verify';
    const idx = STEPS.indexOf(active);
    const out = {} as Record<StepId, StepStatus>;
    STEPS.forEach((st, i) => {
      out[st] = i < idx ? 'done' : i === idx ? 'active' : 'pending';
    });
    if (p === 'verified') out.verify = 'done';
    return out;
  }

  /** Entries offered for manual selection (limited to the detected MCU). */
  choices(): ManifestEntry[] {
    if (!this.s.device || !this.s.manifest) return [];
    return manualChoices(this.s.device.mcu, this.s.manifest);
  }

  /** Model number the confirmation must name, when the selection differs from it. */
  otherModelPending(): { identified: string; selected: string } | null {
    const id = identifiedModelNumber(this.s.identification);
    const sel = this.s.selected;
    if (!id || !sel || sel.modelNumber === id) return null;
    return { identified: id, selected: sel.modelNumber };
  }

  /** Why flashing is not possible right now; null if it is. */
  flashBlocker(): string | null {
    const s = this.s;
    if (!this.prog || !s.device) return 'Connect a light first.';
    if (!s.backup && !s.lockedPath) return 'Make a backup first. Flashing is enabled once the backup is complete.';
    if (!['ready', 'failed', 'verified'].includes(s.phase.name)) return 'Finish the current step first.';
    if (!s.selected) return 'Choose the firmware to flash.';
    if (s.selected.mcu !== s.device.mcu) return `This hex is for ${s.selected.mcu}, but the light has ${s.device.mcu}.`;
    if (!isBrowserFlashable(s.selected)) return 'This hex is not offered for flashing in the browser.';
    if (this.otherModelPending() && !s.otherModelConfirmed) return 'Confirm that you want to flash a different model.';
    return null;
  }

  // ---------------------------------------------------------------- actions

  /** Show a message in the notice line: errors (default) or hints such as catalog guidance. */
  notify(message: string | null, level: Notice['level'] = 'fault'): void {
    this.set({ notice: message ? { level, text: message } : null });
  }

  /** The session backup was saved as a ZIP (the view calls this after the download). */
  markZipSaved(): void {
    if (this.s.backup) this.set({ zipSaved: true });
  }

  setManifest(manifest: ReleaseManifest): void {
    const patch: Partial<State> = { manifest, selected: null, otherModelConfirmed: false };
    if (this.s.device && this.s.backup) {
      const id = identify(this.s.device.mcu, extractVersion(this.s.backup.sections.flash.data, knownModels(manifest)), manifest);
      patch.identification = id;
      patch.selected = id.kind === 'identified' ? id.entry : null;
    }
    this.set(patch);
  }

  async connect(choice?: AdapterChoice): Promise<void> {
    const p = this.s.phase.name;
    this.require(!['connecting', 'backing-up', 'flashing', 'erasing', 'settings-writing'].includes(p), 'Busy');
    const previous = this.s.device;
    // After a failed settings write the EEPROM is not known: read a new backup (add-eeprom-editor D7).
    const settingsUnknown = this.s.phase.name === 'settings-failed';
    this.set({ phase: { name: 'connecting' }, notice: null });
    if (this.prog) await this.prog.disconnect().catch(() => undefined);
    this.prog = null;

    let prog: Programmer;
    try {
      prog = await this.deps.programmer(choice);
    } catch (e) {
      // User closed the port picker (NotFoundError): back to the start, nothing to report.
      // An AdapterError carries its own message and level (e.g. USBasp driver guidance).
      const cancelled = (e as Error).name === 'NotFoundError';
      const notice = e instanceof AdapterError ? { level: e.level, text: e.message }
        : cancelled ? null : faultNotice((e as Error).message || 'The serial port could not be opened.');
      this.set({ phase: { name: 'disconnected' }, notice });
      return;
    }

    try {
      const info = await prog.connect();
      this.prog = prog;
      // A bad contact after a failed ISP write can read as locked or unsupported: keep the recovery group.
      const keepRecovery = info.protocol === 'isp' && this.s.recovery ? { recovery: { ...this.s.recovery, reconnected: true } } : {};
      if (info.locked || !info.signature) {
        this.set({ ...this.resetSession(), ...keepRecovery, phase: { name: 'locked', protocol: info.protocol, family: info.family, nvm: info.nvm } });
        return;
      }
      const mcu = mcuForSignature(info.signature);
      const signature = formatSignature(info.signature);
      if (!mcu) {
        this.set({ ...this.resetSession(), ...keepRecovery, phase: { name: 'unsupported', signature, deviceName: knownDeviceName(info.signature) } });
        return;
      }
      const serial = await this.readSerial(prog, mcu);
      const device: Device = { mcu, signature, serial };
      const recovery = this.s.recovery?.mcu === mcu ? { ...this.s.recovery, reconnected: true } : null;
      const hadSession = !!previous && (!!this.s.backup || this.s.lockedPath);
      if (hadSession && !settingsUnknown && previous!.mcu === mcu && previous!.signature === signature && serial !== null && previous!.serial === serial) {
        // Reconnect to the same chip: keep backup and selected hex (spec: recoverable). Pending settings edits are discarded.
        this.set({ phase: { name: 'ready' }, device, settings: this.discardEdits(this.s.settings) });
        await this.refreshLibrary();
        return;
      }
      // A different chip, or one whose identity cannot be confirmed, starts a new session.
      const noSerial = MEMORY_MAPS[mcu].serial ? SERIAL_UNREADABLE_NOTICE : ISP_NO_SERIAL_NOTICE;
      // After a failed settings write the same light also starts a new session: it is not "a different
      // light" when signature and serial match, or (no serial) the signature matches; the kept edits
      // then decide by the EEPROM (keep-settings-edits-after-failed-write D3).
      const sameAfterFailedWrite = settingsUnknown && !!previous && previous.mcu === mcu && previous.signature === signature
        && (serial === null || previous.serial === null || previous.serial === serial);
      const text = [hadSession && !sameAfterFailedWrite ? DIFFERENT_LIGHT_NOTICE : null, serial ? null : noSerial]
        .filter(Boolean).join(' ');
      const notice = text ? infoNotice(text) : null;
      this.set({ ...this.resetSession(), recovery, device, notice, phase: { name: 'connected' } });
      await this.refreshLibrary();
      if (this.deps.autoBackup) await this.backup();
    } catch (e) {
      await prog.disconnect().catch(() => undefined);
      this.prog = null;
      const error = e instanceof NoDeviceError || e instanceof AdapterError ? e.message : `No device found: ${(e as Error).message}`;
      this.set({ phase: { name: 'no-device', error, ...(prog.protocol === 'isp' ? { protocol: 'isp' as const } : {}) } });
    }
  }

  /** Serial number from the signature row; null on a read error or a blank row. */
  private async readSerial(prog: Programmer, mcu: Mcu): Promise<string | null> {
    try {
      const bytes = await prog.readSerial(mcu);
      return bytes ? formatSerial(bytes) : null;
    } catch {
      return null;
    }
  }

  private resetSession(): Partial<State> {
    this.pendingImage = null;
    return { device: null, backup: null, zipSaved: false, identification: null, lockedPath: false, selected: null, otherModelConfirmed: false, restorePending: null, library: null, recovery: null, settings: null };
  }

  /** Phases in which the light is being written or read, or the port is being chosen. */
  busy(): boolean {
    return ['connecting', 'erasing', 'backing-up', 'flashing', 'settings-writing'].includes(this.s.phase.name);
  }

  /**
   * Start over (spec updi-flashing "Start over ends the session from any step"): close the
   * connection and drop the session; backups kept in this browser stay.
   */
  async startOver(): Promise<void> {
    this.require(!this.busy(), 'Busy');
    if (this.prog) await this.prog.disconnect().catch(() => undefined);
    this.prog = null;
    this.unwritten = null;
    this.set({ ...this.resetSession(), phase: { name: 'disconnected' }, notice: null });
  }

  async backup(): Promise<void> {
    this.require(!!this.prog && !!this.s.device, 'Not connected');
    this.require(['connected', 'backup-failed', 'ready'].includes(this.s.phase.name) && !this.s.lockedPath, 'Backup not possible now');
    const prog = this.prog!;
    const device = this.s.device!;
    const map = MEMORY_MAPS[device.mcu];
    const createdAt = (this.deps.now ?? (() => new Date()))();
    const sections = {} as Backup['sections'];
    const total = map.sections.reduce((n, s) => n + regionOf(map, s).size, 0);
    let done = 0;
    try {
      for (const section of map.sections) {
        const r = regionOf(map, section);
        const data = new Uint8Array(r.size);
        for (let off = 0; off < r.size; off += READ_CHUNK) {
          this.set({ phase: { name: 'backing-up', section, progress: { done, total } } });
          const n = Math.min(READ_CHUNK, r.size - off);
          const chunk = await prog.readSection(section, device.mcu, off, n);
          if (chunk.length !== n) throw new Error(`Short read in ${section} at offset 0x${off.toString(16)}`);
          data.set(chunk, off);
          done += n;
        }
        sections[section] = { address: r.address, data, sha256: await sha256Hex(data) };
      }
    } catch (e) {
      this.set({ phase: { name: 'backup-failed', error: (e as Error).message }, backup: null });
      return;
    }
    const version = extractVersion(sections.flash.data, knownModels(this.s.manifest));
    const backup: Backup = {
      mcu: device.mcu,
      signature: device.signature,
      serial: device.serial,
      createdAt,
      modelNumber: version.status === 'found' ? version.version.modelNumber : null,
      versionString: version.status === 'found' ? version.version.raw : null,
      flashEmpty: version.status === 'empty',
      sections,
    };
    const identification = this.s.manifest ? identify(device.mcu, version, this.s.manifest) : null;
    this.set({
      backup,
      zipSaved: false,
      identification,
      selected: identification?.kind === 'identified' ? identification.entry : null,
      otherModelConfirmed: false,
      phase: { name: 'ready' },
      ...this.backupNotice(device, backup),
    });
    // After a failed write the flash is half-written: its backup must not join the stored states (D4).
    if (!this.s.recovery) await this.store({ backup });
    if (backup.flashEmpty) {
      this.set({ settings: null });
      this.settleUnwritten(null, backup.sections.eeprom.data);
    } else await this.checkSettings({ flash: backup.sections.flash.data, versionString: backup.versionString, eeprom: backup.sections.eeprom.data });
  }

  // ---- settings editor (add-eeprom-editor D4, D5, D7) ----

  /**
   * Match a flash image against the catalog and set up the editor with an EEPROM read: the session
   * backup's, or the image just written and the EEPROM read after it (add-settings-after-flash D2).
   */
  private async checkSettings(src: { flash: Uint8Array; versionString: string | null; eeprom: Uint8Array }, afterFlash = false): Promise<void> {
    const backup = this.s.backup;
    const device = this.s.device;
    const token = ++this.settingsToken;
    if (!backup || !device || !this.deps.catalog) {
      this.set({ settings: null });
      return;
    }
    this.set({ settings: { kind: 'checking' } });
    const eeprom = src.eeprom.slice();
    let settings: SettingsState | null;
    try {
      const m = await matchBuild({ flash: src.flash, versionString: src.versionString, mcu: device.mcu }, this.deps.catalog);
      const catalog = this.deps.catalog;
      // Which upstream release hex the flash is (D8): only for the issue and the read-only view; a
      // missing or unreadable index means none.
      const fingerprint = async (): Promise<FingerprintMatch[]> => {
        try {
          const index = await catalog.fingerprints?.();
          return index ? await matchFingerprints(src.flash, src.versionString, index) : [];
        } catch {
          return [];
        }
      };
      const issueUrl = (fp: FingerprintMatch[]) => unknownBuildIssueUrl({
        mcu: device.mcu, modelNumber: backup.modelNumber, versionString: backup.versionString,
        flashSha256: backup.sections.flash.sha256, eeprom, pageVersion: typeof __PAGE_VERSION__ === 'string' ? __PAGE_VERSION__ : 'dev',
        fingerprint: fp,
      });
      const fits = m.kind === 'matched' ? writeCheck(m.layout, eeprom, m.evidence) : null;
      if (m.kind === 'matched' && fits && !fits.writable) {
        const { saved, values } = decode(m.layout, eeprom);
        settings = {
          kind: 'blocked', entry: m.entry, release: m.manifest.tag, source: sourceLabel(m.manifest), ...forkOf(m.manifest), layout: m.layout, eeprom, saved, current: values,
          why: writeCheckText(fits), issueUrl: issueUrl(await fingerprint()),
        };
      } else if (m.kind === 'matched') {
        const { saved, values } = decode(m.layout, eeprom);
        settings = {
          kind: 'editable', entry: m.entry, release: m.manifest.tag, source: sourceLabel(m.manifest), ...forkOf(m.manifest), evidence: m.evidence, layout: m.layout, eeprom, saved, current: values,
          inputs: values.map((v) => v.map(String)), confirming: null,
        };
      } else if (afterFlash) {
        // The read-only view with the issue link is for the build the light came with.
        settings = null;
      } else {
        const fp = await fingerprint();
        settings = { kind: 'unknown', reason: m.reason, eeprom, issueUrl: issueUrl(fp), fingerprint: fp };
      }
    } catch (e) {
      settings = { kind: 'error', message: `The firmware catalog could not be checked (${(e as Error).message}).` };
    }
    // The session may have moved on (another light, a flash write) while the catalog loaded.
    if (token === this.settingsToken && this.s.backup === backup) {
      this.set({ settings });
      this.settleUnwritten(settings, eeprom);
    }
  }

  /**
   * After the first backup following a failed settings write: put its edits back as pending edits
   * when the light and its settings layout are the same, else discard them with the reason
   * (keep-settings-edits-after-failed-write D2, D3). `now` is the EEPROM just read.
   */
  private settleUnwritten(settings: SettingsState | null, now: Uint8Array): void {
    const u = this.unwritten;
    const device = this.s.device;
    if (!u || !device) return;
    this.unwritten = null;
    this.settled = 'discarded';
    let reason: string | null = null;
    if (device.signature !== u.device.signature || device.mcu !== u.device.mcu
      || (device.serial !== null && u.device.serial !== null && device.serial !== u.device.serial)) {
      reason = UNWRITTEN_REASONS.otherLight;
    } else if (device.serial === null || u.device.serial === null) {
      // No serial number (ISP): every byte is either from before the write or the one being written.
      const same = now.length === u.before.length && now.every((b, i) => b === u.before[i] || b === u.after[i]);
      if (!same) reason = UNWRITTEN_REASONS.unconfirmed;
    }
    if (!reason && (settings?.kind !== 'editable' || settings.entry.modelNumber !== u.modelNumber
      || settings.release !== u.release || !sameLayout(settings.layout, u.layout))) {
      reason = UNWRITTEN_REASONS.otherLayout;
    }
    if (reason || settings?.kind !== 'editable') {
      this.addInfo(`${UNWRITTEN_DISCARDED} ${reason ?? UNWRITTEN_REASONS.otherLayout}`);
      return;
    }
    const n = diff(settings.layout, settings.current, u.edited).length;
    this.settled = 'restored';
    this.set({ settings: { ...settings, inputs: u.edited.map((v) => v.map(String)), confirming: null, applied: null } });
    this.addInfo(n === 0
      ? 'The changes of the failed write are already on the light.'
      : `${n} ${n === 1 ? 'change that was' : 'changes that were'} not written ${n === 1 ? 'is' : 'are'} back in the editor. Review ${n === 1 ? 'it' : 'them'} and write again.`);
  }

  /** Test hook: edits of a failed settings write are kept (keep-settings-edits-after-failed-write D4). */
  get hasUnwrittenEdits(): boolean {
    return this.unwritten !== null;
  }

  /** Add an information to the notice line, after an information already shown. */
  private addInfo(text: string): void {
    const n = this.s.notice;
    this.set({ notice: infoNotice(n?.level === 'info' ? `${n.text} ${text}` : text) });
  }

  private discardEdits(st: SettingsState | null): SettingsState | null {
    return st?.kind === 'editable' ? { ...st, inputs: st.current.map((v) => v.map(String)), confirming: null, applied: null } : st;
  }

  private editable(): Extract<SettingsState, { kind: 'editable' }> {
    const st = this.s.settings;
    this.require(st?.kind === 'editable', 'No editable settings');
    return st as Extract<SettingsState, { kind: 'editable' }>;
  }

  /** Edited values, or null while any input is outside its field's range (add-settings-semantics D4). */
  editedValues(): Values | null {
    const st = this.s.settings;
    if (st?.kind !== 'editable') return null;
    const out: Values = [];
    for (let f = 0; f < st.layout.fields.length; f++) {
      const row: number[] = [];
      for (let i = 0; i < st.inputs[f].length; i++) {
        const v = validate(st.layout, st.layout.fields[f], i, st.inputs[f][i], st.current[f][i]);
        if ('error' in v) return null;
        row.push(v.value);
      }
      out.push(row);
    }
    return out;
  }

  /** Changes against the light's current settings (empty while inputs are invalid). */
  settingsChanges(): Change[] {
    const st = this.s.settings;
    const edited = this.editedValues();
    return st?.kind === 'editable' && edited ? diff(st.layout, st.current, edited) : [];
  }

  editSetting(field: number, element: number, text: string): void {
    const st = this.editable();
    this.require(!this.busy(), 'Busy');
    const inputs = st.inputs.map((row) => [...row]);
    inputs[field][element] = text;
    this.set({ settings: { ...st, inputs, confirming: null } });
  }

  /**
   * An edit from a select or checkbox: sets the element's raw number, or one nibble or bit of it.
   * A nibble or bit edit starts from the edited value, or the light's value while the input is invalid.
   */
  editSettingControl(field: number, element: number, edit: SettingEdit): void {
    const st = this.editable();
    const f = st.layout.fields[field];
    this.require(!!f && element >= 0 && element < f.count, 'No such setting');
    const v = validate(st.layout, f, element, st.inputs[field][element], st.current[field][element]);
    const base = 'value' in v ? v.value : st.current[field][element];
    this.editSetting(field, element, String(applySettingEdit(base, edit)));
  }

  // ---- favourites (add-favourite-settings D6) ----

  /**
   * Mark or unmark a field element as a favourite: stores its edited value (the light's value when
   * unedited) by meaning, or removes the stored one. Touches only the browser, never the light.
   */
  async toggleFavourite(field: number, element: number): Promise<void> {
    const st = this.editable();
    const hub = this.deps.favourites;
    this.require(!!hub, 'Favourites are not available');
    const f = st.layout.fields[field];
    this.require(!!f && element >= 0 && element < f.count, 'No such setting');
    const items = hub!.items;
    const stored = findFavourite(st.layout, items, f, element);
    if (stored) {
      await hub!.save(withoutFavourite(items, stored), st.release);
      return;
    }
    const v = validate(st.layout, f, element, st.inputs[field][element], st.current[field][element]);
    this.require('value' in v, 'Correct the value first');
    const value = valueOf(st.layout, elementInfo(st.layout, f, element), (v as { value: number }).value);
    const fav = toFavourite(st.layout, { field: f, index: element, value });
    if ('reason' in fav) throw new WorkflowError(`This value cannot be a favourite: it ${fav.reason}.`);
    await hub!.save(withFavourite(items, fav), st.release);
  }

  /**
   * Fill in the stored favourites that fit this build, as edits (D6): nothing is written; review,
   * confirmation, write and read-back stay the existing ones. Edits to other elements stay; an
   * edit to the same element is replaced, which the report shows.
   */
  applyFavourites(): void {
    const st = this.editable();
    this.require(!this.busy() && !st.confirming, 'Busy');
    const favs = this.s.favourites ?? [];
    this.require(favs.length > 0, 'No favourite settings are stored');
    const inputs = st.inputs.map((row) => [...row]);
    const report: ApplyReport = { applied: [], alreadySet: [], notAvailable: [] };
    for (const fav of favs) {
      const item: ReportItem = { label: favouriteLabel(fav), value: favouriteValueText(fav) };
      const r = fromFavourite(st.layout, fav, st.current);
      if ('reason' in r) {
        report.notAvailable.push({ ...item, reason: r.reason });
        continue;
      }
      inputs[r.fi][r.index] = String(r.raw);
      (r.raw === st.current[r.fi][r.index] ? report.alreadySet : report.applied).push(item);
    }
    this.set({ settings: { ...st, inputs, confirming: null, applied: report } });
  }

  resetSettingsEdits(): void {
    this.set({ settings: this.discardEdits(this.editable()) });
  }

  /** Show the change list by meaning for confirmation (spec: "Changes are confirmed before writing"). */
  reviewSettings(): void {
    const st = this.editable();
    this.require(this.settingsWritable() && !!this.prog, 'Not ready');
    const changes = this.settingsChanges();
    this.require(this.editedValues() !== null, 'Correct the marked values first');
    this.require(changes.length > 0, 'Nothing to write');
    this.set({ settings: { ...st, confirming: changes.map((c) => ({ ...c, text: describeChange(st.layout, c) })) } });
  }

  /** Settings can be reviewed and written after a backup and after a verified flash (add-settings-after-flash D3). */
  private settingsWritable(): boolean {
    return this.s.phase.name === 'ready' || this.s.phase.name === 'verified';
  }

  cancelSettingsWrite(): void {
    const st = this.editable();
    this.set({ settings: { ...st, confirming: null } });
  }

  /** Write the confirmed changes, then read back and compare (add-eeprom-editor D5, D7). */
  async writeSettings(): Promise<void> {
    await this.runSettingsWrite(null, 0);
  }

  /**
   * Retry a failed settings write in one press (retry-settings-write D1–D4): after a read-back that
   * differs on the same connection, write again planned against that read-back; else reconnect,
   * read a new backup and write only when the kept edits were put back. No second confirmation.
   */
  async retrySettingsWrite(choice?: AdapterChoice): Promise<void> {
    const failed = this.s.phase;
    this.require(failed.name === 'settings-failed' && !!this.unwritten, 'Nothing to retry');
    const u = this.unwritten!;
    this.settled = null;
    if (failed.name === 'settings-failed' && failed.kind === 'verify' && u.readBack && this.prog) {
      // D2: the connection never closed; the read-back is what the light holds.
      const st = this.editable();
      const { saved, values } = decode(st.layout, u.readBack);
      this.unwritten = null;
      this.set({
        phase: u.from, notice: null,
        settings: { ...st, eeprom: u.readBack.slice(), saved, current: values, inputs: u.edited.map((v) => v.map(String)), confirming: null, applied: null },
      });
    } else {
      await this.connect(choice);
      if (this.s.phase.name === 'connected') await this.backup();
      if (this.s.phase.name === 'no-device') {
        // D4: no session reset happened; the backup and the kept edits stay.
        const error = this.s.phase.error;
        this.set({
          phase: {
            name: 'settings-failed', kind: 'connection', error: failed.name === 'settings-failed' ? failed.error : '',
            retry: `No light answered on the adapter (${error}). Check the contact and press "retry write" again.`,
          },
        });
        return;
      }
      // Discarded, or the backup or catalog check did not finish: nothing is written.
      if (this.settled !== 'restored' || this.s.phase.name !== 'ready') return;
    }
    // D3: what is already on the light, and what is left to write.
    const st = this.editable();
    const edited = this.editedValues();
    if (!edited) return;
    const already = u.confirmed.filter(({ field, element }) => st.current[field][element] === edited[field][element]).length;
    if (this.settingsChanges().length === 0) {
      this.set({ notice: infoNotice('All changes are already on the light. The light starts with them after it is disconnected.') });
      return;
    }
    this.reviewSettings();
    await this.runSettingsWrite(u.confirmed, already);
  }

  /**
   * The write of `writeSettings()`. A retry passes the change list the user confirmed first (kept
   * if this write fails too) and how many of its changes were already on the light.
   */
  private async runSettingsWrite(confirmedFirst: Unwritten['confirmed'] | null, already: number): Promise<void> {
    const st = this.editable();
    this.require(!!st.confirming, 'Confirm the changes first');
    this.require(this.settingsWritable() && !!this.prog && !!this.s.device && !!this.s.backup, 'Not ready');
    // A write after a flash returns to the flash result (add-settings-after-flash D3).
    const from = this.s.phase as Extract<Phase, { name: 'ready' | 'verified' }>;
    const edited = this.editedValues()!;
    const prog = this.prog!;
    const device = this.s.device!;
    const mcu = device.mcu;
    // Keep the edits for the same light in case the write fails (keep-settings-edits-after-failed-write D1).
    const confirmed = confirmedFirst ?? st.confirming!.map((c) => ({ field: st.layout.fields.indexOf(c.field), element: c.index }));
    const keep = (readBack?: Uint8Array) => {
      const after = st.eeprom.slice();
      for (const step of planWrite(st.layout, st.eeprom, edited, MEMORY_MAPS[mcu].eepromPageSize).steps) after.set(step.bytes, step.offset);
      this.unwritten = {
        device, layout: st.layout, modelNumber: st.entry.modelNumber, release: st.release, edited, before: st.eeprom.slice(), after,
        confirmed, from, ...(readBack ? { readBack } : {}),
      };
    };
    try {
      const result = await writeSettingsBlock(prog, mcu, st.layout, st.eeprom, edited, (stage, done, total) =>
        this.set({ phase: { name: 'settings-writing', stage, progress: { done, total } } }));
      const readBack = result.readBack;
      if (!result.ok) {
        keep(readBack);
        this.set({
          phase: { name: 'settings-failed', kind: 'verify', error: `The settings read back differ from what was written, first at ${result.field}. The settings from before the write are in the backup taken before it.` },
          settings: { ...st, confirming: null },
        });
        return;
      }
      const decoded = decode(st.layout, readBack);
      this.unwritten = null;
      const n = st.confirming!.length;
      const plural = (k: number) => `${k} ${k === 1 ? 'change' : 'changes'}`;
      const before = already > 0 ? ` ${plural(already)} ${already === 1 ? 'was' : 'were'} already on the light from the failed attempt.` : '';
      this.set({
        phase: from,
        settings: { ...st, eeprom: readBack, saved: decoded.saved, current: decoded.values, inputs: decoded.values.map((v) => v.map(String)), confirming: null, applied: null },
        notice: infoNotice(`Settings written and verified (${plural(n)}).${before} The light starts with them after it is disconnected.`),
      });
    } catch (e) {
      keep();
      this.set({
        phase: { name: 'settings-failed', kind: 'connection', error: `The connection was lost while writing settings (${(e as Error).message}). Reconnect the light; the settings from before the write are in the backup taken before it.` },
        settings: { ...st, confirming: null },
      });
    }
  }

  /** Notice after an ISP backup: not kept without a model number, and the recovery group. */
  private backupNotice(device: Device, backup: Backup): Partial<State> {
    const r = this.s.recovery;
    const noModel = !r && device.serial === null && !libraryKey(backup) && !MEMORY_MAPS[device.mcu].serial;
    const text = [noModel ? ISP_NO_MODEL_NOTICE : null, r ? recoveryNotice(r.modelNumber) : null].filter(Boolean).join(' ');
    return text ? { notice: infoNotice(text) } : {};
  }

  // ---------------------------------------------------------------- library

  private async lib(): Promise<BackupLibrary | null> {
    return this.deps.library ? await this.deps.library : null;
  }

  /** Library key shown for the connected light: the recovery group while there is one (D4). */
  private chipId(): string | null {
    const d = this.s.device;
    if (!d) return null;
    return this.s.recovery?.chipId ?? chipIdOf(d, this.s.backup?.modelNumber ?? null);
  }

  private libraryView(patch: Partial<LibraryView>): LibraryView {
    return { chip: null, states: [], stored: null, current: null, error: null, persistence: null, ...this.s.library, ...patch };
  }

  /** Reload the connected chip's entry and states (null view without library or serial). */
  async refreshLibrary(): Promise<void> {
    const chipId = this.chipId();
    if (!this.deps.library || !chipId) {
      if (this.s.library) this.set({ library: null });
      return;
    }
    try {
      const lib = (await this.lib())!;
      const [chip, states, persistence] = await Promise.all([
        lib.chip(chipId), lib.states(chipId), this.deps.persistence?.status() ?? Promise.resolve(null),
      ]);
      if (this.chipId() !== chipId) return; // another chip connected meanwhile
      this.set({ library: this.libraryView({ chip, states, persistence }) });
    } catch (e) {
      this.set({ library: this.libraryView({ error: `The backups in this browser could not be read: ${(e as Error).message}` }) });
    }
  }

  /**
   * Keep a backup in the library. Never throws: a storage failure is reported in
   * `library.error` and does not change the backup or the flash gating.
   */
  private async store(input: PutInput): Promise<void> {
    const key = libraryKey(input.backup);
    if (!this.deps.library || !key) return;
    const own = key === this.chipId();
    try {
      const lib = (await this.lib())!;
      const r = await lib.put(input);
      const persistence = (await this.deps.persistence?.request()) ?? null;
      if (own) {
        this.set({ library: this.libraryView({ stored: r.result, current: r.state.contentId, error: null, persistence }) });
        await this.refreshLibrary();
      }
    } catch (e) {
      if (own) {
        this.set({ library: this.libraryView({ stored: null, error: `The backup was not kept in this browser: ${(e as Error).message}. Download it to keep it.` }) });
      }
    }
  }

  /** Restore the flash of a stored state of the connected chip (flash only). */
  async restoreState(contentId: string): Promise<void> {
    this.requireCanWrite();
    const { lib, chip, state } = await this.storedState(contentId);
    const backup = await loadBackup(lib, chip, state);
    const label = `stored backup of ${formatSeen(state.lastSeen)}`;
    const source = chip.modelNumber ? `stored backup of model ${chip.modelNumber}` : label;
    await this.restoreImage(label, backup.sections.flash.data, chip.serial, chip.name, source);
  }

  private async storedState(contentId: string): Promise<{ lib: BackupLibrary; chip: StoredChip; state: StoredState }> {
    const chipId = this.chipId();
    this.require(!!this.deps.library && !!chipId, 'No identified chip connected');
    const lib = (await this.lib())!;
    const chip = await lib.chip(chipId!);
    const state = (await lib.states(chipId!)).find((st) => st.contentId === contentId);
    this.require(!!chip && !!state, 'This backup is no longer stored.');
    return { lib, chip: chip!, state: state! };
  }

  select(entry: ManifestEntry | null): void {
    this.require(!!this.s.device, 'Not connected');
    if (entry && entry.mcu !== this.s.device!.mcu) {
      // Spec: refuse and show both MCU types.
      this.set({ notice: faultNotice(`Refused: ${entry.modelNumber} ${entry.name} is built for ${entry.mcu}, but the connected light has ${this.s.device!.mcu}.`) });
      return;
    }
    this.set({ selected: entry, otherModelConfirmed: false, notice: null });
  }

  confirmOtherModel(): void {
    this.require(!!this.otherModelPending(), 'Nothing to confirm');
    this.set({ otherModelConfirmed: true });
  }

  /**
   * Locked path: user confirmed erasing flash and EEPROM without a backup. On ISP the chip
   * erase also clears the lock bits; they are read again and must allow reading (add-isp-flashing D3).
   */
  async confirmEraseLocked(): Promise<void> {
    this.require(this.s.phase.name === 'locked' && !!this.prog, 'Device is not locked');
    const prog = this.prog!;
    const isp = prog.protocol === 'isp';
    const failed = (error: string) =>
      this.set({ phase: { name: 'no-device', error: `Erase failed: ${error}`, ...(isp ? { protocol: 'isp' as const } : {}) } });
    this.set({ phase: { name: 'erasing' } });
    try {
      await prog.chipErase();
      const sig = await prog.readSignature();
      const mcu = mcuForSignature(sig);
      const signature = formatSignature(sig);
      if (!mcu) {
        this.set({ phase: { name: 'unsupported', signature, deviceName: knownDeviceName(sig) } });
        return;
      }
      if (isp) {
        const [lock] = await prog.readSection('lock', mcu, 0, 1);
        if (isReadProtected(lock)) {
          failed(`the lock bits still prevent reading (lock byte 0x${lock.toString(16).padStart(2, '0')}). Flash and EEPROM were erased, but the light is still locked; reconnect it and try again.`);
          return;
        }
      }
      const serial = await this.readSerial(prog, mcu);
      this.set({
        device: { mcu, signature, serial },
        notice: serial || isp ? null : infoNotice(SERIAL_UNREADABLE_NOTICE),
        lockedPath: true,
        backup: null,
        identification: null,
        selected: null,
        phase: { name: 'ready' },
      });
      await this.refreshLibrary();
    } catch (e) {
      failed((e as Error).message);
    }
  }

  /** After a verified write: back to the firmware choice (backup and device stay). */
  chooseAgain(): void {
    this.require(this.s.phase.name === 'verified', 'Nothing to go back to');
    this.set({ phase: { name: 'ready' }, otherModelConfirmed: false, notice: null });
  }

  /** Spec "user declines": nothing is written. */
  declineEraseLocked(): void {
    this.require(this.s.phase.name === 'locked', 'Device is not locked');
    this.set({ notice: infoNotice('Nothing was written. The light is unchanged.') });
  }

  async flash(): Promise<void> {
    const blocker = this.flashBlocker();
    this.require(blocker === null, blocker ?? '');
    const entry = this.s.selected!;
    const manifest = this.s.manifest!;
    const data = await this.deps.loadHex(entry, manifest);
    await this.write({ kind: 'update', entry, release: manifest.tag }, data);
  }

  /**
   * Restore the in-session backup's flash (e.g. after a failed verify). After a failed ISP write
   * and a reconnect the session backup is a read of the half-written flash: restore the stored
   * backup from before the write instead (D4; asks first like every stored ISP backup, D5).
   */
  async restoreSessionBackup(): Promise<void> {
    if (this.s.recovery?.reconnected) return this.restoreState(this.s.recovery.contentId);
    this.require(!!this.s.backup, 'No backup in this session');
    this.requireCanWrite();
    await this.write({ kind: 'restore', label: 'backup from this session', data: this.s.backup!.sections.flash.data }, this.s.backup!.sections.flash.data);
  }

  /**
   * Restore a saved backup file: a backup ZIP (MCU and checksums from `backup.json`) or a
   * flash Intel HEX named as this page names flash backups (MCU from the file name).
   */
  async restoreFile(fileName: string, bytes: Uint8Array): Promise<void> {
    this.requireCanWrite();
    this.cancelRestore();
    if (isZip(bytes)) return this.restoreZip(fileName, bytes);
    const device = this.s.device!;
    const fileMcu = mcuFromBackupFileName(fileName);
    if (!fileMcu) {
      this.set({ notice: faultNotice(`Refused: cannot tell the MCU of "${fileName}". Choose a backup ZIP or a flash backup saved by this page (…_<mcu>_<date>_flash.hex).`) });
      return;
    }
    if (fileMcu !== device.mcu) {
      this.set({ notice: faultNotice(`Refused: the backup is for ${fileMcu}, but the connected light has ${device.mcu}.`) });
      return;
    }
    let img;
    try {
      img = parseIntelHex(new TextDecoder().decode(bytes));
    } catch (e) {
      this.set({ notice: faultNotice(`Refused: ${fileName} is not a valid Intel HEX file (${(e as Error).message}).`) });
      return;
    }
    if (img.address !== 0 || img.data.length > MEMORY_MAPS[device.mcu].regions.flash.size) {
      this.set({ notice: faultNotice(`Refused: ${fileName} does not fit the ${device.mcu} flash.`) });
      return;
    }
    // ISP lights have no serial number to check a file against: always ask (D5).
    if (protocolOf(device) === 'isp') return this.restoreImage(fileName, img.data, null, null, `file ${fileName}`);
    await this.write({ kind: 'restore', label: fileName, data: img.data }, img.data);
  }

  private async restoreZip(fileName: string, bytes: Uint8Array): Promise<void> {
    const device = this.s.device!;
    let read;
    try {
      read = await readBackupZip(bytes);
    } catch (e) {
      this.set({ notice: faultNotice(`Refused: ${fileName} is not a usable backup: ${(e as Error).message}. Nothing was written.`) });
      return;
    }
    const b = read.backup;
    if (b.mcu !== device.mcu) {
      this.set({ notice: faultNotice(`Refused: the backup is for ${b.mcu}, but the connected light has ${device.mcu}.`) });
      return;
    }
    // A valid backup ZIP of an identified chip is kept in the library too (design D6).
    await this.store({ backup: b, firstSeen: read.firstSeen, lastSeen: read.lastSeen, chipName: read.chipName });
    const flash = b.sections.flash.data;
    if (flash.length > MEMORY_MAPS[device.mcu].regions.flash.size) {
      this.set({ notice: faultNotice(`Refused: ${fileName} does not fit the ${device.mcu} flash.`) });
      return;
    }
    await this.restoreImage(fileName, flash, b.serial, read.chipName, `file ${fileName}`);
  }

  /**
   * Write a backup's flash, asking first when it was taken from another chip, or on an ISP
   * light, where it cannot be told (`source` names where the backup comes from).
   */
  private async restoreImage(label: string, flash: Uint8Array, serial: string | null, chipName: string | null, source: string): Promise<void> {
    const device = this.s.device!;
    if (protocolOf(device) === 'isp') {
      this.pendingImage = flash;
      this.set({ restorePending: { label, backupChip: source, connectedChip: 'the connected light', unknownOrigin: true }, notice: null });
      return;
    }
    if (serial === null || serial !== device.serial) {
      this.pendingImage = flash;
      this.set({
        restorePending: {
          label,
          backupChip: chipLabel(serial, chipName),
          connectedChip: chipLabel(device.serial, this.connectedChipName()),
        },
        notice: null,
      });
      return;
    }
    await this.write({ kind: 'restore', label, data: flash }, flash);
  }

  /** Name of the connected chip, for messages (set by the library, see `backup-library`). */
  private connectedChipName(): string | null {
    return this.s.library?.chip?.name ?? null;
  }

  /** User confirmed restoring another chip's backup. */
  async confirmRestore(): Promise<void> {
    this.require(!!this.s.restorePending && !!this.pendingImage, 'Nothing to confirm');
    this.requireCanWrite();
    const { label } = this.s.restorePending!;
    const flash = this.pendingImage!;
    this.cancelRestore();
    await this.write({ kind: 'restore', label, data: flash }, flash);
  }

  cancelRestore(): void {
    this.pendingImage = null;
    if (this.s.restorePending) this.set({ restorePending: null });
  }

  private requireCanWrite(): void {
    const s = this.s;
    this.require(!!this.prog && !!s.device, 'Not connected');
    this.require(!!s.backup || s.lockedPath, 'Make a backup first');
    this.require(['ready', 'failed', 'verified'].includes(s.phase.name), 'Busy');
  }

  private async write(target: FlashTarget, image: Uint8Array): Promise<void> {
    const prog = this.prog!;
    // After a flash write the backup no longer describes the light: the settings are read again
    // after the verify (add-settings-after-flash D1); a check still running is dropped.
    this.settingsToken++;
    this.unwritten = null;
    this.set({ settings: null });
    const map = MEMORY_MAPS[this.s.device!.mcu];
    const flash = map.regions.flash;
    if (image.length > flash.size) {
      this.set({ notice: faultNotice(`Refused: image is ${image.length} bytes, flash is ${flash.size} bytes.`) });
      return;
    }
    const pageSize = map.flashPageSize;
    const padded = new Uint8Array(Math.ceil(image.length / pageSize) * pageSize).fill(0xff);
    padded.set(image);
    // After chip erase all pages are 0xFF; pages that stay 0xFF need no write.
    const pages: number[] = [];
    for (let off = 0; off < padded.length; off += pageSize) {
      if (padded.subarray(off, off + pageSize).some((b) => b !== 0xff)) pages.push(off);
    }
    this.pendingImage = null;
    const phase = (stage: 'erase' | 'write' | 'verify' | 'fuses' | 'settings', done: number, total: number) =>
      this.set({ phase: { name: 'flashing', target, stage, progress: { done, total } }, notice: null, restorePending: null });

    let verified = false;
    try {
      phase('erase', 0, 1);
      await prog.chipErase();
      for (let i = 0; i < pages.length; i++) {
        phase('write', i, pages.length);
        await prog.writeFlashPage(flash.address + pages[i], padded.subarray(pages[i], pages[i] + pageSize));
      }
      // Verify the whole image range (not only the written pages).
      const readBack = new Uint8Array(padded.length);
      for (let off = 0; off < padded.length; off += READ_CHUNK) {
        phase('verify', off, padded.length);
        const n = Math.min(READ_CHUNK, padded.length - off);
        readBack.set(await prog.readSection('flash', map.mcu, off, n), off);
      }
      const bad = padded.findIndex((b, i) => readBack[i] !== b);
      if (bad >= 0) {
        this.set({
          ...this.recoveryAfterFailure(),
          phase: {
            name: 'failed', target, kind: 'verify',
            error: `Verify failed at flash offset 0x${bad.toString(16)}: wrote 0x${padded[bad].toString(16).padStart(2, '0')}, read 0x${readBack[bad].toString(16).padStart(2, '0')}.`,
          },
        });
        return;
      }
      // The flash is verified: a failure from here on (fuse read) needs no recovery.
      verified = true;
      let fusesUnchanged: boolean | null = null;
      if (this.s.backup) {
        phase('fuses', 0, 1);
        const f = await prog.readSection('fuses', map.mcu, 0, map.regions.fuses.size);
        const before = this.s.backup.sections.fuses.data;
        fusesUnchanged = f.length === before.length && f.every((b, i) => b === before[i]);
      }
      // Read the settings the new firmware starts with, still inside the flashing phase so no
      // other action uses the programmer meanwhile (add-settings-after-flash D1).
      let eeprom: Uint8Array | null = null;
      let settingsError: string | null = null;
      if (this.s.backup && this.deps.catalog) {
        phase('settings', 0, 1);
        try {
          eeprom = await prog.readSection('eeprom', map.mcu, 0, map.regions.eeprom.size);
        } catch (e) {
          settingsError = `The settings could not be read after flashing (${(e as Error).message}). Reconnect the light to see them.`;
        }
      }
      this.set({
        phase: { name: 'verified', target, fusesUnchanged }, recovery: null,
        ...(settingsError ? { settings: { kind: 'error', message: settingsError } as SettingsState } : {}),
      });
      if (eeprom) {
        const version = extractVersion(padded, knownModels(this.s.manifest));
        await this.checkSettings({ flash: padded, versionString: version.status === 'found' ? version.version.raw : null, eeprom }, true);
      }
      await this.refreshLibrary();
    } catch (e) {
      this.set({ ...(verified ? { recovery: null } : this.recoveryAfterFailure()), phase: { name: 'failed', target, kind: 'connection', error: (e as Error).message } });
    }
  }

  /**
   * After a failed write to an ISP light: remember the model group of the backup taken before
   * it (an earlier recovery group wins: it holds the backup from before the first failure).
   */
  private recoveryAfterFailure(): Partial<State> {
    const d = this.s.device!;
    if (protocolOf(d) !== 'isp' || this.s.recovery) return {};
    const b = this.s.backup;
    const l = this.s.library;
    const chipId = b ? libraryKey(b) : null;
    // Only a backup that is actually stored can be offered after the reconnect.
    if (!b?.modelNumber || !chipId || !l || l.error || !l.current || l.chip?.chipId !== chipId) return {};
    if (!l.states.some((st) => st.contentId === l.current)) return {};
    return { recovery: { chipId, contentId: l.current, mcu: d.mcu, modelNumber: b.modelNumber, reconnected: false } };
  }
}


/** The raw number after a control edit (add-settings-semantics D4): a whole value, a nibble or a bit of `base`. */
export function applySettingEdit(base: number, edit: SettingEdit): number {
  if ('set' in edit) return edit.set;
  if ('hi' in edit) return ((edit.hi & 0x0f) << 4) | (base & 0x0f);
  if ('lo' in edit) return (base & 0xf0) | (edit.lo & 0x0f);
  return edit.on ? base | (1 << edit.bit) : base & ~(1 << edit.bit);
}
