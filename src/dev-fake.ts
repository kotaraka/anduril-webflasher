/**
 * Development only (never in the production build): `?fake=attiny1616&model=0631&date=2025-01-01`
 * replaces the serial port with an in-memory light. Extra flags: `locked`, `absent`,
 * `slow` (delays every read and write, to see progress), `failwrite` (write fails part-way),
 * `empty` (erased flash, all 0xFF), `serial=<hex>` (chip serial number; an empty value
 * gives an unreadable all-0xFF serial), `serial2=<hex>` (alternate between the two serials
 * on every connect: a "different light" on reconnect), `eeprom=<hex>` (EEPROM content).
 *
 * ISP lights behind a USBasp: `?fake=attiny85` or `?fake=attiny1634` (no serial number;
 * `locked` sets a read-protecting lock byte, `absent` a target that does not answer).
 * A version string may also be given whole: `version=202112130113` (legacy form).
 *
 * Settings editor (add-eeprom-editor 5.4): `hex=<entry name>` loads that catalog hex as the
 * flash (`release=<tag>`, default the newest release), so the light matches a release build:
 * `?fake=avr32dd20&hex=hank-lume-x1`. `unknown` flips one flash byte after the hex (same
 * version string, other build: read-only). `settings=saved` puts the marker and the build's
 * defaults into the EEPROM; without it the light runs on its defaults (first write).
 * `settings=unnamed` (add-settings-semantics 5.4) is `saved` with an aux colour the build does not
 * name: aux off with colour 15 in `auxrgb_off_mode`, or 15 as the off pattern of `aux1_mode`.
 * Lights for the editor by meaning:
 *   two channels, RGB aux, ISP: `?fake=attiny1634&hex=hank-emisar-2ch-fet&settings=unnamed`
 *   ISP, Emisar D4v2:           `?fake=attiny1634&hex=hank-emisar-d4v2&settings=unnamed`
 *   UPDI, channel modes + aux:  `?fake=avr32dd20&hex=hank-lume-x1&settings=unnamed`
 *
 * Match by default values (add-defaults-match 7.1): `vendor=<entry name>` gives firmware that is
 * no catalog hex but holds the defaults of that entry's layout in a layout-only release
 * (`release=<tag>`, default the newest layout-only release), with the version string
 * `<model>.<date>` (`date=`, default 2025-11-02) as vendor firmware has it. `settings=` as above:
 *   `?fake=attiny1634&vendor=hank-emisar-d4v2&settings=saved`
 *
 * A build from a checkout without release tags (add-commit-version-string 5.2): `loneoceans`
 * loads loneoceans' hex for the MCU from `tests/fixtures/loneoceans/` as the flash, with the
 * version string in commit form (attiny1616: `0461.0.7b19a51`, avr32dd20: `0462.0.7b19a51`,
 * attiny85: `0445.0.fb58c40`). The EEPROM is erased. Each is matched by default values with the
 * loneoceans fork layout of its commit (add-fork-layouts 4.4), e.g. attiny1616 as
 * `fireflies-lume-x1-40w` from "loneoceans/anduril, commit 7b19a51":
 *   `?fake=attiny1616&loneoceans`
 */
import { isIspMcu, type Mcu } from './lib/mcu';
import { MEMORY_MAPS } from './workflow/memory-map';
import { FakeProgrammer, serialBytes } from './workflow/fake-programmer';
import type { Programmer } from './workflow/programmer';
import { PAGE_BASE, loadHexImage, loadIndex, loadLayout, loadLayoutIndex, loadManifest } from './lib/catalog-source';
import { defaultsOf } from './lib/settings';
import { hexBytes } from './lib/defaults-match';
import { parseIntelHex } from './lib/ihex';
import type { EepromLayout, LayoutOnlyManifest } from './lib/manifest';

/** Flash and EEPROM of a light that runs a catalog hex (`hex=`, `release=`, `unknown`, `settings=saved`). */
async function catalogLight(q: URLSearchParams, mcu: Mcu, base: string): Promise<{ flash: Uint8Array; eeprom: Uint8Array }> {
  const index = await loadIndex(base);
  const rel = index.releases.find((r) => r.tag === q.get('release')) ?? index.releases[0]; // newest first
  const m = await loadManifest(rel.manifest, base);
  const entry = m.entries.find((e) => e.name === q.get('hex') && e.mcu === mcu);
  if (!entry) throw new Error(`fake: no ${mcu} entry "${q.get('hex')}" in ${m.tag}`);
  const flash = (await loadHexImage(entry, m, base)).slice();
  if (q.has('unknown')) flash[flash.length - 1] ^= 0x01;
  return { flash, eeprom: eepromFor(q, mcu, entry.layout ? await loadLayout(m, entry.layout, base) : null) };
}

/** EEPROM for `settings=saved|unnamed` (marker and the build's defaults), else erased. */
function eepromFor(q: URLSearchParams, mcu: Mcu, layout: EepromLayout | null): Uint8Array {
  const eeprom = new Uint8Array(MEMORY_MAPS[mcu].regions.eeprom.size).fill(0xff);
  const settings = q.get('settings');
  if ((settings === 'saved' || settings === 'unnamed') && layout) {
    const struct = defaultsOf(layout);
    if (settings === 'unnamed') {
      const rgb = layout.fields.find((f) => f.name === 'auxrgb_off_mode');
      const aux1 = layout.fields.find((f) => f.name === 'aux1_mode');
      if (rgb) struct[rgb.offset] = 0x0f;
      else if (aux1) struct[aux1.offset] = (struct[aux1.offset] & 0xf0) | 0x0f;
    }
    eeprom[layout.eepStart] = layout.marker;
    eeprom.set(struct, layout.eepStart + 1);
  }
  return eeprom;
}

