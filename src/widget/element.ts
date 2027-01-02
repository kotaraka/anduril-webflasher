/**
 * `<anduril-light>` (add-embeddable-widget D2, D4, D9, D10, D11): the custom element a host page
 * uses to read a light and write its settings. A thin shell over the headless `Session`: it owns
 * the shadow root, the adapter choice and the user gesture, the trusted "write" key, and turns
 * session changes into `state` and `backup` events.
 */
import {
  AndurilLightError, Session, type AdapterHint, type BackupHandover, type FlashOptions, type FlashResult, type ReadOptions, type ReadResult, type SessionState,
  type WriteEepromOptions, type WriteEepromResult, type WriteOptions, type WriteResult,
} from '../core/session';
import { catalogSource } from '../lib/catalog-source';
import { devCatalog } from '../dev-catalog';
import type { CatalogSource } from '../lib/build-match';
import { grantedAdapters, openAdapter, singleGranted, type AdapterEnv } from '../workflow/adapter';
import { USBASP_FILTER } from '../workflow/usbasp-programmer';
import { adapterRows, type AdapterRow } from '../workflow/adapter-box';
import type { Programmer } from '../workflow/programmer';
import type { UsbDeviceLike, UsbLike } from '../workflow/usbasp-programmer';
import { download } from '../ui/dom';
import { ANDROID_UNSUPPORTED_TEXT, UNSUPPORTED_TEXT, view } from './view';
import { isAndroid, updiSerial } from '../workflow/updi-serial';
import css from './widget.css?inline';

/**
 * Test hooks (unit tests only; null in every build): programmers for granted or chosen devices,
 * and a stand-in for `event.isTrusted`.
 */
export const testHooks: {
  makeUpdi?: (port: SerialPort) => Programmer;
  makeUsbasp?: (device: UsbDeviceLike) => Programmer;
  trusted?: (e: Event) => boolean;
  hostname?: () => string;
  /** Overrides CONFIRM_ARM_MS. */
  armMs?: number;
} | null = import.meta.env.MODE === 'test' ? {} : null;

/** The catalog base: the site the module was loaded from (`widget/v1/anduril-light.js` -> site root). */
export function defaultCatalogBase(moduleUrl: string): string {
  return new URL('../../', moduleUrl).href;
}

type Choice = 'updi' | 'usbasp';

/**
 * A confirmation's write key is pressable this long after it appears (add-host-layout-write
 * review): a double click on a host button where the key will appear must not confirm.
 */
const CONFIRM_ARM_MS = 700;

interface NavigatorLike {
  serial?: AdapterEnv['serial'];
  usb?: UsbLike;
  userActivation?: { isActive: boolean };
  platform?: string;
  userAgent?: string;
  userAgentData?: { platform?: string };
}

export class AndurilLightElement extends HTMLElement {
  static observedAttributes = ['catalog', 'flasher', 'host-retry'];

