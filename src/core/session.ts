/**
 * Headless light session (add-embeddable-widget D1): connect, identify, back up, check, write
 * and verify settings, with no DOM and no storage. The `<anduril-light>` widget is its first user.
 *
 *   idle -> connecting -> reading -> ready -> confirming -> writing -> verifying -> ready | failed
 *
 * One operation runs at a time (D4); a second call rejects with `busy` and leaves the first alone.
 * The connection and the backup stay after `read()` and are reused by `write()` while the same
 * light answers on the same connection (D5). Every backup is handed to the host before any write
 * (D10). A write needs the build the image was made for, a light build whose layout and facts
 * agree with it (D6), the host's narrowing checks (D7), a valid image (D8) and the user's
 * confirmation (D9). `writeEeprom()` (add-host-layout-write) writes an image whose layout the host
 * answers for: our checks where the catalog has the light's layout, changed bytes otherwise.
 */
import type { Mcu } from '../lib/mcu';
import type { EepromLayout, LayoutEvidence, ManifestEntry, ReleaseManifest } from '../lib/manifest';
import { sourceLabel } from '../lib/manifest';
import { matchBuild, type BuildMatch, type CatalogSource } from '../lib/build-match';
import { buildBackupZip, type Backup, type BackupSection } from '../lib/backup';
import { sha256Hex } from '../lib/hash';
import { buildOf, extractVersion, parseVersionString, type VersionResult } from '../lib/version';
import { decode, diff, type Change } from '../lib/settings';
import { describeChange, type ChangeText } from '../lib/settings-model';
import { layoutsAgree } from '../lib/layout-agree';
import { checkImage, readRawImage } from '../lib/image-check';
import { writeCheck, writeCheckText } from '../lib/write-check';
import { MEMORY_MAPS, formatSerial, formatSignature, mcuForSignature, regionOf, type Protocol } from '../workflow/memory-map';
import { AdapterError, NoDeviceError, type Programmer } from '../workflow/programmer';
import { diffBytes, hexOffset, writeEepromBytes, writeSettingsBlock, type ByteChange } from './settings-write';
import type { WritePlan } from '../lib/settings';
import { flashImage, imageTooLarge, padImage } from './flash-write';
import { compareHex, parseFirmwareHex, type HexComparison } from '../lib/firmware-hex';
import { isBrowserFlashable, layoutEvidence, sortReleasesNewestFirst } from '../lib/manifest';

// ---------------------------------------------------------------- errors

export const ERROR_CODES = [
  'cancelled', 'busy', 'unsupported-browser', 'no-adapter', 'no-light', 'locked',
  'unknown-build', 'mismatch', 'invalid-image', 'connection', 'verify', 'light-changed', 'catalog',
  'invalid-options',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** A rejection of `read()` or `write()` (D11); `message` is the text the widget shows. */
export class AndurilLightError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    /**
     * `mismatch`: the field, expected and found value; `invalid-image`: the problems; a failed
     * `flash()` (`verify`, `connection`): the stage that failed and that a retry is offered.
     */
    readonly detail?: { field?: string; expected?: string; found?: string; problems?: string[]; stage?: 'flash' | 'settings'; retry?: boolean },
  ) {
    super(message);
    this.name = 'AndurilLightError';
  }
}

// ---------------------------------------------------------------- state

export interface Progress {
  done: number;
  total: number;
}

export interface SessionDevice {
  mcu: Mcu;
  protocol: Protocol;
  /** `1E 94 21` */
  signature: string;
  /** Factory serial number as uppercase hex; null on ISP MCUs or when unreadable. */
  serial: string | null;
  flashBytes: number;
}

/** A change waiting for confirmation, by meaning. */
export interface PendingChange extends Change {
  text: ChangeText;
}

export type SessionPhase =
  | { name: 'idle' }
  | { name: 'connecting' }
  | { name: 'reading'; section: BackupSection | 'catalog'; progress: Progress }
  | { name: 'ready' }
  | {
    name: 'confirming';
    /** By meaning; empty for a write without the flasher's layout. */
    changes: PendingChange[];
    /** `writeEeprom()`: the outcome of the version check (add-host-layout-write D2, D4). */
    version?: VersionCheck;
    /** `writeEeprom()` by meaning: the host's note, shown as text; null without one (D4). */
    note?: string | null;
    /** `writeEeprom()` without the flasher's layout: what the user confirms (D4). */
    bytes?: ByteConfirmation;
    /** `flash()`: firmware and settings the user confirms (add-widget-flash D5). */
    flash?: FlashConfirmation;
    /** The retry of a failed flash, after the reconnected light was checked (add-widget-flash D6): one key, no review. */
    retry?: RetryOffer;
  }
  /** `flash()`: chip erase, page writes, read-back of the flash (add-widget-flash D6). */
  | { name: 'flashing'; stage: 'erase' | 'write' | 'verify'; progress: Progress }
  | { name: 'writing'; progress: Progress }
  | { name: 'verifying'; progress: Progress }
  | { name: 'failed'; code: ErrorCode; message: string };

/** The light's version string against the build the host says the image is for (add-host-layout-write D2). */
export interface VersionCheck {
  outcome: 'match' | 'missing' | 'differs';
  madeFor: { model: string; build: string };
  /** Model and build of the light's version string; null when it has none (or none that parses). */
  light: { model: string; build: string } | null;
}

/**
 * How the light was identified when the flasher has no layout for it: a catalog build without a
 * settings layout, its version string only, or no version string.
 */
export type Identified =
  /** A catalog build with a layout, written as bytes (layout mode `skip`, or `advise` after a failed check; D7). */
  /** `source`: the match's source as `sourceLabel` names it, '' when unknown. */
  | { kind: 'known'; model: string; name: string; source: string }
  | { kind: 'no-layout'; model: string; name: string; source: string }
  | { kind: 'version-only'; versionString: string }
  | { kind: 'no-version' };

/** The confirmation of a write without the flasher's layout (add-host-layout-write D4). */
export interface ByteConfirmation {
  madeFor: { model: string; build: string };
  identified: Identified;
  /** The host's note, shown as text under "Note from {host}:"; null without one. */
  note: string | null;
  /** The layout mode the host chose (D7). */
  layoutMode: LayoutMode;
  /** Layout mode `advise`: the flasher's checks that failed, the unreadable catalog, or `NO_LAYOUT_WARNING`; empty otherwise. */
  warnings: string[];
  bytes: ByteChange[];
}

/** What the host's keep hook made of the latest backup: its word, or its failure. */
export type KeepState = { kind: 'kept'; word: string } | { kind: 'fault'; message: string };

export interface SessionState {
  phase: SessionPhase;
  /** The adapter last opened: serial UPDI or ISP through a USBasp; null before. */
  adapter: Protocol | null;
  device: SessionDevice | null;
  /** The backup of this session: read before any write, never changed by a write. */
  backup: Backup | null;
  /** The build running on the light; null until the backup is matched. */
  match: BuildMatch | null;
  /** The light's EEPROM as last read or written in this session. */
  eeprom: Uint8Array | null;
  /** Null without a keep hook or before it answered. */
  keep: KeepState | null;
  zipSaved: boolean;
  /** The last error (fault) or a plain message (info), as the widget shows it. */
  notice: { level: 'fault' | 'info'; text: string; code?: ErrorCode } | null;
  /** Number of changes (or bytes, see `writtenBytes`) of the last verified write; null otherwise. */
  written: number | null;
  /** The last verified write was a write without the flasher's layout: `written` counts bytes. */
  writtenBytes: boolean;
  /** Why the catalog could not be read when the light was matched; null when it was read (D11). */
  catalogError: string | null;
  /** A failed `flash()` this session can retry (add-widget-flash D6); null otherwise. Memory only. */
  retry: RetryOffer | null;
  /** A failed flash was dropped (start over, another light): point to restoring the backup ZIP on the flasher page. */
  restoreHint: boolean;
  /** The firmware the last verified `flash()` wrote; null otherwise. */
  flashed: { model: string | null; build: string | null; name: string | null; settings: boolean } | null;
}

/** A retry a failed flash left (add-widget-flash D6). */
export interface RetryOffer {
  /** `flash`: from the erase; `settings`: the flash was verified, only the settings are written. */
  stage: 'flash' | 'settings';
}

/** How much the version string in the firmware has to agree with the light (add-widget-flash D3). */
export type HexMode = 'enforce' | 'advise' | 'skip';

/** What `flash()` writes (add-widget-flash D2). */
export type FlashSource =
  | 'latest'
  | { build: string; model?: string }
  | { hex: string | Uint8Array };

export interface FlashOptions {
  source: FlashSource;
  /** `advise` (default), `enforce` or `skip`. */
  hexMode?: HexMode;
  /** Settings written right after the verified flash (1-step; add-widget-flash D4). */
  eeprom?: { bytes: string | Uint8Array; layoutMode?: LayoutMode };
  require?: Requirements;
  adapter?: AdapterHint;
}

export interface FlashSettingsResult {
  /** The bytes written over the erased EEPROM, ascending by offset. */
  bytes: ByteChange[];
  /** The flashed build's layout was known and the image passed its checks. */
  layoutChecked: boolean;
  /** Layout mode `advise`: what the user was warned about; empty otherwise. */
  layoutWarnings: string[];
  /** The EEPROM read back after the write. */
  eeprom: Uint8Array;
}

export interface FlashResult {
  source: 'catalog' | 'host';
  /** The new firmware, as `read()` reports a light. */
  model: string | null;
  build: string | null;
  name: string | null;
  layout: EepromLayout | null;
  evidence: LayoutEvidence | null;
  /** The hex mode warnings the user confirmed; empty when there were none. */
  hexWarnings: string[];
  flashVerified: true;
  /** 1-step only. */
  settings?: FlashSettingsResult;
}

/** The confirmation of a flash (add-widget-flash D5). */
export interface FlashConfirmation {
  light: { model: string | null; name: string | null; build: string | null; mcu: Mcu };
  /** The firmware to be flashed; null in hex mode `skip` (only the light is named). */
  firmware:
    | { source: 'catalog'; model: string; name: string; build: string; release: string }
    | { source: 'host'; versionString: string | null; model: string | null; build: string | null }
    | null;
  hexMode: HexMode;
  /** Hex mode `advise`: what does not agree with the light. */
  hexWarnings: string[];
  /** 1-step: the settings written after the flash; null: they are reset to the firmware's defaults. */
  settings: {
    bytes: number;
    /** The flashed build's layout the image was checked against; null when it was not. */
    checkedAgainst: { model: string; name: string; source: string } | null;
    layoutMode: LayoutMode;
    warnings: string[];
  } | null;
}

