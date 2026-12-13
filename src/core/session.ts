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
    /** `mismatch`: the field, expected and found value; `invalid-image`: the problems. */
    readonly detail?: { field?: string; expected?: string; found?: string; problems?: string[] },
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
  }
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
      const v = versionFacts(extractVersion(s.backup!.sections.flash.data));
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
      this.set({ ...initial() });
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
    if (this.prog && this.s.device && (await this.sameLight())) {
      if (!this.s.backup) return this.readBackup(require);
      const v = versionFacts(extractVersion(this.s.backup.sections.flash.data));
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
          version = extractVersion(data);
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
    this.set({ backup, match, eeprom: sections.eeprom.data.slice(), zipSaved: false, keep: null, catalogError: catalogFault });
    await this.handOver();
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