/** Vendor-like firmware holding a layout-only release's defaults once (`vendor=`, `release=`, `date=`). */
async function vendorLight(q: URLSearchParams, mcu: Mcu, base: string): Promise<{ flash: Uint8Array; eeprom: Uint8Array }> {
  const index = await loadLayoutIndex(base);
  const rel = index.releases.find((r) => r.tag === q.get('release')) ?? index.releases[0]; // newest first
  if (!rel) throw new Error('fake: the catalog has no layout-only release');
  const m = (await loadManifest(rel.manifest, base)) as unknown as LayoutOnlyManifest;
  const entry = m.entries.find((e) => e.name === q.get('vendor') && e.mcu === mcu);
  if (!entry?.layout) throw new Error(`fake: no ${mcu} entry "${q.get('vendor')}" with a layout in ${m.tag}`);
  const layout = await loadLayout(m, entry.layout, base);
  const flash = new Uint8Array(Math.min(0x2000, MEMORY_MAPS[mcu].regions.flash.size)).fill(0x5a);
  // hex letters of a model number are stored as the characters after '9' (see version.ts)
  const model = entry.modelNumber.replace(/[a-f]/g, (c) => ':;<=>?'['abcdef'.indexOf(c)]);
  flash.set(new TextEncoder().encode(`${model}.${q.get('date') ?? '2025-11-02'}\0`), 0x90);
  flash.set(hexBytes(layout.defaults), 0x400);
  return { flash, eeprom: eepromFor(q, mcu, layout) };
}

const LONEOCEANS: Partial<Record<Mcu, string>> = {
  attiny1616: 'anduril.fireflies-lume-x1-40w-2026-02-18.hex',
  avr32dd20: 'anduril.fireflies-lume-x1-avr32dd20-2026-02-18.hex',
  attiny85: 'anduril.fireflies-e12c-2024-01-20.hex',
};

/** loneoceans' hex for `mcu` (`loneoceans`), loaded by the dev server from the test fixtures. */
async function loneoceansLight(mcu: Mcu): Promise<{ flash: Uint8Array; eeprom: Uint8Array }> {
  const file = LONEOCEANS[mcu];
  if (!file) throw new Error(`fake: no loneoceans hex for ${mcu}`);
  const hexes = import.meta.glob<string>('../tests/fixtures/loneoceans/*.hex', { query: '?raw', import: 'default' });
  const text = await hexes[`../tests/fixtures/loneoceans/${file}`]();
  return { flash: parseIntelHex(text).data, eeprom: new Uint8Array(MEMORY_MAPS[mcu].regions.eeprom.size).fill(0xff) };
}

/** `base`: where the catalog is (the widget's example page is not at the site root). */
export function fakeProgrammerFromUrl(search: string, base = PAGE_BASE): (() => Promise<Programmer>) | null {
  const q = new URLSearchParams(search);
  const mcu = q.get('fake') as Mcu | null;
  if (!mcu || !(mcu in MEMORY_MAPS)) return null;
  const flash = new Uint8Array(Math.min(0x2000, MEMORY_MAPS[mcu].regions.flash.size)).fill(q.has('empty') ? 0xff : 0x5a);
  const version = q.get('version') ?? (q.get('model') ? `${q.get('model')}.${q.get('date') ?? '2025-01-01'}` : null);
  if (version) flash.set(new TextEncoder().encode(`${version}\0`), 0x90);
  const serials = isIspMcu(mcu) ? [] : [q.get('serial'), q.get('serial2')].filter((s): s is string => s !== null);
  let device: FakeProgrammer | null = null;
  let connects = 0;
  const fromCatalog = q.get('hex') ? catalogLight(q, mcu, base) : q.get('vendor') ? vendorLight(q, mcu, base)
    : q.has('loneoceans') ? loneoceansLight(mcu) : null;
  return async () => {
    const serial = serials.length ? serials[connects++ % serials.length] : undefined;
    const light = fromCatalog ? await fromCatalog : { flash, eeprom: q.get('eeprom') ? serialBytes(q.get('eeprom')!) : new Uint8Array([1, 2, 3]) };
    const next = new FakeProgrammer({ mcu, flash: light.flash, locked: q.has('locked'), absent: q.has('absent'), eeprom: light.eeprom });
    if (device) (next as unknown as { mem: Map<number, number> }).mem = device.mem;
    if (serial !== undefined) next.setSerial(serial);
    if (q.has('failwrite')) next.failWriteAfter = 20;
    if (q.has('slow')) {
      const pause = () => new Promise((r) => setTimeout(r, 40));
      const read = next.read.bind(next);
      const write = next.writeFlashPage.bind(next);
      next.read = async (a, n) => { await pause(); return read(a, n); };
      next.writeFlashPage = async (a, p) => { await pause(); return write(a, p); };
    }
    device = next;
    await new Promise((r) => setTimeout(r, 150));
    return next;
  };
}