// ---------------------------------------------------------------- host API

/** Values the host requires of the light (D7); each given one must equal the light's. */
export interface Requirements {
  model?: string;
  mcu?: string;
  /** Build date `YYYY-MM-DD`. */
  build?: string;
  serial?: string;
}

/** The adapter to open when the browser has to ask (D4); the widget's concern, ignored by the session. */
export type AdapterHint = 'updi' | 'usbasp';

export interface ReadOptions {
  require?: Requirements;
  adapter?: AdapterHint;
}

export interface WriteOptions {
  /** Intel HEX text or bytes from EEPROM address 0. */
  eeprom: string | Uint8Array;
  /** The build the image was made for. */
  madeFor: { model: string; build: string };
  require?: Requirements;
  adapter?: AdapterHint;
}

/**
 * How much the flasher's layout knowledge counts in `writeEeprom()` (add-host-layout-write D7):
 * `enforce` requires a known layout and rejects on a failed check, `advise` (default) states every
 * finding and writes bytes, `skip` always writes bytes.
 */
export type LayoutMode = 'enforce' | 'advise' | 'skip';

export interface WriteEepromOptions extends WriteOptions {
  /** Free text shown to the user under "Note from {host}:", at most 500 characters. */
  note?: string;
  /** `strict` (default): a missing or differing version string rejects; `warn`: the user is told. */
  version?: 'strict' | 'warn';
  /** `advise` (default), `enforce` or `skip` (D7). */
  layoutMode?: LayoutMode;
}

export interface ReadResult {
  model: string | null;
  build: string | null;
  mcu: Mcu;
  /** Catalog name of the build, e.g. `hank-lume-x1`; null for an unknown build. */
  name: string | null;
  serial: string | null;
  eeprom: Uint8Array;
  layout: EepromLayout | null;
  /**
   * How the build was matched (add-defaults-match D4): `identical` when the flash is the catalog
   * hex of an identical build, `defaults` when matched by the build's default values; null for an
   * unknown build.
   */
  evidence: LayoutEvidence | null;
  backup: Backup;
  /** Why the catalog could not be read (the layout is then null); null when it was read. */
  catalogError: string | null;
}

export interface WriteResult {
  changes: { label: string; name: string; from: string; to: string; field: string; old: number; new: number }[];
  /** The EEPROM read back after the write (the light's EEPROM when nothing changed). */
  eeprom: Uint8Array;
}

export interface WriteEepromResult {
  /** The bytes that changed, ascending by offset. */
  bytes: ByteChange[];
  /** By meaning; empty when the layout was not checked. */
  changes: WriteResult['changes'];
  /** The light's build is in the catalog with a layout, and the image was checked against it. */
  layoutChecked: boolean;
  versionCheck: VersionCheck['outcome'];
  /** Layout mode `advise`: the checks that failed (or the unreadable catalog); empty otherwise. */
  layoutWarnings: string[];
  /** The EEPROM read back after the write (the light's EEPROM when nothing changed). */
  eeprom: Uint8Array;
}

const NOTE_MAX = 500;

/** A finished backup, handed to the host (D10). */
export interface BackupHandover {
  backup: Backup;
  zipName: string;
  zip(): Uint8Array;
}

export interface SessionDeps {
  /** Opens an adapter (the widget decides about the chooser and the user gesture; D4). */
  open(): Promise<Programmer>;
  catalog: CatalogSource;
  now?: () => Date;
  /** The flasher page, linked where a failed flash needs the backup ZIP restored (add-widget-flash D6). */
  flasherUrl?: string;
}

const READ_CHUNK = 256;

const cancelledError = () => new AndurilLightError('cancelled', 'The write was cancelled. Nothing was written.');
const lightChangedError = () => new AndurilLightError('light-changed',
  'Refused: the light\'s settings changed since it was read, so another light may be on the adapter. Nothing was written; the next read or write reads a new backup.');
/** `catalog`, keeping the reason for a warning in layout mode `advise`. */
class CatalogFault extends AndurilLightError {
  constructor(readonly why: string) {
    super('catalog', `Refused: the flasher's firmware list could not be loaded (${why}), so the light's firmware and the settings cannot be checked. Check the connection and try again. Nothing was written.`);
  }
}
const catalogError = (why: string) => new CatalogFault(why);
const catalogWarning = (why: string) => `the flasher's firmware list could not be loaded (${why})`;
/** Layout mode `advise`, a build the flasher has no layout for: the warning in the confirmation and `layoutWarnings` (D7). */
export const NO_LAYOUT_WARNING = 'the flasher has no settings layout for this firmware';
const busyError = () => new AndurilLightError('busy', 'The light is busy with another operation. Wait until it has finished.');

const initial = (): SessionState => ({
  phase: { name: 'idle' }, adapter: null, device: null, backup: null, match: null, eeprom: null, keep: null, zipSaved: false, notice: null, written: null, writtenBytes: false, catalogError: null,
  retry: null, restoreHint: false, flashed: null,
});

/** What the light is, for the host's checks: known after the flash is read. */
interface LightFacts {
  model: string | null;
  mcu: string;
  build: string | null;
  serial: string | null;
}

/** The matched entry's build as its version string names it, for messages; the release without one. */
function lightBuild(m: { entry: { embeddedVersion?: string | null }; manifest: { tag: string } }): string {
  return (m.entry.embeddedVersion && buildOf(m.entry.embeddedVersion)) || m.manifest.tag;
}

function versionFacts(v: VersionResult): { model: string | null; build: string | null; raw: string | null } {
  return v.status === 'found'
    ? { model: v.version.modelNumber, build: v.version.buildDate, raw: v.version.raw }
    : { model: null, build: null, raw: null };
}

/** The same facts from a backup, whose version string was found when the light was read. */
function backupFacts(b: Backup): { model: string | null; build: string | null } {
  return { model: b.modelNumber, build: (b.versionString && parseVersionString(b.versionString)?.buildDate) || null };
}

export class Session {
  private s: SessionState = initial();
  private prog: Programmer | null = null;
  private listeners = new Set<(s: SessionState) => void>();
  private backupListeners = new Set<(h: BackupHandover) => void>();
  private running = false;
  /** Start over (or removal of the widget) is under way: new calls are busy until it has finished. */
  private closing = false;
  private current: Promise<unknown> | null = null;
  private decision: { resolve: () => void; reject: (e: AndurilLightError) => void } | null = null;
  /** A failed flash that can be retried (add-widget-flash D6); memory only. */
  private dirty: Dirty | null = null;
  /** The light was flashed (or a flash was started) since the backup was read: the next operation reads a new one. */
  private backupStale = false;
  /** Called with each new backup and awaited before a confirmation (D10). */
  keepBackup: ((h: BackupHandover) => Promise<string | void> | string | void) | null = null;

  constructor(private deps: SessionDeps) {}

  get state(): SessionState {
    return this.s;
  }

  /** Busy: an operation runs (including a confirmation waiting for the user). */
  get busy(): boolean {
    return this.running || this.closing;
  }

  subscribe(fn: (s: SessionState) => void): () => void {
    this.listeners.add(fn);
    fn(this.s);
    return () => this.listeners.delete(fn);
  }

  onBackup(fn: (h: BackupHandover) => void): () => void {
    this.backupListeners.add(fn);
    return () => this.backupListeners.delete(fn);
  }

  private set(patch: Partial<SessionState>): void {
    this.s = { ...this.s, ...patch };
    for (const fn of this.listeners) {
      try {
        fn(this.s);
      } catch {
        // a listener's error is its own: it must not abort an operation on the light
      }
    }
  }

  // ---------------------------------------------------------------- operations

  /** Connect if needed, read the backup and identify the build. */
  read(opts: ReadOptions = {}): Promise<ReadResult> {
    return this.run(async () => {
      await this.ensureBackup(opts.require);
      const s = this.s;
      const m = s.match!;
      const v = backupFacts(s.backup!);
      this.set({ phase: { name: 'ready' } });
      return {
        model: m.kind === 'matched' ? m.entry.modelNumber : v.model,
        build: v.build,
        mcu: s.device!.mcu,
        name: m.kind === 'matched' ? m.entry.name : null,
        serial: s.device!.serial,
        eeprom: s.eeprom!.slice(),
        layout: m.kind === 'matched' ? m.layout : null,
        evidence: m.kind === 'matched' ? m.evidence : null,
        backup: s.backup!,
        catalogError: s.catalogError,
      };
    });
  }

  /** Write the settings of an EEPROM image after the checks and the user's confirmation. */
  write(opts: WriteOptions): Promise<WriteResult> {
    return this.run(async () => {
      const { made, target } = await this.writeFront(opts, 'enforce');
      const m = this.s.match!;
      if (m.kind !== 'matched') {
        throw new AndurilLightError('unknown-build', `Refused: the build on this light is not in the catalog with a settings layout${m.entry ? ` (${m.entry.modelNumber} ${m.entry.name})` : ''}, so its settings cannot be written.`);
      }
      // add-defaults-match D6: a build matched by its default values is written only when its EEPROM fits the layout
      const fits = writeCheck(m.layout, this.s.eeprom!, m.evidence);
      if (!fits.writable) {
        throw new AndurilLightError('unknown-build', `Refused: this light's build was matched by its default values (${m.entry.modelNumber} ${m.entry.name}, ${sourceLabel(m.manifest)}), and its settings cannot be written safely. ${writeCheckText(fits)} Nothing was written.`);
      }
      let image: { layout: EepromLayout };
      try {
        image = await target!;
      } catch (e) {
        // An image made for the light's own build, which the catalog knows only by its default values (vendor firmware).
        const own = this.s.backup!.versionString ? parseVersionString(this.s.backup!.versionString) : null;
        const isOwn = m.evidence === 'defaults' && own?.modelNumber === made.model.trim() && own.buildDate === made.build.trim();
        if (!(e instanceof AndurilLightError && e.code === 'unknown-build' && isOwn)) throw e;
        image = { layout: m.layout };
      }
      const differs = layoutsAgree(image.layout, m.layout);
      if (differs) {
        throw new AndurilLightError('mismatch',
          `Refused: the image was made for ${made.model} ${made.build}, whose settings differ from this light's build (${m.entry.modelNumber} ${lightBuild(m)}) in ${differs.what}: ${differs.image} against ${differs.light}.`,
          { field: differs.what, expected: differs.image, found: differs.light });
      }
      const current = decode(m.layout, this.s.eeprom!);
      const check = checkImage(m.layout, opts.eeprom, current.values);
      if (!check.ok) {
        throw new AndurilLightError('invalid-image', `Refused: the image cannot be written: ${check.problems.join('; ')}.`, { problems: check.problems });
      }
      const changes = diff(m.layout, current.values, check.values);
      if (changes.length === 0) {
        this.set({ phase: { name: 'ready' }, notice: { level: 'info', text: 'The image holds the settings the light has already. Nothing was written.' } });
        return { changes: [], eeprom: this.s.eeprom!.slice() };
      }
      const pending = changes.map((c) => ({ ...c, text: describeChange(m.layout, c) }));
      await this.confirmation({ name: 'confirming', changes: pending });
      const { plan: _plan, ...result } = await this.writeConfirmed(m.layout, check.values, pending);
      return result;
    });
  }