  private readonly shadow: ShadowRoot;
  private readonly session: Session;
  private catalogSrc: CatalogSource | null = null;
  private catalogBase: string | null = null;
  /** The pending connect-key choice of a call made without a user gesture. */
  private waiting: { resolve: (c: Choice) => void; reject: (e: AndurilLightError) => void } | null = null;
  /** The call that started the current operation had user activation (D4). */
  private activated = false;
  /** The adapter the widget's own connect key asked for. */
  private preferred: Choice | null = null;
  /** The adapter the host's call named (D4). */
  private hint: Choice | null = null;
  private styleEl: HTMLStyleElement | null = null;
  /** Development only: the fake light of `?fake=...`, or false without one. */
  private devFake: (() => Promise<Programmer>) | false | undefined;
  private lastPhase: string | null = null;
  private lastProgress = '';
  /** The adapter box: the granted, plugged-in adapters, and the one opened last. */
  private adapters: AdapterRow[] | undefined;
  private opened: SerialPort | UsbDeviceLike | null = null;
  /** Plugged in or out: a newly plugged-in adapter this site may use replaces the others (one adapter at a time). */
  private readonly onPlug = (e: Event) => {
    const n = this.nav() as unknown as { serial?: EventTarget };
    const added = e.type !== 'connect' ? null
      : (e as unknown as { device?: UsbDeviceLike }).device ?? (e.target && e.target !== n.serial ? e.target as unknown as SerialPort : null);
    if (added) { void this.keepOnly(added); return; }
    if (e.type !== 'connect') { void this.refreshAdapters(); return; }
    // the event didn't say which adapter: the one new in the list is the one plugged in
    void (async () => {
      const before = new Set((this.adapters ?? []).map((r) => r.handle));
      const g = await grantedAdapters(this.env());
      const fresh = ([...g.ports, ...g.usbasps] as (SerialPort | UsbDeviceLike)[]).filter((h) => !before.has(h));
      await (fresh.length === 1 ? this.keepOnly(fresh[0]) : this.refreshAdapters());
    })();
  };
  private shownDevice = false;
  private adapterSig = '';

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: 'open' });
    const delegating: CatalogSource = {
      index: () => this.catalog().index(),
      layoutIndex: () => this.catalog().layoutIndex(),
      manifest: (p) => this.catalog().manifest(p),
      hexImage: (e, m) => this.catalog().hexImage(e, m),
      layout: (m, p) => this.catalog().layout(m, p),
    };
    const el = this;
    this.session = new Session({
      open: () => this.open(),
      catalog: delegating,
      // The flasher page is the site the catalog comes from (add-widget-flash D6).
      get flasherUrl() { return el.flasherUrl(); },
    });
    this.adoptStyles();
    this.shadow.addEventListener('click', (e) => this.onClick(e));
    this.session.onBackup((h) => this.dispatchEvent(new CustomEvent<BackupHandover>('backup', { detail: h })));
    this.session.subscribe((s) => this.onState(s));
  }

  attributeChangedCallback(name: string): void {
    if (name === 'catalog') this.catalogSrc = null;
    else if (this.isConnected) this.render();
  }

  // ---------------------------------------------------------------- host API

  /** Connect if needed and read the light (D11). */
  read(opts?: ReadOptions): Promise<ReadResult> {
    return this.start(opts?.adapter, () => this.session.read(opts));
  }

  /** Write the settings of an EEPROM image after the user confirms them here (D6–D9). */
  write(opts: WriteOptions): Promise<WriteResult> {
    return this.start(opts?.adapter, () => this.session.write(opts));
  }

  /**
   * Write an EEPROM image whose layout the page answers for (add-host-layout-write): checked by the
   * flasher where it knows the light's layout, written as changed bytes otherwise, after the user
   * confirms here.
   */
  writeEeprom(opts: WriteEepromOptions): Promise<WriteEepromResult> {
    return this.start(opts?.adapter, () => this.session.writeEeprom(opts));
  }

  /**
   * Flash firmware (add-widget-flash): the latest catalog release, a named catalog build or the
   * page's own hex, after a backup and the user's confirmation here; optionally the settings in
   * the same call.
   */
  flash(opts: FlashOptions): Promise<FlashResult> {
    return this.start(opts?.adapter, () => this.session.flash(opts));
  }

  /**
   * Retry a failed flash on the same light (add-widget-flash D6): resolves like `flash()`, rejects
   * with `invalid-options` when nothing is pending.
   */
  retry(): Promise<FlashResult> {
    return this.start(undefined, () => this.session.retry());
  }

  /**
   * Load the catalog's lists in the background (Reforge, 2.15): for a host to call when it shows the widget, so that the
   * result of a read doesn't wait for them. Returns at once, changes nothing on the display and never fails.
   */
  preload(): void {
    void this.catalog().preload?.().catch(() => undefined);
  }

  /** Called with each new backup and awaited before the confirmation; its result is the keep lamp's word (D10). */
  get keepBackup(): Session['keepBackup'] {
    return this.session.keepBackup;
  }

  set keepBackup(fn: Session['keepBackup']) {
    this.session.keepBackup = typeof fn === 'function' ? fn : null;
  }

  /** The session state, read-only (for hosts that render their own progress). */
  get state(): SessionState {
    return this.session.state;
  }

  /**
   * An adapter is listed in the adapter box (false: "Not selected"), for hosts that keep their own keys off without one.
   * An `adapter` event with `{ selected }` tells when it changes.
   */
  get adapterSelected(): boolean {
    return !!this.adapters?.length;
  }

  // ---------------------------------------------------------------- internals

  private base(): string {
    return this.getAttribute('catalog')?.trim() || defaultCatalogBase(import.meta.url);
  }

  /** The flasher page: the `flasher` attribute, or the catalog's site root. */
  private flasherUrl(): string {
    const own = this.getAttribute('flasher')?.trim();
    if (own) return own;
    try {
      return new URL(this.base(), globalThis.location?.href).href;
    } catch {
      return this.base();
    }
  }

  private catalog(): CatalogSource {
    const base = this.base();
    if (!this.catalogSrc || this.catalogBase !== base) {
      // Development only: `?catalog=nolayout|nomatch|offline` (src/dev-catalog.ts); removed from every build.
      this.catalogSrc = import.meta.env.DEV && import.meta.env.MODE !== 'test'
        ? devCatalog(catalogSource(base), location.search)
        : catalogSource(base);
      this.catalogBase = base;
    }
    return this.catalogSrc;
  }

  private nav(): NavigatorLike {
    return (globalThis.navigator ?? {}) as NavigatorLike;
  }

  private apis(): { serial: boolean; usb: boolean; android: boolean } {
    const n = this.nav();
    return { serial: !!updiSerial(n), usb: !!n.usb, android: isAndroid(n) };
  }

  /** Note the host call's gesture and adapter, unless another operation runs (that call is `busy`). */
  private start<T>(adapter: AdapterHint | undefined, op: () => Promise<T>): Promise<T> {
    if (!this.session.busy) {
      this.activated = !!this.nav().userActivation?.isActive;
      this.hint = adapter === 'updi' || adapter === 'usbasp' ? adapter : null;
    }
    return op();
  }

  private env(): AdapterEnv {
    const n = this.nav();
    return {
      // On Android the UPDI adapter is a CH340 over WebUSB (add-android-updi-webusb D1).
      serial: updiSerial(n), usb: n.usb ?? null, platform: n.platform,
      ...(testHooks?.makeUpdi ? { makeUpdi: testHooks.makeUpdi } : {}),
      ...(testHooks?.makeUsbasp ? { makeUsbasp: testHooks.makeUsbasp } : {}),
    };
  }

  /**
   * The session's adapter (D4): the one adapter already granted to this origin, else the
   * browser's chooser, opened directly inside the host's gesture for the adapter the call named
   * or the only one the browser has, else after a connect key.
   */
  private async open(): Promise<Programmer> {
    // Development only (removed from every build): `?fake=...` on the page is a fake light (src/dev-fake.ts).
    if (import.meta.env.DEV && import.meta.env.MODE !== 'test') {
      const { fakeProgrammerFromUrl } = await import('../dev-fake');
      this.devFake ??= fakeProgrammerFromUrl(location.search, this.base()) ?? false;
      if (this.devFake) return this.devFake();
    }
    const env = this.env();
    const android = isAndroid(this.nav());
    if (!env.serial && !env.usb) throw new AndurilLightError('unsupported-browser', android ? ANDROID_UNSUPPORTED_TEXT : UNSUPPORTED_TEXT);
    const activated = this.activated;
    const preferred = this.preferred;
    const hint = this.hint;
    this.activated = false;
    this.preferred = null;
    this.hint = null;
    if (preferred) return this.track(openAdapter(preferred, env), env);
    if (hint && !(hint === 'updi' ? env.serial : env.usb)) {
      throw new AndurilLightError('unsupported-browser', hint === 'usbasp'
        ? 'This browser has no WebUSB, which a USBasp (ISP lights) needs. Use Chrome or Edge.'
        : android
          ? 'This browser has no WebUSB, which a UPDI adapter needs on Android. Use Chrome.'
          : 'This browser has no Web Serial, which a UPDI adapter needs. Use Chrome, Edge or a recent Firefox.');
    }
    if (singleGranted(await grantedAdapters(env))) return this.track(openAdapter('auto', env), env);
    // With both APIs and no adapter named, guessing UPDI would leave a USBasp user no way in: ask.
    const direct: Choice | null = hint ?? (env.serial && env.usb ? null : env.serial ? 'updi' : 'usbasp');
    if (activated && direct) {
      try {
        return await this.track(openAdapter(direct, env), env);
      } catch (e) {
        // The gesture expired before the chooser could open: ask with the connect key instead.
        if ((e as Error).name !== 'SecurityError') throw e;
      }
    }
    return this.track(openAdapter(await this.connectKey(), env), env);
  }

  /** The adapter box: remember which adapter was opened, and list them again. */
  private async track(p: Promise<Programmer>, env: AdapterEnv): Promise<Programmer> {
    const prog = await p;
    this.opened = env.last?.port ?? env.last?.device ?? null;
    void (this.opened ? this.keepOnly(this.opened) : this.refreshAdapters());
    return prog;
  }

  /**
   * `select-only`: the connect keys open the browser's chooser and keep the adapter picked, nothing more; the host's
   * own keys read or write later, with it. A closed chooser changes nothing.
   */
  private async selectAdapter(choice: Choice): Promise<void> {
    const env = this.env();
    const none = !this.adapterSelected;
    let picked: SerialPort | UsbDeviceLike;
    try {
      if (choice === 'updi') {
        if (!env.serial) return;
        picked = await env.serial.requestPort();
      } else {
        if (!env.usb) return;
        picked = await env.usb.requestDevice({ filters: [USBASP_FILTER] });
      }
    } catch { return; }
    // another adapter than the one a light is connected through: let that connection go, so the next read uses this one
    // (when it was unplugged there is nothing to let go: what was read stays, and the next read connects anew)
    if (this.session.state.device && picked !== this.opened && !this.session.busy) {
      if (!none) { try { await this.session.startOver(); } catch { /* reads anyway */ } }
      this.opened = null;
    }
    await this.keepOnly(picked);
  }

  /**
   * One adapter at a time: the one just chosen or plugged in stays, the others this site may use are forgotten (the
   * next connect of one of them asks again). Never the adapter the session has open, nor while it's busy.
   */
  private async keepOnly(keep: SerialPort | UsbDeviceLike): Promise<void> {
    const env = this.env();
    if ((env.serial || env.usb) && !this.session.busy) {
      const g = await grantedAdapters(env);
      const open = this.session.state.device ? this.opened : null;
      for (const h of [...g.ports, ...g.usbasps] as unknown[]) {
        if (h === keep || h === open) continue;
        try { await (h as { forget?: () => Promise<void> }).forget?.(); } catch { /* the browser keeps it */ }
      }
      if (this.opened !== keep && this.opened !== open) this.opened = null;
    }
    await this.refreshAdapters();
  }

  private async refreshAdapters(): Promise<void> {
    const env = this.env();
    if (!env.serial && !env.usb) return;
    const g = await grantedAdapters(env);
    const st = this.session.state;
    const rows = adapterRows(g, st.device ? this.opened : null);
    // connected, but the open port isn't the object listed: the only adapter of that kind is the one in use
    if (st.device && !rows.some((r) => r.status === 'connected')) {
      const kind = st.adapter === 'isp' ? 'usbasp' : 'updi';
      const same = rows.filter((r) => r.kind === kind);
      if (same.length === 1) same[0].status = 'connected';
    }
    const sig = rows.map((r) => `${r.kind}:${r.chip}:${r.status}`).join('|');
    const changed = sig !== this.adapterSig || this.adapters === undefined;
    const had = this.adapters === undefined ? null : this.adapterSelected;
    this.adapters = rows;
    this.adapterSig = sig;
    if (changed) this.render();
    if (had !== this.adapterSelected) this.dispatchEvent(new CustomEvent('adapter', { detail: { selected: this.adapterSelected } }));
  }

  private async forgetAdapter(i: number): Promise<void> {
    const r = this.adapters?.[i];
    if (!r || r.status === 'connected' || this.session.busy) return;
    try { await (r.handle as unknown as { forget?: () => Promise<void> }).forget?.(); } catch { /* the browser keeps it */ }
    if (this.opened === r.handle) this.opened = null;
    await this.refreshAdapters();
  }

  /** Show the connect keys and wait for the user's choice. */
  private connectKey(): Promise<Choice> {
    return new Promise<Choice>((resolve, reject) => {
      this.waiting = { resolve, reject };
      this.render();
    });
  }

  private settleWaiting(c: Choice | null): void {
    const w = this.waiting;
    this.waiting = null;
    if (!w) return;
    if (c) w.resolve(c);
    else w.reject(new AndurilLightError('no-adapter', 'No adapter was chosen.'));
    this.render();
  }

  private isTrusted(e: Event): boolean {
    return testHooks?.trusted ? testHooks.trusted(e) : e.isTrusted;
  }

  private onClick(e: Event): void {
    const btn = (e.target as Element | null)?.closest?.('button[data-action]') as HTMLButtonElement | null;
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    if (action?.startsWith('forget-adapter-')) { void this.forgetAdapter(Number(action.slice('forget-adapter-'.length))); return; }
    switch (action) {
      case 'connect-updi':
      case 'connect-usbasp': {
        const choice: Choice = action === 'connect-updi' ? 'updi' : 'usbasp';
        if (this.waiting) this.settleWaiting(choice);
        else if (this.hasAttribute('select-only')) {
          // the host reads and writes with its own keys: these only choose the adapter
          if (!this.session.busy) void this.selectAdapter(choice);
        } else if (!this.session.busy) {
          // A connect from the widget's own key: read the light; the outcome shows here.
          this.activated = true;
          this.preferred = choice;
          this.session.read().catch(() => undefined);
        }
        return;
      }
      case 'connect-cancel':
        this.settleWaiting(null);
        return;
      case 'confirm-write':
        // D9: only the user's own press writes; a click dispatched by a script does nothing.
        if (this.isTrusted(e) && this.armed) this.session.confirm();
        return;
      case 'retry-flash':
        // Reconnect and check the light; the retry itself needs the trusted press on the armed key (D6).
        if (!this.session.busy) {
          this.activated = true;
          this.session.retry().catch(() => undefined);
        }
        return;
      case 'confirm-cancel':
        this.session.cancel();
        return;
      case 'download-backup': {
        const h = this.session.handover();
        if (!h) return;
        download(h.zipName, h.zip(), 'application/zip');
        this.session.markZipSaved();
        return;
      }
      case 'start-over':
        this.settleWaiting(null);
        void this.session.startOver();
        return;
    }
  }

  private adoptStyles(): void {
    const Sheet = (globalThis as { CSSStyleSheet?: typeof CSSStyleSheet }).CSSStyleSheet;
    try {
      // Constructed sheets are not subject to the host's style-src CSP.
      const sheet = new Sheet!();
      sheet.replaceSync(css);
      this.shadow.adoptedStyleSheets = [sheet];
      return;
    } catch {
      // older browsers (and jsdom): a <style> element
    }
    this.styleEl = document.createElement('style');
    this.styleEl.textContent = css;
  }

  /** The confirmation on screen can be confirmed (CONFIRM_ARM_MS after it appeared). */
  private armed = true;
  private armTimer: ReturnType<typeof setTimeout> | null = null;

  private onState(s: SessionState): void {
    // connected or disconnected: the adapter box's status changes
    if (!!s.device !== this.shownDevice) { this.shownDevice = !!s.device; void this.refreshAdapters(); }
    if (s.phase.name === 'confirming' && this.lastPhase !== 'confirming') this.arm();
    else if (s.phase.name !== 'confirming' && this.armTimer) {
      clearTimeout(this.armTimer);
      this.armTimer = null;
    }
    this.render();
    const p = s.phase;
    const progress = 'progress' in p ? p.progress : null;
    const key = `${p.name}:${'section' in p ? p.section : ''}:${'stage' in p ? p.stage : ''}:${progress ? `${progress.done}/${progress.total}` : ''}`;
    if (p.name === this.lastPhase && key === this.lastProgress) return;
    this.lastPhase = p.name;
    this.lastProgress = key;
    this.dispatchEvent(new CustomEvent('state', {
      detail: {
        phase: p.name,
        ...('section' in p ? { section: p.section } : {}),
        ...('stage' in p ? { stage: p.stage } : {}),
        ...(progress ? { done: progress.done, total: progress.total } : {}),
        ...(p.name === 'failed' ? { code: p.code, message: p.message } : {}),
      },
    }));
  }

  private arm(): void {
    const ms = testHooks?.armMs ?? CONFIRM_ARM_MS;
    if (this.armTimer) clearTimeout(this.armTimer);
    this.armed = ms <= 0;
    this.armTimer = ms <= 0 ? null : setTimeout(() => {
      this.armTimer = null;
      this.armed = true;
      this.render();
    }, ms);
  }

  private render(): void {
    const html = view({
      state: this.session.state, apis: this.apis(), waitingForConnect: !!this.waiting, busy: this.session.busy, armed: this.armed,
      adapters: this.adapters, selectOnly: this.hasAttribute('select-only'), hostRetry: this.hasAttribute('host-retry'),
      // The page is named by the host name the browser supplies, which the host cannot choose (add-host-layout-write D4).
      host: testHooks?.hostname ? testHooks.hostname() : location.hostname,
      flasherUrl: this.flasherUrl(),
    }).html;
    this.shadow.innerHTML = html;
    if (this.styleEl) this.shadow.prepend(this.styleEl);
    for (const el of this.shadow.querySelectorAll<HTMLElement>('.progress-fill[data-width]')) el.style.width = `${el.dataset.width}%`;
  }

  connectedCallback(): void {
    this.render();
    // the adapter box follows plugging and unplugging
    const n = this.nav() as unknown as { serial?: EventTarget; usb?: EventTarget };
    for (const t of [n.serial, n.usb]) for (const ev of ['connect', 'disconnect']) t?.addEventListener?.(ev, this.onPlug);
    void this.refreshAdapters();
  }

  /**
   * Removed from the page: close the connection and drop the backup, settling a waiting call.
   * Moved within the page (removed and inserted in the same task): keep the session.
   */
  disconnectedCallback(): void {
    queueMicrotask(() => {
      if (this.isConnected) return;
      const n = this.nav() as unknown as { serial?: EventTarget; usb?: EventTarget };
      for (const t of [n.serial, n.usb]) for (const ev of ['connect', 'disconnect']) t?.removeEventListener?.(ev, this.onPlug);
      this.settleWaiting(null);
      void this.session.startOver();
    });
  }
}
