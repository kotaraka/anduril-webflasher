/**
 * Mock EEPROM images for testing `writeEeprom()` and `write()` (add-host-layout-write 5.1).
 *
 *   npm run mock-eeprom -- backup.zip --build hank-lume-x1          # a real light's backup + a catalog layout
 *   npm run mock-eeprom -- --build hank-lume-x1 --mcu avr32dd20     # the build's defaults (a never-saved light gets them)
 *   npm run mock-eeprom -- backup.zip --poke 0x06=120               # no layout: you name the byte to change
 *   npm run mock-eeprom -- eeprom.bin --poke 0x06=120 --made-for 0631/2024-04-20
 *
 * Input: a backup ZIP from the flasher or the widget (its EEPROM and version string), an EEPROM
 * dump (.bin raw from address 0, or .hex), or nothing (then `--build` and `--mcu` give an erased
 * EEPROM). `--build <entry name>` (with `--release <tag>`, default the newest release that has it
 * with a layout) takes a settings layout from `public/` to make the edits by meaning; without it,
 * `--poke <offset>=<value>` names the byte to change. Writes into `mock-eeprom/<name>/` (not
 * committed): the images and a README with what each one tests and the `madeFor` to enter.
 *
 * The images change a real light's settings: keep the backup the component hands over and restore
 * it afterwards. Pair with `?catalog=nolayout|nomatch|offline` (src/dev-catalog.ts) to make the
 * light unknown to the flasher.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { isZip, readBackupZip } from '../src/lib/backup';
import { parseIntelHex, toIntelHex } from '../src/lib/ihex';
import { MEMORY_MAPS } from '../src/workflow/memory-map';
import { defaultsOf } from '../src/lib/settings';
import { parseVersionString } from '../src/lib/version';
import type { EepromLayout, ReleaseIndex, ReleaseManifest } from '../src/lib/manifest';
import type { Mcu } from '../src/lib/mcu';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    build: { type: 'string' },
    release: { type: 'string' },
    mcu: { type: 'string' },
    poke: { type: 'string' },
    'made-for': { type: 'string' },
    out: { type: 'string', default: 'mock-eeprom' },
    public: { type: 'string', default: 'public' },
  },
});

const fail = (msg: string): never => {
  console.error(`mock-eeprom: ${msg}`);
  process.exit(1);
};
const hex2 = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;

// ---------------------------------------------------------------- the light's EEPROM

interface Base { eeprom: Uint8Array; mcu: string | null; versionString: string | null; source: string }

async function readBase(): Promise<Base | null> {
  const file = positionals[0];
  if (!file) return null;
  const bytes = new Uint8Array(readFileSync(file));
  if (isZip(bytes)) {
    const { backup } = await readBackupZip(bytes);
    return { eeprom: backup.sections.eeprom.data.slice(), mcu: backup.mcu, versionString: backup.versionString, source: `backup ${basename(file)}` };
  }
  if (bytes[0] === 0x3a) {
    const img = parseIntelHex(new TextDecoder().decode(bytes));
    const eeprom = new Uint8Array(img.address + img.data.length).fill(0xff);
    eeprom.set(img.data, img.address);
    return { eeprom, mcu: values.mcu ?? null, versionString: null, source: `EEPROM dump ${basename(file)}` };
  }
  return { eeprom: bytes, mcu: values.mcu ?? null, versionString: null, source: `EEPROM dump ${basename(file)}` };
}

// ---------------------------------------------------------------- a catalog layout

interface Layout { layout: EepromLayout; model: string; build: string | null; release: string; name: string; mcu: string }

function readLayout(name: string, mcu: string | null): Layout {
  const root = values.public!;
  const index = JSON.parse(readFileSync(join(root, 'releases.json'), 'utf8')) as ReleaseIndex;
  const releases = values.release ? index.releases.filter((r) => r.tag === values.release) : index.releases;
  if (!releases.length) fail(`no release ${values.release} in ${root}/releases.json`);
  for (const r of releases) {
    const m = JSON.parse(readFileSync(join(root, r.manifest), 'utf8')) as ReleaseManifest;
    const entry = m.entries.find((e) => e.name === name && e.layout && (!mcu || e.mcu === mcu));
    if (!entry) continue;
    const layout = JSON.parse(readFileSync(join(root, 'releases', m.tag, entry.layout!), 'utf8')) as EepromLayout;
    const v = entry.embeddedVersion ? parseVersionString(entry.embeddedVersion) : null;
    return { layout, model: entry.modelNumber, build: v?.buildDate ?? null, release: m.tag, name, mcu: entry.mcu };
  }
  return fail(`no entry ${name}${mcu ? ` for ${mcu}` : ''} with a layout in ${values.release ?? 'any release'}`);
}

const fieldAt = (l: EepromLayout, name: string) => {
  const f = l.fields.find((x) => x.name === name);
  return f ? l.eepStart + 1 + f.offset : null;
};

// ---------------------------------------------------------------- images

interface Image { file: string; bytes?: Uint8Array; text?: string; what: string; expect: string }

function partialHex(eeprom: Uint8Array, offset: number): string {
  const start = offset & ~0x0f;
  return toIntelHex(eeprom.slice(start, start + 16), start);
}

function brokenHex(eeprom: Uint8Array): string {
  const lines = toIntelHex(eeprom).split('\n');
  // flip the checksum of the first data record
  lines[0] = lines[0].slice(0, -2) + ((parseInt(lines[0].slice(-2), 16) ^ 0xff).toString(16).toUpperCase().padStart(2, '0'));
  return lines.join('\n');
}

async function main(): Promise<void> {
  const base = await readBase();
  const lay = values.build ? readLayout(values.build, values.mcu ?? base?.mcu ?? null) : null;
  if (!base && !lay) fail('give a backup ZIP or EEPROM dump, or --build (and --mcu) for the build\'s defaults');
  if (!lay && !values.poke) fail('without --build, name the byte to change with --poke <offset>=<value>');

  const mcu = base?.mcu ?? lay?.mcu ?? null;
  const size = base?.eeprom.length ?? MEMORY_MAPS[mcu as Mcu]?.regions.eeprom.size ?? fail(`unknown MCU ${mcu}`);
  const eeprom = base?.eeprom ?? new Uint8Array(size).fill(0xff);
  const source = base?.source ?? `erased ${mcu} EEPROM (a never-saved light)`;

  // madeFor: --made-for, else the backup's version string, else the catalog build.
  const v = base?.versionString ? parseVersionString(base.versionString) : null;
  const [mfModel, mfBuild] = values['made-for']?.split('/') ?? (v ? [v.modelNumber, v.buildDate] : lay?.build ? [lay.model, lay.build] : [null, null]);

  // The byte that changes, by meaning or as poked.
  let offset: number;
  let value: number;
  let change: string;
  if (values.poke) {
    const m = /^(0x[0-9a-f]+|\d+)=(0x[0-9a-f]+|\d+)$/i.exec(values.poke) ?? fail('--poke wants <offset>=<value>, e.g. 0x06=120');
    offset = Number(m[1]);
    value = Number(m[2]);
    if (offset >= size || value > 255) fail(`--poke ${values.poke} is outside a ${size}-byte EEPROM or a byte`);
    change = `byte ${hex2(offset)} ${eeprom[offset]} → ${value}`;
  } else {
    offset = fieldAt(lay!.layout, 'ramp_ceils') ?? fail('the layout has no ramp_ceils');
    const saved = eeprom[lay!.layout.eepStart] === lay!.layout.marker;
    const now = saved ? eeprom[offset] : defaultsOf(lay!.layout)[offset - lay!.layout.eepStart - 1];
    value = now === 120 ? 130 : 120;
    change = `ramp_ceils[0] (ceiling, smooth ramp) ${now} → ${value}`;
  }

  // The settings block as the light holds it: a never-saved light gets marker and defaults first.
  const settled = eeprom.slice();
  if (lay && settled[lay.layout.eepStart] !== lay.layout.marker) {
    settled[lay.layout.eepStart] = lay.layout.marker;
    settled.set(defaultsOf(lay.layout), lay.layout.eepStart + 1);
  }
  const edited = settled.slice();
  edited[offset] = value;

  const known = 'known light: by meaning (enforce, advise); bytes (skip)';
  const unknown = 'unknown light: refused unknown-build (enforce); bytes + warning (advise); bytes (skip)';
  const images: Image[] = [
    { file: '01-change.hex', text: toIntelHex(edited), what: `${change}; the whole EEPROM as Intel HEX`,
      expect: `${known}. ${unknown}. write() on a known light: by meaning` },
    { file: '01-change.bin', bytes: edited, what: 'the same as raw bytes from address 0', expect: 'as 01-change.hex' },
    { file: '02-partial.hex', text: partialHex(edited, offset), what: `only the 16-byte record with ${hex2(offset)}; the rest of the EEPROM is not in the image`,
      expect: 'as 01: the record is laid over the light\'s EEPROM, bytes outside it keep their values (known light: by meaning in enforce and advise)' },
    { file: '04-unchanged.hex', text: toIntelHex(eeprom), what: 'the light\'s EEPROM as it is',
      expect: 'resolves without asking: "Nothing was written"' },
    { file: '05-too-large.bin', bytes: Uint8Array.from([...eeprom, ...new Uint8Array(16).fill(0xff)]), what: `${size + 16} bytes for a ${size}-byte EEPROM`,
      expect: 'invalid-image stating both sizes, before the confirmation (every mode)' },
    { file: '06-broken.hex', text: brokenHex(edited), what: 'Intel HEX with a wrong checksum in its first record',
      expect: 'invalid-image before the confirmation' },
  ];
  if (lay) {
    const style = fieldAt(lay.layout, 'ramp_style');
    if (style !== null) {
      const bad = settled.slice();
      bad[style] = 7;
      images.splice(3, 0, { file: '03-out-of-range.hex', text: toIntelHex(bad), what: 'ramp_style = 7 (the layout allows 0 and 1). RESTORE THE BACKUP AFTER WRITING IT',
        expect: 'known light: invalid-image (enforce); bytes + the failed check as a warning (advise); bytes (skip). unknown light: as 01' });
    }
    if (settled.some((b, i) => b !== eeprom[i])) {
      images.push({ file: '07-first-save.hex', text: toIntelHex(edited.slice(lay.layout.eepStart, lay.layout.eepStart + 1 + lay.layout.size), lay.layout.eepStart),
        what: `the settings block alone (marker ${hex2(lay.layout.marker)} at ${hex2(lay.layout.eepStart)}, defaults, ${change}) for this never-saved light`,
        expect: 'byte branch: every byte of the block written, the marker last; known light by meaning writes the block as write() does' });
    }
  }

  const name = (lay ? `${lay.name}-${lay.release}` : basename(positionals[0] ?? 'eeprom').replace(/\.[^.]*$/, '')) + (base ? '' : '-defaults');
  const dir = join(values.out!, name);
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (/^\d\d-/.test(f)) unlinkSync(join(dir, f)); // images of an earlier run
  for (const img of images) writeFileSync(join(dir, img.file), img.text ?? img.bytes!);

  const readme = [
    `# Mock EEPROM images: ${name}`,
    '',
    `From: ${source}${lay ? `; layout ${lay.name} from release ${lay.release} (${lay.model}${lay.build ? ` ${lay.build}` : ''})` : '; no layout (--poke)'}.`,
    `EEPROM: ${size} bytes${mcu ? `, ${mcu}` : ''}.`,
    '',
    mfModel ? `madeFor to enter: model \`${mfModel}\`, build \`${mfBuild}\`. A different build tests the version check (strict: mismatch; warn: "The light runs …").`
      : 'madeFor: unknown (no version string, no catalog build): enter what your page would, or pass --made-for model/build.',
    '',
    'Make the light unknown to the flasher with `?catalog=nolayout` (catalog build without a layout) or `?catalog=nomatch` (version string only), and test an outage with `?catalog=offline`, e.g. `http://localhost:5173/examples/widget.html?catalog=nolayout`.',
    '',
    'These images change the light\'s settings. Keep the backup the component hands over (save ZIP) and restore it afterwards, or factory-reset the light.',
    '',
    '| File | Image | Expected |',
    '|---|---|---|',
    ...images.map((i) => `| \`${i.file}\` | ${i.what} | ${i.expect} |`),
    '',
  ].join('\n');
  writeFileSync(join(dir, 'README.md'), readme);
  console.log(`${dir}/: ${images.map((i) => i.file).join(', ')}, README.md`);
  if (!existsSync(join(values.out!, '.gitignore'))) writeFileSync(join(values.out!, '.gitignore'), '*\n');
}

await main();