  /**
   * Write an EEPROM image whose layout the host answers for (add-host-layout-write): the light's
   * version string is checked against `madeFor`; a light whose build the catalog has with a layout
   * gets the checks of `write()`, any other light the image's changed bytes (refused in layout mode
   * `enforce`), both after the user's confirmation (D1, D7).
   */
  writeEeprom(opts: WriteEepromOptions): Promise<WriteEepromResult> {
    return this.run(async () => {
      // Read once: a getter cannot show one value to the checks and another to the user.
      const o = eepromOptions(opts);
      const { made, target } = await this.writeFront(o, o.layoutMode);
      const version = this.versionCheck(made);
      if (o.version === 'strict') strictVersion(version);
      const raw = readRawImage(o.eeprom, this.s.eeprom!.length);
      if (!raw.ok) throw imageError(raw.problems);
      const bytes = (warnings: string[]) => this.writeBytes(raw.bytes, version, o.note, o.layoutMode, warnings);
      if (o.layoutMode === 'skip') return bytes([]);
      if (this.s.match!.kind !== 'matched') {
        if (o.layoutMode === 'enforce') {
          throw new AndurilLightError('unknown-build', `Refused: the flasher does not know where the firmware on this light (${identifiedText(this.identified())}) keeps its settings, and this page writes only settings the flasher can check (layout mode enforce). Nothing was written.`);
        }
        // `advise`: a catalog that stayed unreachable, or a build without a layout, is a warning (D7).
        return bytes([this.s.catalogError ? catalogWarning(this.s.catalogError) : NO_LAYOUT_WARNING]);
      }
      const warnings = o.layoutMode === 'advise' ? [] as string[] : null;
      const known = await this.knownChecks(raw.bytes, made, target!, warnings);
      return known ? this.writeKnown(known, version, o.note) : bytes(warnings!);
    });
  }

  /**
   * Flash firmware (add-widget-flash): the latest catalog release for the light's model, a named
   * catalog build or the page's own hex, checked against the light as `hexMode` says, after a
   * backup and the user's confirmation; with `eeprom`, the settings are written after the
   * verified flash. Everything is checked before the chip is erased.
   */
  flash(opts: FlashOptions): Promise<FlashResult> {
    return this.run(async () => {
      const o = flashOptions(opts);
      // Fetched while the light is read: the device chooser must open first, inside the user gesture.
      const models = this.catalogModels();
      models.catch(() => undefined);
      await this.ensureBackup(o.require);
      const device = this.s.device!;
      const lightModel = this.s.backup!.modelNumber;
      const fw = await this.firmwareOf(o.source, lightModel);
      const tooLarge = imageTooLarge(device.mcu, fw.image.length);
      if (tooLarge) {
        throw new AndurilLightError('invalid-image', `${tooLarge.replace(/\.$/, '')} on this light (${device.mcu}). Nothing was erased.`, { problems: [tooLarge] });
      }
      const hex = await this.hexCheck(o.hexMode, fw, lightModel, models);
      const target = await this.flashedBuild(fw, hex.comparison);
      const settings = o.eeprom ? this.flashSettings(o.eeprom, target) : null;
      const m = this.s.match!;
      const lightVersion = this.s.backup!.versionString ? parseVersionString(this.s.backup!.versionString) : null;
      await this.confirmation({
        name: 'confirming', changes: [],
        flash: {
          light: { model: lightModel, name: m.kind === 'matched' ? m.entry.name : null, build: lightVersion?.buildDate ?? null, mcu: device.mcu },
          // Hex mode `skip` names only the light, whatever the source (spec "Hex mode skip").
          firmware: o.hexMode === 'skip' ? null
            : fw.source === 'catalog'
              ? { source: 'catalog', model: fw.entry.modelNumber, name: fw.entry.name, build: target.build ?? fw.manifest.tag, release: sourceLabel(fw.manifest) }
              : { source: 'host', versionString: hex.comparison?.hexVersion ?? null, model: hex.comparison?.hexModel ?? null, build: hex.comparison?.hexBuild ?? null },
          hexMode: o.hexMode,
          hexWarnings: hex.warnings,
          settings: settings && {
            bytes: settings.bytes, checkedAgainst: settings.layoutChecked ? target.label : null, layoutMode: settings.layoutMode, warnings: settings.warnings,
          },
        },
      });
      await this.reconnectSame();
      await this.recheck(this.s.eeprom!);
      const d = this.s.device!;
      return this.runStages({
        mcu: d.mcu, signature: d.signature, serial: d.serial,
        padded: padImage(d.mcu, fw.image),
        backupFlash: this.s.backup!.sections.flash.data,
        settings,
        flashVerified: false,
        match: target.match,
        result: {
          source: fw.source, model: target.model, build: target.build, name: target.name,
          layout: target.layout, evidence: target.layout ? layoutEvidence(target.layout) : null,
          hexWarnings: hex.warnings, flashVerified: true,
        },
      }, 'flash');
    });
  }

  /**
   * Finish a failed flash (add-widget-flash D6): reconnect if needed, check that the light is the
   * one whose flash failed and that its flash holds the backup's or the new firmware's pages, then
   * after one press run the stages again (only the settings when the flash was verified). No new
   * backup, no hex mode check, no second review.
   */
  retry(): Promise<FlashResult> {
    return this.run(async () => {
      const d = this.dirty;
      if (!d) throw new AndurilLightError('invalid-options', 'Refused: there is no failed flash to retry. Nothing was written.');
      if (!(this.prog && this.s.device && (await this.sameLight()))) {
        await this.drop();
        this.set({ device: null });
        await this.connect();
      }
      const dev = this.s.device!;
      const sameChip = dev.mcu === d.mcu && dev.signature === d.signature && dev.serial === d.serial;
      const flash = sameChip ? await this.readFlashForRetry() : null;
      const content = flash ? retryContent(flash, d, MEMORY_MAPS[d.mcu].flashPageSize) : 'other';
      if (content === 'other') {
        this.dirty = null;
        await this.drop();
        this.set({ ...initial(), adapter: this.s.adapter, restoreHint: true });
        throw new AndurilLightError('light-changed',
          `Refused: the light on the adapter is not the one whose flash failed${sameChip ? ', or its flash was changed since' : ''}. The firmware and the backup of the failed flash were dropped; nothing was written. ${this.restoreText()}`);
      }
      const from = d.flashVerified && content === 'new' ? 'settings' : 'flash';
      this.set({ retry: { stage: from } });
      await this.confirmation({ name: 'confirming', changes: [], retry: { stage: from } });
      return this.runStages(d, from);
    });
  }

  /** The user pressed "write" in the confirmation. */
  confirm(): void {
    const d = this.decision;
    if (this.s.phase.name !== 'confirming' || !d) return;
    this.decision = null;
    d.resolve();
  }

  /** The user pressed "cancel" in the confirmation. */
  cancel(): void {
    const d = this.decision;
    if (this.s.phase.name !== 'confirming' || !d) return;
    this.decision = null;
    d.reject(cancelledError());
  }

  /**
   * Close the connection and drop the session backup. A confirmation is cancelled; another
   * running operation is let finish first. New calls are busy until the session is reset.
   */
  async startOver(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    try {
      this.cancel();
      await this.current?.catch(() => undefined);
      await this.drop();
      // A dropped failed flash: the way back is the backup ZIP on the flasher page (add-widget-flash D6).
      const hadRetry = !!this.dirty;
      this.dirty = null;
      this.backupStale = false;
      this.set({ ...initial(), restoreHint: hadRetry });
    } finally {
      this.closing = false;
      this.set({});
    }
  }

  markZipSaved(): void {
    if (this.s.backup) this.set({ zipSaved: true });
  }

  handover(): BackupHandover | null {
    const b = this.s.backup;
    return b ? { backup: b, zipName: buildBackupZip(b).name, zip: () => buildBackupZip(b).bytes } : null;
  }

  // ---------------------------------------------------------------- internals

  /**
   * The front `write()` and `writeEeprom()` share: argument checks (with `extra`) before
   * connecting, the build the image was made for resolved meanwhile, the backup, and the catalog
   * tried again when it was unreachable while the light was read.
   */
  private async writeFront(opts: WriteOptions, layoutMode: LayoutMode): Promise<{
    made: { model: string; build: string };
    /** Null in layout mode `skip`, which does not look the build up. */
    target: Promise<{ entry: ManifestEntry; manifest: ReleaseManifest; layout: EepromLayout }> | null;
  }> {
    const made = opts?.madeFor;
    if (typeof made?.model !== 'string' || typeof made?.build !== 'string' || !made.model.trim() || !made.build.trim()) {
      throw new AndurilLightError('invalid-image', 'Refused: the image does not name the model and build it was made for.');
    }
    if (!(typeof opts.eeprom === 'string' || opts.eeprom instanceof Uint8Array)) {
      throw new AndurilLightError('invalid-image', 'Refused: no EEPROM image was given (Intel HEX text or bytes).');
    }
    // Resolved while the light is read: the device chooser must open first, inside the user gesture.
    const target = layoutMode === 'skip' ? null : this.resolveBuild(made.model.trim(), made.build.trim());
    target?.catch(() => undefined);

    await this.ensureBackup(opts.require);
    if (this.s.catalogError && layoutMode !== 'skip') {
      // The backup was read while the catalog was unreachable: try again before refusing.
      this.set({ phase: { name: 'reading', section: 'catalog', progress: { done: 1, total: 1 } } });
      this.set(await this.matchLight(this.s.backup!));
      // Only `enforce` refuses; `advise` states the outage in the confirmation (add-host-layout-write D7).
      if (this.s.catalogError && layoutMode === 'enforce') throw catalogError(this.s.catalogError);
    }
    return { made, target };
  }

