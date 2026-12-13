/** Catalog from `public/` and fake lights running catalog builds, for the core session and widget tests. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CatalogSource } from '../src/lib/build-match';
import type { EepromLayout, ManifestEntry, ReleaseIndex, ReleaseManifest } from '../src/lib/manifest';
import { parseIntelHex } from '../src/lib/ihex';
import { defaultsOf } from '../src/lib/settings';
import { MEMORY_MAPS } from '../src/workflow/memory-map';
import { FakeProgrammer, type FakeOptions } from '../src/workflow/fake-programmer';
import type { Mcu } from '../src/lib/mcu';
import { vi } from 'vitest';
import { Session, type AndurilLightError, type BackupHandover, type SessionDeps, type SessionState } from '../src/core/session';
import type { Programmer } from '../src/workflow/programmer';

const ROOT = join(__dirname, '..', 'public');
const json = <T>(p: string) => JSON.parse(readFileSync(join(ROOT, p), 'utf8')) as T;

export const catalog: CatalogSource = {
  index: async () => json<ReleaseIndex>('releases.json'),
  layoutIndex: async () => (existsSync(join(ROOT, 'layout-releases.json')) ? json<ReleaseIndex>('layout-releases.json') : { schema: 1, releases: [] }),
  manifest: async (p) => json<ReleaseManifest>(p),
  hexImage: async (e, m) => parseIntelHex(readFileSync(join(ROOT, 'releases', m.tag, 'hex', e.file), 'utf8')).data,
  layout: async (m, p) => json<EepromLayout>(`releases/${m.tag}/${p}`),
};

export const manifestOf = (tag: string) => json<ReleaseManifest>(`releases/${tag}/manifest.json`);
export const entryOf = (tag: string, name: string): ManifestEntry => manifestOf(tag).entries.find((e) => e.name === name)!;
export const layoutOf = (tag: string, name: string) => json<EepromLayout>(`releases/${tag}/layouts/${name}.json`);
export const hexOf = (tag: string, name: string) =>
  parseIntelHex(readFileSync(join(ROOT, 'releases', tag, 'hex', entryOf(tag, name).file), 'utf8')).data;

/** EEPROM of `mcu` with the build's defaults saved (marker present), or blank (never saved). */
export function eepromOf(mcu: Mcu, layout: EepromLayout | null, tweak?: (struct: Uint8Array) => void): Uint8Array {
  const e = new Uint8Array(MEMORY_MAPS[mcu].regions.eeprom.size).fill(0xff);
  if (!layout) return e;
  const s = defaultsOf(layout);
  tweak?.(s);
  e[layout.eepStart] = layout.marker;
  e.set(s, layout.eepStart + 1);
  return e;
}

/** A light running a catalog build of `tag`, with saved default settings unless `saved: false`. */
export function lightOf(tag: string, name: string, opts: FakeOptions & { saved?: boolean; tweak?: (s: Uint8Array) => void } = {}): FakeProgrammer {
  const e = entryOf(tag, name);
  const mcu = e.mcu as Mcu;
  const layout = e.layout ? layoutOf(tag, name) : null;
  return new FakeProgrammer({
    mcu, flash: hexOf(tag, name), eeprom: eepromOf(mcu, opts.saved === false ? null : layout, opts.tweak), ...opts,
  });
}

/** Number of flash backup reads (first flash chunk) in a fake's log. */
export function backupReads(fake: FakeProgrammer): number {
  const first = fake.protocol === 'isp' ? 'read 0 256' : `read ${MEMORY_MAPS[fake.mcu].regions.flash.address.toString(16)} 256`;
  return fake.log.filter((l) => l === first).length;
}

/** A session over fakes handed out in order, with the backups it handed over. */
export function session(lights: Programmer[], deps: Partial<SessionDeps> = {}) {
  const open = vi.fn(async () => {
    const p = lights.shift();
    if (!p) throw Object.assign(new Error('no port'), { name: 'NotFoundError' });
    return p;
  });
  const s = new Session({ open, catalog, now: () => new Date(2026, 11, 11, 12, 0, 0), ...deps });
  const handed: BackupHandover[] = [];
  s.onBackup((h) => handed.push(h));
  const phases: string[] = [];
  s.subscribe((st) => { if (phases.at(-1) !== st.phase.name) phases.push(st.phase.name); });
  return { s, open, handed, phases };
}

/** Resolves once the session waits for the user's confirmation. */
export const confirming = (s: Session) => new Promise<Extract<SessionState['phase'], { name: 'confirming' }>>((resolve) => {
  const stop = s.subscribe((st) => { if (st.phase.name === 'confirming') { queueMicrotask(() => stop()); resolve(st.phase); } });
});

export const rejection = async (p: Promise<unknown>) => {
  try { await p; } catch (e) { return e as AndurilLightError; }
  throw new Error('expected a rejection');
};

/** The catalog with `fail` reachable parts broken. */
export function brokenCatalog(fail: (what: 'index' | 'manifest' | 'hex' | 'layout') => boolean): CatalogSource {
  const down = () => Promise.reject(new Error('HTTP 503'));
  return {
    index: () => (fail('index') ? down() : catalog.index()),
    layoutIndex: () => (fail('index') ? down() : catalog.layoutIndex()),
    manifest: (p) => (fail('manifest') ? down() : catalog.manifest(p)),
    hexImage: (e, m) => (fail('hex') ? down() : catalog.hexImage(e, m)),
    layout: (m, p) => (fail('layout') ? down() : catalog.layout(m, p)),
  };
}