  /** The light's version string against `madeFor` (add-host-layout-write D2). */
  private versionCheck(made: { model: string; build: string }): VersionCheck {
    const madeFor = { model: made.model.trim(), build: made.build.trim() };
    const raw = this.s.backup!.versionString;
    const v = raw ? parseVersionString(raw) : null;
    if (!v) return { outcome: 'missing', madeFor, light: null };
    const light = { model: v.modelNumber, build: v.buildDate };
    const same = light.model === madeFor.model && light.build === madeFor.build;
    return { outcome: same ? 'match' : 'differs', madeFor, light };
  }

  /**
   * `writeEeprom()` on a light whose build the catalog has with a layout: the checks of `write()`
   * (D1). With `warnings` null (layout mode `enforce`) a failed check rejects; otherwise (`advise`)
   * every failure is collected there and the result is null (D7).
   */
  private async knownChecks(
    image: Map<number, number>, made: { model: string; build: string },
    target: Promise<{ layout: EepromLayout }>, warnings: string[] | null,
  ): Promise<{ layout: EepromLayout; values: number[][]; changes: Change[] } | null> {
    const fail = (e: AndurilLightError, warning: string) => {
      if (!warnings) throw e;
      warnings.push(warning);
    };
    const m = this.s.match as Extract<BuildMatch, { kind: 'matched' }>;
    const which = `${m.entry.modelNumber} ${m.entry.name}, ${sourceLabel(m.manifest)}`;
    const fits = writeCheck(m.layout, this.s.eeprom!, m.evidence);
    if (!fits.writable) {
      fail(new AndurilLightError('unknown-build', `Refused: this light's build was matched by its default values (${which}), and its settings cannot be written safely. ${writeCheckText(fits)} Nothing was written.`),
        `this light was recognised only by its default values (${which}), and its saved settings do not fit that firmware: ${writeCheckText(fits)}`);
    }
    let made_: { layout: EepromLayout } | null = null;
    try {
      made_ = await target;
    } catch (e) {
      if (e instanceof AndurilLightError && e.code === 'unknown-build') {
        // A build the catalog does not have: the image is checked against the light's layout alone.
        made_ = { layout: m.layout };
      } else if (e instanceof CatalogFault) {
        fail(e, `${catalogWarning(e.why)}, so the layout of ${made.model} ${made.build} was not compared with the light's`);
      } else {
        throw e;
      }
    }
    const differs = made_ && layoutsAgree(made_.layout, m.layout);
    if (differs) {
      fail(new AndurilLightError('mismatch',
        `Refused: the image was made for ${made.model} ${made.build}, whose settings differ from this light's build (${m.entry.modelNumber} ${lightBuild(m)}) in ${differs.what}: ${differs.image} against ${differs.light}. Nothing was written.`,
        { field: differs.what, expected: differs.image, found: differs.light }),
      // The user's line names what differs, not the layouts' details (those are in enforce's error).
      `these settings were made for firmware ${made.model} ${made.build}, which stores ${differs.what} differently from this light's firmware, so they may come out wrong`);
    }
    // A partial image is laid over the light's EEPROM: bytes it does not cover keep their values.
    const planned = this.s.eeprom!;
    const merged = planned.slice();
    for (const [a, b] of image) merged[a] = b;
    const blockEnd = m.layout.eepStart + 1 + m.layout.size;
    const outside = diffBytes(planned, image).filter((c) => c.offset < m.layout.eepStart || c.offset >= blockEnd);
    if (outside.length) {
      const at = outside.map((c) => hexOffset(c.offset)).join(', ');
      const n = `${outside.length} ${outside.length === 1 ? 'byte' : 'bytes'}`;
      fail(new AndurilLightError('invalid-image', `Refused: the image also changes ${n} outside the firmware's settings (at ${at}), which the flasher cannot check. Nothing was written.`, { problems: [`changes outside the settings at ${at}`] }),
        `the image also changes ${n} outside the firmware's settings (at ${at}), which the flasher cannot check`);
    }
    const current = decode(m.layout, planned);
    const check = checkImage(m.layout, merged, current.values);
    if (!check.ok) {
      if (!warnings) throw imageError(check.problems);
      for (const p of check.problems) warnings.push(p);
    }
    if (warnings?.length || !check.ok) return null;
    return { layout: m.layout, values: check.values, changes: diff(m.layout, current.values, check.values) };
  }

  /** The known branch after its checks passed: changes by meaning, confirmed and written (D1). */
  private async writeKnown(
    known: { layout: EepromLayout; values: number[][]; changes: Change[] }, version: VersionCheck, note: string | null,
  ): Promise<WriteEepromResult> {
    const { layout, values, changes } = known;
    if (changes.length === 0) {
      this.set({ phase: { name: 'ready' }, notice: { level: 'info', text: 'The image holds the settings the light has already. Nothing was written.' } });
      return { bytes: [], changes: [], layoutChecked: true, versionCheck: version.outcome, layoutWarnings: [], eeprom: this.s.eeprom!.slice() };
    }
    const pending = changes.map((c) => ({ ...c, text: describeChange(layout, c) }));
    const planned = this.s.eeprom!.slice();
    await this.confirmation({ name: 'confirming', changes: pending, version, note });
    const { plan, ...result } = await this.writeConfirmed(layout, values, pending);
    const bytes: ByteChange[] = [];
    plan.image.forEach((b, k) => {
      const offset = layout.eepStart + k;
      if (planned[offset] !== b) bytes.push({ offset, old: planned[offset], new: b });
    });
    return { bytes, changes: result.changes, layoutChecked: true, versionCheck: version.outcome, layoutWarnings: [], eeprom: result.eeprom };
  }

  /** `writeEeprom()` without the flasher's layout: the image's changed bytes (D3, D4, D5). */
  private async writeBytes(
    image: Map<number, number>, version: VersionCheck, note: string | null, layoutMode: LayoutMode, warnings: string[],
  ): Promise<WriteEepromResult> {
    const planned = this.s.eeprom!.slice();
    const bytes = diffBytes(planned, image);
    if (bytes.length === 0) {
      this.set({ phase: { name: 'ready' }, notice: { level: 'info', text: 'The image holds the bytes the light has already. Nothing was written.' } });
      return { bytes: [], changes: [], layoutChecked: false, versionCheck: version.outcome, layoutWarnings: warnings, eeprom: planned };
    }
    await this.confirmation({
      name: 'confirming', changes: [], version,
      bytes: { madeFor: version.madeFor, identified: this.identified(), note, layoutMode, warnings, bytes },
    });
    const prog = this.prog!;
    const mcu = this.s.device!.mcu;
    let result;
    try {
      await this.recheck(planned);
      result = await writeEepromBytes(prog, mcu, planned, image, (stage, done, total) =>
        this.set({ phase: stage === 'write' ? { name: 'writing', progress: { done, total } } : { name: 'verifying', progress: { done, total } } }));
    } catch (e) {
      if (e instanceof AndurilLightError) throw e;
      await this.lose();
      throw new AndurilLightError('connection', `The connection was lost while writing the EEPROM (${(e as Error).message}). Reconnect the light; the EEPROM from before the write is in the backup taken before it.`);
    }
    this.set({ eeprom: result.readBack.slice() });
    if (!result.ok) {
      const at = hexOffset(result.offset);
      throw new AndurilLightError('verify', `The EEPROM read back differs from what was written, first at ${at}. The EEPROM from before the write is in the backup taken before it.`, { field: at });
    }
    const n = result.changes.length;
    this.set({
      phase: { name: 'ready' },
      written: n,
      writtenBytes: true,
      notice: { level: 'info', text: `${n} ${n === 1 ? 'byte' : 'bytes'} written and verified. The light starts with them after it is disconnected.` },
    });
    return { bytes: result.changes, changes: [], layoutChecked: false, versionCheck: version.outcome, layoutWarnings: warnings, eeprom: result.readBack.slice() };
  }

  /** How the light was identified, for a write without the flasher's layout (D4). */
  private identified(): Identified {
    const m = this.s.match!;
    if (m.kind === 'matched') return { kind: 'known', model: m.entry.modelNumber, name: m.entry.name, source: sourceLabel(m.manifest) };
    if (m.kind === 'unknown' && m.reason === 'no-layout' && m.entry) {
      return { kind: 'no-layout', model: m.entry.modelNumber, name: m.entry.name, source: m.manifest ? sourceLabel(m.manifest) : '' };
    }
    const raw = this.s.backup!.versionString;
    return raw ? { kind: 'version-only', versionString: raw } : { kind: 'no-version' };
  }

  /**
   * D5: the light is read again after the user's press. Another light on the clip (ISP MCUs have
   * no serial number) or a change during the confirmation shows in its EEPROM.
   */
  /**
   * After the confirmation: the adapter may have been unplugged and plugged back while it waited (the UPDI
   * programmer closes its port at the unplug). Reconnect, and go on only with the light that was read: same
   * signature and serial number. A light without a serial (ISP) can't be told apart, so it is read again first.
   * `recheck` then compares its EEPROM with the backup's.
   */
  private async reconnectSame(): Promise<void> {
    if (await this.sameLight()) return;
    const was = this.s.device!;
    if (!was.serial) {
      throw new AndurilLightError('light-changed', 'Refused: the connection to the light was lost while waiting, and a light without a serial number can\'t be told apart from another. Nothing was written; read the light again.');
    }
    await this.drop();
    try {
      await this.connect({ serial: was.serial });
    } catch (e) {
      if (e instanceof AndurilLightError && e.code === 'mismatch') {
        throw new AndurilLightError('light-changed', 'Refused: another light is on the adapter than the one that was read. Nothing was written; read the light again.');
      }
      throw e;
    }
    if (this.s.device!.signature !== was.signature) {
      throw new AndurilLightError('light-changed', 'Refused: another light is on the adapter than the one that was read. Nothing was written; read the light again.');
    }
  }

  private async recheck(planned: Uint8Array): Promise<void> {
    this.set({ phase: { name: 'writing', progress: { done: 0, total: 1 } } });
    const now = await this.prog!.readSection('eeprom', this.s.device!.mcu, 0, planned.length);
    if (now.length !== planned.length || now.some((b, i) => b !== planned[i])) {
      this.set({ backup: null, match: null, eeprom: null, keep: null, zipSaved: false, catalogError: null });
      throw lightChangedError();
    }
  }

  private async run<T>(op: () => Promise<T>): Promise<T> {
    if (this.running || this.closing) {
      const e = busyError();
      // Shown while the running operation lasts; that operation's own outcome replaces it.
      this.set({ notice: { level: 'fault', text: e.message, code: e.code } });
      throw e;
    }
    this.running = true;
    this.set({ notice: null, written: null, writtenBytes: false });
    const p = (async () => {
      try {
        const result = await op();
        if (this.s.notice?.code === 'busy') this.set({ notice: null });
        return result;
      } catch (e) {
        const err = e instanceof AndurilLightError ? e : new AndurilLightError('connection', `The connection to the light was lost (${(e as Error).message}).`);
        const phase: SessionPhase = err.code === 'verify' || err.code === 'connection'
          ? { name: 'failed', code: err.code, message: err.message }
          : this.prog ? { name: 'ready' } : { name: 'idle' };
        // The user's own cancel is not a fault (add-host-layout-write review).
        this.set({ phase, notice: { level: err.code === 'cancelled' ? 'info' : 'fault', text: err.message, code: err.code } });
        throw err;
      } finally {
        this.running = false;
        this.decision = null;
        this.current = null;
        this.set({}); // listeners see the end of the operation (keys enabled again)
      }
    })();
    this.current = p;
    return p;
  }

  private async drop(): Promise<void> {
    const prog = this.prog;
    this.prog = null;
    if (prog) await prog.disconnect().catch(() => undefined);
  }

  /**
   * Disconnect after a lost connection. The backup stays for "save ZIP" (it holds the settings
   * from before a write), but is never reused: a new connection reads a new one (D5).
   */
  private async lose(): Promise<void> {
    await this.drop();
  }

  /**
   * The session's backup of the connected light: reused when the light on the open connection
   * still answers with the same MCU, signature and serial number, else a new connection and
   * backup. Host requirements are checked before the EEPROM is read or the backup handed over.
   */
  private async ensureBackup(require?: Requirements): Promise<void> {
    if (this.dirty) {
      // Another operation instead of the retry: the failed flash is given up (add-widget-flash D6).
      this.dirty = null;
      this.set({ retry: null, restoreHint: true });
    }
    if (this.prog && this.s.device && (await this.sameLight())) {
      if (!this.s.backup || this.backupStale) return this.readBackup(require);
      const v = backupFacts(this.s.backup);
      checkRequirements(require, { model: v.model, mcu: this.s.device.mcu, build: v.build, serial: this.s.device.serial });
      return;
    }
    await this.drop();
    this.set({ device: null, backup: null, match: null, eeprom: null, keep: null, zipSaved: false, catalogError: null });
    await this.connect(require);
    await this.readBackup(require);
  }

  /** The open connection still reaches the light the backup was read from. */
  private async sameLight(): Promise<boolean> {
    const prog = this.prog!;
    const d = this.s.device!;
    try {
      const sig = await prog.readSignature();
      if (formatSignature(sig) !== d.signature) return false;
      const serial = await readSerial(prog, d.mcu);
      return serial === d.serial;
    } catch {
      return false;
    }
  }

  private async connect(require?: Requirements): Promise<void> {
    this.set({ phase: { name: 'connecting' } });
    let prog: Programmer;
    try {
      prog = await this.deps.open();
    } catch (e) {
      if (e instanceof AndurilLightError) throw e;
      if ((e as Error).name === 'NotFoundError') throw new AndurilLightError('no-adapter', 'No adapter was chosen.');
      if (e instanceof AdapterError) throw new AndurilLightError('no-adapter', e.message);
      throw new AndurilLightError('no-adapter', `The adapter could not be opened (${(e as Error).message}).`);
    }
    this.set({ adapter: prog.protocol });
    try {
      const info = await prog.connect();
      if (info.locked || !info.signature) {
        await prog.disconnect().catch(() => undefined);
        throw new AndurilLightError('locked', 'The light is locked: its lock bits prevent reading memory, so no backup can be made. Nothing was erased or written; unlocking needs the full page.');
      }
      const mcu = mcuForSignature(info.signature);
      const signature = formatSignature(info.signature);
      if (!mcu) {
        await prog.disconnect().catch(() => undefined);
        throw new AndurilLightError('no-light', `The chip on the adapter (signature ${signature}) is not an MCU of any light in the catalog. Nothing will be written.`);
      }
      const serial = await readSerial(prog, mcu);
      checkRequirements(require, { model: null, mcu, build: null, serial }, ['mcu', 'serial']);
      this.prog = prog;
      this.set({ device: { mcu, protocol: info.protocol, signature, serial, flashBytes: MEMORY_MAPS[mcu].regions.flash.size } });
    } catch (e) {
      if (e instanceof AndurilLightError) {
        if (this.prog !== prog) await prog.disconnect().catch(() => undefined);
        throw e;
      }
      await prog.disconnect().catch(() => undefined);
      const text = e instanceof NoDeviceError || e instanceof AdapterError ? e.message : `No light answered (${(e as Error).message}).`;
      throw new AndurilLightError('no-light', text);
    }
  }

  /** Full backup as the page reads it; the host's model and build checks run after the flash. */
  private async readBackup(require?: Requirements): Promise<void> {
    const prog = this.prog!;
    const device = this.s.device!;
    const map = MEMORY_MAPS[device.mcu];
    const createdAt = (this.deps.now ?? (() => new Date()))();
    const sections = {} as Backup['sections'];
    const total = map.sections.reduce((n, sec) => n + regionOf(map, sec).size, 0);
    let done = 0;
    let version: VersionResult | null = null;
    try {
      for (const section of map.sections) {
        const r = regionOf(map, section);
        const data = new Uint8Array(r.size);
        for (let off = 0; off < r.size; off += READ_CHUNK) {
          this.set({ phase: { name: 'reading', section, progress: { done, total } } });
          const n = Math.min(READ_CHUNK, r.size - off);
          const chunk = await prog.readSection(section, device.mcu, off, n);
          if (chunk.length !== n) throw new Error(`short read in ${section} at offset 0x${off.toString(16)}`);
          data.set(chunk, off);
          done += n;
        }
        sections[section] = { address: r.address, data, sha256: await sha256Hex(data) };
        if (section === 'flash') {
          version = await this.versionOf(data);
          const v = versionFacts(version);
          checkRequirements(require, { model: v.model, mcu: device.mcu, build: v.build, serial: device.serial });
        }
      }
    } catch (e) {
      if (e instanceof AndurilLightError) throw e;
      await this.lose();
      throw new AndurilLightError('connection', `The connection was lost while reading the light (${(e as Error).message}). No backup was made; reconnect the light and try again.`);
    }
    this.set({ phase: { name: 'reading', section: 'catalog', progress: { done, total } } });
    const v = versionFacts(version!);
    const backup: Backup = {
      mcu: device.mcu,
      signature: device.signature,
      serial: device.serial,
      createdAt,
      modelNumber: v.model,
      versionString: v.raw,
      flashEmpty: version!.status === 'empty',
      sections,
    };
    const { match, catalogError: catalogFault } = await this.matchLight(backup);
    this.backupStale = false;
    this.set({ backup, match, eeprom: sections.eeprom.data.slice(), zipSaved: false, keep: null, catalogError: catalogFault, flashed: null, restoreHint: false });
    await this.handOver();
  }

  /**
   * The version string in a light's flash. Firmware from before 2023-05-30 has it without a dot
   * (`202112130113`), which counts only with a model the catalog knows: the catalog is asked only for a
   * flash that has no dotted string and does have such digits. Without the catalog it stays unreported.
   */
  private async versionOf(flash: Uint8Array): Promise<VersionResult> {
    const v = extractVersion(flash);
    if (v.status !== 'none' || extractVersion(flash, () => true).status === 'none') return v;
    try {
      const models = await this.catalogModels();
      return extractVersion(flash, (m) => models.has(m));
    } catch {
      return v;
    }
  }

  /** The build on the light; when the catalog cannot be read, unknown with the reason (D11). */
  private async matchLight(backup: Backup): Promise<{ match: BuildMatch; catalogError: string | null }> {
    if (backup.flashEmpty || !backup.versionString) return { match: { kind: 'unknown', reason: 'no-version' }, catalogError: null };
    try {
      return { match: await matchBuild({ flash: backup.sections.flash.data, versionString: backup.versionString, mcu: backup.mcu }, this.deps.catalog), catalogError: null };
    } catch (e) {
      return { match: { kind: 'unknown', reason: 'no-match' }, catalogError: (e as Error)?.message || String(e) };
    }
  }

  /** The backup event, then the keep hook, awaited; neither can stop what follows (D10). */
  private async handOver(): Promise<void> {
    const h = this.handover()!;
    for (const fn of this.backupListeners) {
      try {
        fn(h);
      } catch {
        // a host listener's error is the host's
      }
    }
    const hook = this.keepBackup;
    if (!hook) return;
    try {
      const word = await hook(h);
      this.set({ keep: { kind: 'kept', word: typeof word === 'string' && word.trim() ? word.trim() : 'kept by the page' } });
    } catch (e) {
      this.set({ keep: { kind: 'fault', message: (e as Error)?.message || String(e) } });
    }
  }

  /** The catalog entry and layout of the build an image was made for. */
  private async resolveBuild(model: string, build: string): Promise<{ entry: ManifestEntry; manifest: ReleaseManifest; layout: EepromLayout }> {
    const unknown = () => new AndurilLightError('unknown-build', `Refused: the catalog has no build ${model} ${build} with a settings layout, so the image cannot be read.`);
    const why = (e: unknown) => (e as Error)?.message || String(e);
    let index;
    try {
      index = await this.deps.catalog.index();
    } catch (e) {
      throw catalogError(why(e));
    }
    // A part of the catalog that could not be read may hold the build: then it is `catalog`, not `unknown-build`.
    let fault: string | null = null;
    for (const r of index.releases) {
      let manifest: ReleaseManifest;
      try {
        manifest = await this.deps.catalog.manifest(r.manifest);
      } catch (e) {
        fault ??= why(e);
        continue;
      }
      for (const entry of manifest.entries) {
        if (entry.modelNumber !== model || entry.embeddedVersion !== `${model}.${build}` || !entry.layout) continue;
        let layout: EepromLayout;
        try {
          layout = await this.deps.catalog.layout(manifest, entry.layout);
        } catch (e) {
          fault ??= why(e);
          continue;
        }
        if (!layout.combined) return { entry, manifest, layout };
      }
    }
    throw fault ? catalogError(fault) : unknown();
  }

  private confirmation(phase: Extract<SessionPhase, { name: 'confirming' }>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.decision = { resolve, reject };
      this.set({ phase });
    });
  }

  // ---------------------------------------------------------------- flash internals (add-widget-flash)

  /** Every model number of the catalog's releases with its MCU (D3). */
  private async catalogModels(): Promise<Map<string, string>> {
    const index = await this.deps.catalog.index();
    const models = new Map<string, string>();
    for (const r of index.releases) {
      const m = await this.deps.catalog.manifest(r.manifest);
      for (const e of m.entries) if (!models.has(e.modelNumber)) models.set(e.modelNumber, e.mcu);
    }
    return models;
  }

  /** The firmware of a source (D2): the catalog entry and its hex, or the page's hex. */
  private async firmwareOf(source: ParsedSource, lightModel: string | null): Promise<Firmware> {
    if (source.kind === 'hex') return { source: 'host', image: source.image };
    const why = (e: unknown) => (e as Error)?.message || String(e);
    const model = source.kind === 'latest' ? lightModel : source.model ?? lightModel;
    if (!model) {
      throw new AndurilLightError('unknown-build', source.kind === 'latest'
        ? 'Refused: the light does not report its model (its flash holds no version string), so the flasher cannot tell which release is the latest for it. Nothing was written; the page can name the model.'
        : `Refused: the light does not report its model (its flash holds no version string), so the page has to name the model of build ${source.build}. Nothing was written.`);
    }
    let index;
    try {
      index = await this.deps.catalog.index();
    } catch (e) {
      throw catalogError(why(e));
    }
    let fault: string | null = null;
    let found: { entry: ManifestEntry; manifest: ReleaseManifest } | null = null;
    for (const r of sortReleasesNewestFirst(index.releases)) {
      let manifest: ReleaseManifest;
      try {
        manifest = await this.deps.catalog.manifest(r.manifest);
      } catch (e) {
        // `latest` cannot skip a release it cannot read: that one may be the newest.
        if (source.kind === 'latest') throw catalogError(why(e));
        fault ??= why(e);
        continue;
      }
      const entry = manifest.entries.find((e) => e.modelNumber === model && isBrowserFlashable(e)
        && (source.kind === 'latest' || e.embeddedVersion === `${model}.${source.build}`));
      if (entry) {
        found = { entry, manifest };
        break;
      }
    }
    if (!found) {
      if (fault) throw catalogError(fault);
      throw new AndurilLightError('unknown-build', source.kind === 'latest'
        ? `Refused: the catalog has no firmware for model ${model} that the flasher can write. Nothing was written.`
        : `Refused: the catalog has no build ${model} ${source.build}. Nothing was written.`);
    }
    let image: Uint8Array;
    try {
      image = await this.deps.catalog.hexImage(found.entry, found.manifest);
    } catch (e) {
      throw catalogError(why(e));
    }
    return { source: 'catalog', image, ...found };
  }

  /** The hex mode (D3): rejects in `enforce`, collects warnings in `advise`, looks at nothing in `skip`. */
  private async hexCheck(
    mode: HexMode, fw: Firmware, lightModel: string | null, models: Promise<Map<string, string>>,
  ): Promise<{ comparison: HexComparison | null; warnings: string[] }> {
    const warnings: string[] = [];
    // `latest` is the light's own model by construction; `skip` does not look.
    if (mode === 'skip' || (fw.source === 'catalog' && fw.entry.modelNumber === lightModel && fw.entry.mcu === this.s.device!.mcu)) {
      return { comparison: mode === 'skip' ? null : this.compare(fw.image, lightModel, null), warnings };
    }
    let known: Map<string, string> | null = null;
    try {
      known = await models;
    } catch (e) {
      const why = (e as Error)?.message || String(e);
      if (mode === 'enforce') throw catalogError(why);
      warnings.push(`${catalogWarning(why)}, so the flasher cannot tell whether it knows this firmware's model`);
    }
    const c = this.compare(fw.image, lightModel, known);
    const light = lightModel ?? 'none';
    if (mode === 'enforce') {
      if (c.outcome === 'missing') {
        throw new AndurilLightError('unknown-build', 'Refused: the firmware has no version string, so the flasher cannot tell which light it is for (hex mode enforce). Nothing was written.');
      }
      if (c.outcome === 'unknown-model') {
        throw new AndurilLightError('unknown-build', `Refused: the firmware is for model ${c.hexModel}, which the flasher does not know (hex mode enforce). Nothing was written.`);
      }
      if (c.outcome === 'other-model') {
        throw new AndurilLightError('mismatch', lightModel
          ? `Refused: the firmware is for model ${c.hexModel}, but this light is a ${lightModel}. Nothing was written.`
          : `Refused: the firmware is for model ${c.hexModel}, but this light does not report its model, so the flasher cannot tell whether it fits (hex mode enforce). Nothing was written.`,
        { field: 'model', expected: light, found: c.hexModel! });
      }
      if (c.mcu) {
        throw new AndurilLightError('mismatch', `Refused: the firmware's model ${c.hexModel} has an ${c.mcu.catalog}, but this light has an ${c.mcu.detected}. Nothing was written.`,
          { field: 'mcu', expected: c.mcu.detected, found: c.mcu.catalog });
      }
      return { comparison: c, warnings };
    }
    if (c.outcome === 'missing') warnings.push('the firmware has no version string, so the flasher cannot tell which light it is for');
    if (c.outcome === 'unknown-model') warnings.push(`the firmware is for model ${c.hexModel}, which the flasher does not know`);
    if (c.outcome === 'other-model') {
      warnings.push(lightModel ? `the firmware is for model ${c.hexModel}, but this light is a ${lightModel}` : `the firmware is for model ${c.hexModel}, but this light does not report its model`);
    }
    if (c.mcu) warnings.push(`the firmware's model ${c.hexModel} has an ${c.mcu.catalog}, but this light has an ${c.mcu.detected}`);
    return { comparison: c, warnings };
  }

  /** `compareHex` with the catalog's models; without them (catalog unreachable) every model counts as known. */
  private compare(image: Uint8Array, lightModel: string | null, models: Map<string, string> | null): HexComparison {
    return compareHex(image, lightModel, this.s.device!.mcu,
      (m) => (models ? models.has(m) : true), (m) => models?.get(m) ?? null);
  }

  /** The build being flashed as `read()` would report it, with its layout when the catalog has one (D4, D7). */
  private async flashedBuild(fw: Firmware, c: HexComparison | null): Promise<FlashedBuild> {
    const why = (e: unknown) => (e as Error)?.message || String(e);
    if (fw.source === 'catalog') {
      const { entry, manifest } = fw;
      const build = (entry.embeddedVersion && buildOf(entry.embeddedVersion)) || null;
      const label = { model: entry.modelNumber, name: entry.name, source: sourceLabel(manifest) };
      const base = { model: entry.modelNumber, build, name: entry.name, label };
      if (!entry.layout) return { ...base, layout: null, match: { kind: 'unknown', reason: 'no-layout', entry, manifest }, catalogError: null };
      try {
        const layout = await this.deps.catalog.layout(manifest, entry.layout);
        if (layout.combined) return { ...base, layout: null, match: { kind: 'unknown', reason: 'no-layout', entry, manifest }, catalogError: null };
        return { ...base, layout, match: { kind: 'matched', evidence: layoutEvidence(layout), entry, manifest, layout }, catalogError: null };
      } catch (e) {
        return { ...base, layout: null, match: { kind: 'unknown', reason: 'no-match' }, catalogError: why(e) };
      }
    }
    const v = c ?? this.compare(fw.image, null, null);
    const none = { model: v.hexModel, build: v.hexBuild, name: null, label: null, layout: null };
    if (!v.hexVersion) return { ...none, match: { kind: 'unknown', reason: 'no-version' }, catalogError: null };
    try {
      const match = await matchBuild({ flash: padImage(this.s.device!.mcu, fw.image), versionString: v.hexVersion, mcu: this.s.device!.mcu }, this.deps.catalog);
      if (match.kind !== 'matched') return { ...none, match, catalogError: null };
      return {
        model: match.entry.modelNumber, build: v.hexBuild, name: match.entry.name, layout: match.layout, match,
        label: { model: match.entry.modelNumber, name: match.entry.name, source: sourceLabel(match.manifest) }, catalogError: null,
      };
    } catch (e) {
      return { ...none, match: { kind: 'unknown', reason: 'no-match' }, catalogError: why(e) };
    }
  }

  /**
   * The settings of a 1-step flash (D4): made for the build being flashed, laid over an erased
   * EEPROM and checked as `writeEeprom()`'s layout mode says, all before the erase.
   */
  private flashSettings(e: { bytes: string | Uint8Array; layoutMode: LayoutMode }, target: FlashedBuild): FlashSettings {
    const size = MEMORY_MAPS[this.s.device!.mcu].regions.eeprom.size;
    const raw = readRawImage(e.bytes, size);
    if (!raw.ok) throw imageError(raw.problems);
    const blank = new Uint8Array(size).fill(0xff);
    const count = diffBytes(blank, raw.bytes).length;
    const plan = (layoutChecked: boolean, warnings: string[]): FlashSettings =>
      ({ image: raw.bytes, bytes: count, layoutChecked, layoutMode: e.layoutMode, warnings });
    if (e.layoutMode === 'skip') return plan(false, []);
    const layout = target.layout;
    if (!layout) {
      if (e.layoutMode === 'enforce') {
        if (target.catalogError) throw catalogError(target.catalogError);
        throw new AndurilLightError('unknown-build', 'Refused: the flasher does not know where the firmware being flashed keeps its settings, and this page writes only settings the flasher can check (layout mode enforce). Nothing was written.');
      }
      return plan(false, [target.catalogError ? catalogWarning(target.catalogError) : NO_LAYOUT_WARNING]);
    }
    const warnings: string[] = [];
    const merged = blank.slice();
    for (const [a, b] of raw.bytes) merged[a] = b;
    const blockEnd = layout.eepStart + 1 + layout.size;
    const outside = diffBytes(blank, raw.bytes).filter((c) => c.offset < layout.eepStart || c.offset >= blockEnd);
    if (outside.length) {
      const at = outside.map((c) => hexOffset(c.offset)).join(', ');
      warnings.push(`the image also sets ${outside.length} ${outside.length === 1 ? 'byte' : 'bytes'} outside the firmware's settings (at ${at}), which the flasher cannot check`);
    }
    const check = checkImage(layout, merged);
    if (!check.ok) warnings.push(...check.problems);
    if (warnings.length && e.layoutMode === 'enforce') throw imageError(warnings);
    return plan(warnings.length === 0, warnings);
  }

  /** "If the light stays dark, …": every failed flash points to the flasher page (add-widget-flash D6). */
  private restoreText(): string {
    const url = this.deps.flasherUrl;
    return `If the light stays dark, restore the backup ZIP on the flasher page${url ? ` (${url})` : ''}.`;
  }

  /** The full flash, read for the retry's check; not a backup and not handed over (D6). */
  private async readFlashForRetry(): Promise<Uint8Array> {
    const prog = this.prog!;
    const mcu = this.s.device!.mcu;
    const size = MEMORY_MAPS[mcu].regions.flash.size;
    const data = new Uint8Array(size);
    try {
      for (let off = 0; off < size; off += READ_CHUNK) {
        this.set({ phase: { name: 'reading', section: 'flash', progress: { done: off, total: size } } });
        const n = Math.min(READ_CHUNK, size - off);
        data.set(await prog.readSection('flash', mcu, off, n), off);
      }
    } catch (e) {
      await this.lose();
      throw new AndurilLightError('connection', `The connection was lost while checking the light for the retry (${(e as Error).message}). Reconnect it and retry again.`, { stage: 'flash', retry: true });
    }
    return data;
  }

  /** The flash stages and the settings stages of a 1-step flash, from `from` (D6). */
  private async runStages(d: Dirty, from: 'flash' | 'settings'): Promise<FlashResult> {
    const prog = this.prog!;
    const mcu = d.mcu;
    this.dirty = d;
    this.backupStale = true;
    this.set({ retry: null, restoreHint: false, flashed: null });
    const fail = (stage: 'flash' | 'settings', code: 'connection' | 'verify', text: string) => {
      this.set({ retry: { stage: d.flashVerified ? 'settings' : 'flash' } });
      return new AndurilLightError(code, text, { stage, retry: true });
    };
    if (from === 'flash') {
      d.flashVerified = false;
      let r;
      try {
        r = await flashImage(prog, mcu, d.padded, (stage, done, total) => this.set({ phase: { name: 'flashing', stage, progress: { done, total } } }));
      } catch (e) {
        await this.lose();
        throw fail('flash', 'connection', `The connection was lost while flashing (${(e as Error).message}). Reconnect the same light and retry the flash. ${this.restoreText()}`);
      }
      if (!r.ok) {
        throw fail('flash', 'verify', `The flash read back differs from the firmware, first at 0x${r.offset.toString(16)} (wrote 0x${r.wrote.toString(16).padStart(2, '0')}, read 0x${r.read.toString(16).padStart(2, '0')}). Retry the flash. ${this.restoreText()}`);
      }
      d.flashVerified = true;
    }
    const size = MEMORY_MAPS[mcu].regions.eeprom.size;
    let settings: FlashSettingsResult | undefined;
    let eeprom: Uint8Array | null = null;
    if (d.settings) {
      const lost = (why: string) => fail('settings', 'connection', `The firmware is flashed and verified, but the connection was lost while writing the settings (${why}): the light runs on the firmware's defaults. Reconnect the same light and retry to write the settings.`);
      let w;
      try {
        // Read, not assumed: what the erase left (or a settings write that was cut off).
        const base = await prog.readSection('eeprom', mcu, 0, size);
        w = await writeEepromBytes(prog, mcu, base, d.settings.image, (stage, done, total) =>
          this.set({ phase: stage === 'write' ? { name: 'writing', progress: { done, total } } : { name: 'verifying', progress: { done, total } } }));
      } catch (e) {
        await this.lose();
        throw lost((e as Error).message);
      }
      if (!w.ok) {
        throw fail('settings', 'verify', `The firmware is flashed and verified, but the settings read back differ from what was written, first at ${hexOffset(w.offset)}: the light may start with wrong settings. Retry to write the settings again.`);
      }
      eeprom = w.readBack.slice();
      // `bytes` are the changes over the erased EEPROM, also after a retry that found some written.
      const blank = new Uint8Array(size).fill(0xff);
      settings = { bytes: diffBytes(blank, d.settings.image), layoutChecked: d.settings.layoutChecked, layoutWarnings: d.settings.warnings, eeprom: eeprom.slice() };
    }
    this.dirty = null;
    const r = d.result;
    const what = [r.model, r.name ?? r.build].filter(Boolean).join(' ') || 'the firmware';
    this.set({
      phase: { name: 'ready' }, retry: null, match: d.match, eeprom: eeprom ?? new Uint8Array(size).fill(0xff),
      flashed: { model: r.model, build: r.build, name: r.name, settings: !!settings },
      notice: { level: 'info', text: `Firmware ${what} written and verified${settings ? ', then the settings' : ''}. ${settings ? 'The light starts with them' : 'The light starts with the firmware\'s default settings'} after it is disconnected.` },
    });
    return { ...r, ...(settings ? { settings } : {}) };
  }

  private async writeConfirmed(layout: EepromLayout, values: number[][], pending: PendingChange[]): Promise<WriteResult & { plan: WritePlan }> {
    const prog = this.prog!;
    const mcu = this.s.device!.mcu;
    const planned = this.s.eeprom!;
    let result;
    try {
      await this.recheck(planned);
      result = await writeSettingsBlock(prog, mcu, layout, planned, values, (stage, done, total) =>
        this.set({ phase: stage === 'write' ? { name: 'writing', progress: { done, total } } : { name: 'verifying', progress: { done, total } } }));
    } catch (e) {
      if (e instanceof AndurilLightError) throw e;
      await this.lose();
      throw new AndurilLightError('connection', `The connection was lost while writing settings (${(e as Error).message}). Reconnect the light; the settings from before the write are in the backup taken before it.`);
    }
    this.set({ eeprom: result.readBack.slice() });
    if (!result.ok) {
      throw new AndurilLightError('verify', `The settings read back differ from what was written, first at ${result.field}. The settings from before the write are in the backup taken before it.`, { field: result.field });
    }
    const n = pending.length;
    this.set({
      phase: { name: 'ready' },
      written: n,
      notice: { level: 'info', text: `Settings written and verified (${n} ${n === 1 ? 'change' : 'changes'}). The light starts with them after it is disconnected.` },
    });
    return {
      changes: pending.map((c) => ({ label: c.text.label, name: c.text.name, from: c.text.from, to: c.text.to, field: c.label, old: c.old, new: c.new })),
      eeprom: result.readBack.slice(),
      plan: result.plan,
    };
  }
}

async function readSerial(prog: Programmer, mcu: Mcu): Promise<string | null> {
  try {
    const bytes = await prog.readSerial(mcu);
    return bytes ? formatSerial(bytes) : null;
  } catch {
    return null;
  }
}

const FIELD_WORD: Record<keyof Requirements, string> = { model: 'model', mcu: 'MCU', build: 'build', serial: 'serial number' };

/** Reject with `mismatch` when a required value differs from the light's (D7). */
function checkRequirements(require: Requirements | undefined, light: LightFacts, only?: (keyof Requirements)[]): void {
  if (!require) return;
  for (const field of only ?? (['model', 'mcu', 'build', 'serial'] as const)) {
    const want = require[field];
    if (want === undefined || want === null || want === '') continue;
    const found = light[field];
    const equal = field === 'serial' ? found?.toUpperCase() === String(want).replace(/\s+/g, '').toUpperCase() : found === String(want);
    if (!equal) {
      throw new AndurilLightError('mismatch', `Refused: the page requires ${FIELD_WORD[field]} ${want}, but the light has ${found ?? 'none'}.`,
        { field, expected: String(want), found: found ?? 'none' });
    }
  }
}

/** How the light was identified, for messages. */
function identifiedText(i: Identified): string {
  switch (i.kind) {
    case 'known':
    case 'no-layout': return `${i.model} ${i.name}${i.source ? `, ${i.source}` : ''}`;
    case 'version-only': return `version string ${i.versionString}`;
    case 'no-version': return 'no version string';
  }
}

/** `invalid-image` for an image the flasher cannot use (the problems in `detail.problems`). */
function imageError(problems: string[]): AndurilLightError {
  return new AndurilLightError('invalid-image', `Refused: the settings from this page cannot be written: ${problems.join('; ')}. Nothing was written.`, { problems });
}

/** `invalid-options`: the page called `writeEeprom()` in a way it does not support. */
function optionsError(what: string): AndurilLightError {
  return new AndurilLightError('invalid-options', `Refused: this page called the flasher with options it does not support (${what}). Nothing was written; tell the page's owner.`);
}

const MADE_FOR_MODEL = /^[0-9A-Za-z][0-9A-Za-z=._-]{0,15}$/;
/** A build date, or `0.<hash>` of a build from a checkout without release tags (add-commit-version-string D4). */
const MADE_FOR_BUILD = /^(\d{4}-\d{2}-\d{2}|0\.[0-9a-f]{7,40})$/;

interface EepromOptions {
  eeprom: string | Uint8Array;
  madeFor: { model: string; build: string };
  version: 'strict' | 'warn';
  layoutMode: LayoutMode;
  note: string | null;
  require?: Requirements;
  adapter?: AdapterHint;
}

/**
 * `writeEeprom()`'s options, read once and checked before connecting (add-host-layout-write
 * review): later steps use this copy only. `madeFor` is shown as the host's claim, so it must
 * look like a version string's parts, not prose.
 */
function eepromOptions(opts: WriteEepromOptions): EepromOptions {
  if (!opts || typeof opts !== 'object') throw optionsError('no options object');
  const o = opts as WriteEepromOptions & { layout?: unknown };
  if (o.layout !== undefined) throw optionsError('"layout" is not an option; the layout mode is "layoutMode"');
  const madeFor = o.madeFor;
  const model: unknown = madeFor?.model;
  const build: unknown = madeFor?.build;
  if (typeof model !== 'string' || typeof build !== 'string') throw optionsError('madeFor needs a model and a build');
  if (!MADE_FOR_MODEL.test(model.trim())) throw optionsError('madeFor.model must be a model number such as 0631');
  if (/^[0-9a-f]{7,40}$/.test(build.trim())) {
    // a bare commit: quoting it is safe, it is hex only
    throw optionsError(`madeFor.build "${build.trim()}" is a bare commit; a build without a date is written "0.${build.trim()}"`);
  }
  if (!MADE_FOR_BUILD.test(build.trim())) {
    throw optionsError('madeFor.build must be a build date YYYY-MM-DD or 0.<commit> for a build without release tags');
  }
  const eeprom: unknown = o.eeprom;
  if (!(typeof eeprom === 'string' || eeprom instanceof Uint8Array)) {
    throw new AndurilLightError('invalid-image', 'Refused: no EEPROM image was given (Intel HEX text or bytes). Nothing was written.');
  }
  const version: unknown = o.version ?? 'strict';
  if (version !== 'strict' && version !== 'warn') throw optionsError(`the version mode ${JSON.stringify(String(version))} is not strict or warn`);
  const layoutMode: unknown = o.layoutMode ?? 'advise';
  if (layoutMode !== 'enforce' && layoutMode !== 'advise' && layoutMode !== 'skip') {
    throw optionsError(`the layout mode ${JSON.stringify(String(layoutMode))} is not enforce, advise or skip`);
  }
  const note: unknown = o.note ?? null;
  if (note !== null && (typeof note !== 'string' || note.length > NOTE_MAX)) throw optionsError(`the note must be text of at most ${NOTE_MAX} characters`);
  const require = o.require ? { ...o.require } : undefined;
  return {
    eeprom: typeof eeprom === 'string' ? eeprom : eeprom.slice(),
    madeFor: { model: model.trim(), build: build.trim() },
    version, layoutMode,
    note: typeof note === 'string' && note.trim() ? note : null,
    require, adapter: o.adapter,
  };
}

/** `strict` mode: a missing version string or another model or build rejects (add-host-layout-write D2). */
function strictVersion(v: VersionCheck): void {
  const want = `${v.madeFor.model} ${v.madeFor.build}`;
  if (!v.light) {
    throw new AndurilLightError('mismatch', `Refused: these settings are for firmware ${want}, but the light does not report its firmware version, so the flasher cannot tell whether they fit. Nothing was written.`,
      { field: 'version', expected: `${v.madeFor.model}.${v.madeFor.build}`, found: 'none' });
  }
  const field = v.light.model !== v.madeFor.model ? 'model' : v.light.build !== v.madeFor.build ? 'build' : null;
  if (!field) return;
  throw new AndurilLightError('mismatch', `Refused: these settings are for firmware ${want}, but the light runs ${v.light.model} ${v.light.build} (the ${FIELD_WORD[field]} differs). Nothing was written. Settings made for ${v.light.model} ${v.light.build} are needed.`,
    { field, expected: v.madeFor[field], found: v.light[field] });
}

// ---------------------------------------------------------------- flash() helpers (add-widget-flash)

type ParsedSource =
  | { kind: 'latest' }
  | { kind: 'build'; build: string; model: string | null }
  | { kind: 'hex'; image: Uint8Array };

type Firmware =
  | { source: 'catalog'; image: Uint8Array; entry: ManifestEntry; manifest: ReleaseManifest }
  | { source: 'host'; image: Uint8Array };

interface FlashedBuild {
  model: string | null;
  build: string | null;
  name: string | null;
  layout: EepromLayout | null;
  /** The match the session takes for the light after the flash. */
  match: BuildMatch;
  /** The catalog build named in the settings section; null without one. */
  label: { model: string; name: string; source: string } | null;
  /** Why the catalog could not be read for the layout; null when it was read. */
  catalogError: string | null;
}

interface FlashSettings {
  image: Map<number, number>;
  /** The bytes that differ from an erased EEPROM. */
  bytes: number;
  layoutChecked: boolean;
  layoutMode: LayoutMode;
  warnings: string[];
}

/** A failed flash kept for the retry, in memory only (add-widget-flash D6). */
interface Dirty {
  mcu: Mcu;
  signature: string;
  serial: string | null;
  padded: Uint8Array;
  /** The flash of the backup taken before the flash. */
  backupFlash: Uint8Array;
  settings: FlashSettings | null;
  flashVerified: boolean;
  match: BuildMatch;
  result: Omit<FlashResult, 'settings'>;
}

/**
 * What a reconnected light's flash holds against a failed flash (D6): `new` when it is the new
 * firmware, `partial` when it is the backup's flash or only pages of the new firmware and erased
 * pages, `other` otherwise.
 */
/**
 * Pages of a failed flash that may hold neither the backup nor the new firmware nor 0xFF: the page
 * written when the connection was cut (torn), or one whose verify failed. More than these is
 * another firmware: someone flashed the light since (add-widget-flash D6).
 */
export const MAX_TORN_PAGES = 2;

/**
 * What the flash of a light holds when a failed flash is retried: exactly the new firmware
 * ('new'), the backup or the new firmware part-way with at most MAX_TORN_PAGES torn pages
 * ('partial'; the retry flashes it all again), or something else ('other').
 */
export function retryContent(flash: Uint8Array, d: Pick<Dirty, 'padded' | 'backupFlash'>, pageSize: number): 'new' | 'partial' | 'other' {
  const { padded, backupFlash } = d;
  let isNew = true;
  let torn = 0;
  let sameAsBackup = flash.length === backupFlash.length;
  for (let off = 0; off < flash.length; off += pageSize) {
    const page = flash.subarray(off, off + pageSize);
    const erased = page.every((b) => b === 0xff);
    const want = off < padded.length ? padded.subarray(off, off + pageSize) : null;
    const isWant = want ? page.every((b, i) => b === want[i]) : erased;
    const isOld = sameAsBackup && page.every((b, i) => b === backupFlash[off + i]);
    if (!isOld) sameAsBackup = false;
    if (!isWant) isNew = false;
    if (!isWant && !erased) torn++;
  }
  if (isNew) return 'new';
  if (sameAsBackup || torn <= MAX_TORN_PAGES) return 'partial';
  return 'other';
}

const HEX_MODES: readonly HexMode[] = ['enforce', 'advise', 'skip'];
const FLASH_KEYS = new Set(['source', 'hexMode', 'eeprom', 'require', 'adapter']);
/** The largest flash of any MCU the flasher knows: a page's hex beyond it is refused before connecting. */
const MAX_FLASH = Math.max(...Object.values(MEMORY_MAPS).map((m) => m.regions.flash.size));

interface ParsedFlashOptions {
  source: ParsedSource;
  hexMode: HexMode;
  eeprom: { bytes: string | Uint8Array; layoutMode: LayoutMode } | null;
  require?: Requirements;
  adapter?: AdapterHint;
}

/** `flash()`'s options, read once and checked before connecting (D1). */
function flashOptions(opts: FlashOptions): ParsedFlashOptions {
  const err = (what: string) => new AndurilLightError('invalid-options', `Refused: this page called the flasher with options it does not support (${what}). Nothing was written; tell the page's owner.`);
  if (!opts || typeof opts !== 'object') throw err('no options object');
  for (const k of Object.keys(opts)) if (!FLASH_KEYS.has(k)) throw err(`${JSON.stringify(k)} is not an option of flash()`);
  const o = opts as unknown as { [k: string]: unknown };
  const hexMode: unknown = o.hexMode ?? 'advise';
  if (!HEX_MODES.includes(hexMode as HexMode)) throw err(`the hex mode ${JSON.stringify(String(hexMode))} is not enforce, advise or skip`);
  const src: unknown = o.source;
  let source: ParsedSource;
  if (src === 'latest') {
    source = { kind: 'latest' };
  } else if (src && typeof src === 'object' && 'hex' in src) {
    if (Object.keys(src).length !== 1) throw err('a hex source takes only "hex"');
    const hex: unknown = (src as { hex: unknown }).hex;
    if (!(typeof hex === 'string' || hex instanceof Uint8Array)) {
      throw new AndurilLightError('invalid-image', 'Refused: the firmware from this page is neither Intel HEX text nor the bytes of a file. Nothing was written.');
    }
    const parsed = parseFirmwareHex(typeof hex === 'string' ? hex : hex.slice(), MAX_FLASH);
    if (!parsed.ok) throw new AndurilLightError('invalid-image', `Refused: ${parsed.problem}. Nothing was written.`, { problems: [parsed.problem] });
    source = { kind: 'hex', image: parsed.image };
  } else if (src && typeof src === 'object' && 'build' in src) {
    const { build, model, ...rest } = src as { build: unknown; model?: unknown };
    if (Object.keys(rest).length) throw err('a catalog source takes only "build" and "model"');
    if (typeof build !== 'string' || !MADE_FOR_BUILD.test(build.trim())) throw err('source.build must be a build date YYYY-MM-DD or 0.<commit>');
    if (model !== undefined && (typeof model !== 'string' || !MADE_FOR_MODEL.test(model.trim()))) throw err('source.model must be a model number such as 0631');
    source = { kind: 'build', build: build.trim(), model: typeof model === 'string' ? model.trim() : null };
  } else {
    throw err('source must be "latest", { build, model? } or { hex }');
  }
  let eeprom: ParsedFlashOptions['eeprom'] = null;
  if (o.eeprom !== undefined) {
    const e = o.eeprom as { [k: string]: unknown } | null;
    if (!e || typeof e !== 'object') throw err('eeprom must be { bytes, layoutMode? }');
    for (const k of Object.keys(e)) if (k !== 'bytes' && k !== 'layoutMode') throw err(`${JSON.stringify(k)} is not an option of eeprom`);
    const bytes = e.bytes;
    if (!(typeof bytes === 'string' || bytes instanceof Uint8Array)) {
      throw new AndurilLightError('invalid-image', 'Refused: no settings image was given (Intel HEX text or bytes). Nothing was written.');
    }
    const layoutMode: unknown = e.layoutMode ?? 'advise';
    if (layoutMode !== 'enforce' && layoutMode !== 'advise' && layoutMode !== 'skip') {
      throw err(`the layout mode ${JSON.stringify(String(layoutMode))} is not enforce, advise or skip`);
    }
    eeprom = { bytes: typeof bytes === 'string' ? bytes : bytes.slice(), layoutMode };
  }
  const require = o.require ? { ...(o.require as Requirements) } : undefined;
  return { source, hexMode: hexMode as HexMode, eeprom, require, adapter: o.adapter as AdapterHint | undefined };
}
