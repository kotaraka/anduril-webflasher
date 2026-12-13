/**
 * Ingest layout step (add-eeprom-editor, design D1–D3): build a release's entries from the
 * upstream source in the `scripts/layout/` container, keep only builds identical to the
 * published hex, and write `layouts/<name>.json` plus `layout` / `layoutNote` per entry.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseIntelHex } from '../src/lib/ihex';
import type { BuildFacts, EepromLayout, LayoutField, ManifestEntry, ReleaseManifest } from '../src/lib/manifest';
import { MEMORY_MAPS } from '../src/workflow/memory-map';
import { isIspMcu, isUpdiMcu } from '../src/lib/mcu';
import { buildCommit, combineLayouts, describeFallback } from './layout-lib';
import { fieldsWithoutMeaning } from '../src/lib/semantics';
import { imageFromZero, searchDefaults } from '../src/lib/defaults-match';

export const LAYOUT_IMAGE = 'anduril-layout';
export const TOOLCHAIN = 'gcc-avr (ubuntu:26.04, upstream DFPs)';

/** What extract.py prints. */
export type ExtractOutput =
  | { layout: { eepStart: number; marker: number; size: number; fields: LayoutField[]; defaults: string; facts: BuildFacts } }
  | { noLayout: string };

export type BuildResult =
  | { status: 'ok'; hex: string; extract: ExtractOutput }
  | { status: 'fail'; error: string };

/** A repository other than upstream, built in its own clone without tags (add-fork-layouts D3). */
export interface ForkRepo {
  /** Clone directory key, `[a-z0-9-]+`. */
  id: string;
  url: string;
}

/** What a commit of a fork holds that ingest needs before building (add-fork-layouts D2). */
export interface SourceInfo {
  /** MODELS file at the commit. */
  models: string;
  /** Full commit hash. */
  commit: string;
  /** LICENSE file at the commit, null when there is none. */
  license: string | null;
}

/** Builds named targets at a commit. The Docker builder is the real one; tests stub it. */
export interface LayoutBuilder {
  build(commit: string, names: string[], fallback?: { tag: string; version: string } | null, repo?: ForkRepo): Promise<Map<string, BuildResult>>;
}

/** A builder that can also read a fork's MODELS and LICENSE at a commit. */
export interface ForkLayoutBuilder extends LayoutBuilder {
  sourceInfo(commit: string, repo: ForkRepo): Promise<SourceInfo>;
}

/** Runs `scripts/layout/` in Docker. `cacheDir` keeps the clones and the DFPs between runs. */
export class DockerLayoutBuilder implements ForkLayoutBuilder {
  private imageBuilt = false;

  constructor(private readonly cacheDir: string) {}

  /** Run the container with `args`; returns its /out directory, which the caller removes. */
  private run(args: string[], env: Record<string, string>): string {
    if (!this.imageBuilt) {
      const ctx = resolve(import.meta.dirname, 'layout');
      execFileSync('docker', ['build', '-q', '-t', LAYOUT_IMAGE, ctx], { stdio: ['ignore', 'ignore', 'inherit'] });
      this.imageBuilt = true;
    }
    mkdirSync(this.cacheDir, { recursive: true });
    const out = mkdtempSync(join(tmpdir(), 'anduril-layout-'));
    const uid = typeof process.getuid === 'function' ? `${process.getuid()}:${process.getgid!()}` : undefined;
    try {
      execFileSync('docker', [
        'run', '--rm',
        ...(uid ? ['--user', uid, '-e', 'HOME=/tmp'] : []),
        ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
        '-v', `${resolve(this.cacheDir)}:/cache`, '-v', `${out}:/out`,
        LAYOUT_IMAGE, ...args,
      ], { stdio: ['ignore', 'inherit', 'pipe'] });
    } catch (e) {
      rmSync(out, { recursive: true, force: true });
      const stderr = String((e as { stderr?: Buffer }).stderr ?? '').trim().split('\n').pop();
      throw new Error(stderr || (e as Error).message);
    }
    return out;
  }

  private static repoEnv(repo?: ForkRepo): Record<string, string> {
    return repo ? { REPO: repo.url, REPO_ID: repo.id } : {};
  }

  async build(commit: string, names: string[], fallback?: { tag: string; version: string } | null, repo?: ForkRepo): Promise<Map<string, BuildResult>> {
    const out = this.run([commit, ...names], {
      ...DockerLayoutBuilder.repoEnv(repo),
      ...(fallback ? { FALLBACK_TAG: fallback.tag, FALLBACK_VERSION: fallback.version } : {}),
    });
    try {
      const results = new Map<string, BuildResult>();
      for (const line of readFileSync(join(out, 'builds.tsv'), 'utf8').split('\n')) {
        if (!line.trim()) continue;
        const [name, status, message] = line.split('\t');
        if (status === 'ok') {
          results.set(name, {
            status: 'ok',
            hex: readFileSync(join(out, `${name}.hex`), 'utf8'),
            extract: JSON.parse(readFileSync(join(out, `${name}.layout.json`), 'utf8')) as ExtractOutput,
          });
        } else {
          results.set(name, { status: 'fail', error: message || 'build failed' });
        }
      }
      return results;
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }

  async sourceInfo(commit: string, repo: ForkRepo): Promise<SourceInfo> {
    const out = this.run([commit], { ...DockerLayoutBuilder.repoEnv(repo), INFO_ONLY: '1' });
    try {
      return {
        models: readFileSync(join(out, 'MODELS'), 'utf8'),
        commit: readFileSync(join(out, 'commit'), 'utf8').trim(),
        license: existsSync(join(out, 'LICENSE')) ? readFileSync(join(out, 'LICENSE'), 'utf8') : null,
      };
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }
}

/** Same bytes at the same addresses (gaps are filled identically by the parser). */
export function sameImage(a: string, b: string): boolean {
  const x = parseIntelHex(a);
  const y = parseIntelHex(b);
  if (x.address !== y.address || x.data.length !== y.data.length) return false;
  for (let i = 0; i < x.data.length; i++) if (x.data[i] !== y.data[i]) return false;
  return true;
}

function eepromSize(mcu: string): number | null {
  return isUpdiMcu(mcu) || isIspMcu(mcu) ? MEMORY_MAPS[mcu].regions.eeprom.size : null;
}

/** Layout or the reason for none, for one entry. Pure; exported for tests. */
export function decideLayout(
  entry: ManifestEntry, published: string, result: BuildResult | undefined, commit: string,
): { layout: EepromLayout; defaultsAt?: number } | { note: string } {
  if (!result) return { note: 'no layout: not built (target not found at the release commit)' };
  if (result.status === 'fail') return { note: `no layout: build failed (${result.error})` };
  const identical = sameImage(result.hex, published);
  if ('noLayout' in result.extract) return { note: `no layout: ${result.extract.noLayout}` };
  const l = result.extract.layout;
  let defaultsAt: number | undefined;
  if (!identical) {
    // add-defaults-match D2: the build's defaults found exactly once in the published image
    const found = searchDefaults(imageFromZero(parseIntelHex(published)), l.defaults);
    if (found.kind === 'too-short') return { note: `no layout: build differs, defaults too short to match (${l.size} bytes)` };
    if (found.kind === 'none') return { note: 'no layout: build differs, defaults not found' };
    if (found.kind === 'several') return { note: 'no layout: defaults ambiguous' };
    defaultsAt = found.address;
  }
  if (!l.facts) return { note: 'no layout: extractor gave no build facts' };
  const size = eepromSize(entry.mcu);
  if (size === null) return { note: 'no layout: MCU not read by the page' };
  if (l.eepStart + 1 + l.size > size) return { note: `no layout: settings (${l.size + 1} bytes) larger than the ${entry.mcu} EEPROM (${size} bytes)` };
  return {
    layout: {
      schema: 2, eepStart: l.eepStart, marker: l.marker, size: l.size, fields: l.fields, defaults: l.defaults,
      build: { commit, toolchain: TOOLCHAIN }, facts: l.facts, evidence: identical ? 'identical' : 'defaults',
    },
    ...(defaultsAt === undefined ? {} : { defaultsAt }),
  };
}

export interface LayoutSummary {
  commit: string;
  /** Entries whose build reproduces the published hex (evidence `identical`). */
  identical: string[];
  /** Entries whose build's defaults occur once in the published hex, with the address (add-defaults-match D2). */
  byDefaults: { name: string; address: number }[];
  without: { name: string; note: string }[];
  /** Layout field names the page has no meaning for (add-settings-semantics D6), with their entries. */
  withoutMeaning: { field: string; entries: string[] }[];
  /** Number of layouts in the combined settings layout; 0 when the release has none (add-favourite-settings D1). */
  combined: number;
}

/** Ingest output lines for a layout summary. */
export function layoutReport(s: LayoutSummary): string[] {
  const lines = [`  layouts (commit ${s.commit}): ${s.identical.length} identical build, ${s.byDefaults.length} defaults match, ${s.without.length} without`];
  if (s.byDefaults.length) lines.push('  by defaults match:');
  for (const d of s.byDefaults) lines.push(`    ${d.name}: defaults at 0x${d.address.toString(16)}`);
  if (s.without.length) lines.push('  without layout:');
  for (const w of s.without) lines.push(`    ${w.name}: ${w.note}`);
  lines.push(s.combined ? `  combined settings layout: ${COMBINED_FILE} over ${s.combined} layouts` : '  combined settings layout: none');
  if (s.withoutMeaning.length) {
    lines.push(`  fields without meaning in src/lib/semantics.ts (shown as raw numbers): ${s.withoutMeaning.length}`);
    for (const m of s.withoutMeaning) lines.push(`    ${m.field}: ${m.entries.join(', ')}`);
  }
  return lines;
}

/**
 * Add layouts to an ingested release in `releaseDir` (manifest.json and hex/ present). Entries
 * the page cannot read (download-only) are not built. Rewrites manifest.json; never touches hex
 * files or other entry fields. A builder error marks every built entry with the error instead of
 * failing.
 */
export async function addLayouts(releaseDir: string, builder: LayoutBuilder): Promise<LayoutSummary> {
  const manifestPath = join(releaseDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ReleaseManifest;
  const files = [...manifest.entries.map((e) => e.file), ...manifest.hexWithoutModel.map((h) => h.file)];
  const commit = buildCommit(manifest.tag, files);
  const targets = manifest.entries.filter((e) => e.flashable !== 'download-only');

  let results: Map<string, BuildResult>;
  try {
    results = targets.length ? await builder.build(commit, targets.map((e) => e.name), describeFallback(files)) : new Map();
  } catch (e) {
    const error = (e as Error).message.split('\n')[0].slice(0, 200);
    results = new Map(targets.map((t) => [t.name, { status: 'fail', error: `layout step failed: ${error}` } as BuildResult]));
  }

  const layoutsDir = join(releaseDir, 'layouts');
  rmSync(layoutsDir, { recursive: true, force: true });
  const summary: LayoutSummary = { commit, identical: [], byDefaults: [], without: [], withoutMeaning: [], combined: 0 };
  const written: { entry: string; fields: LayoutField[] }[] = [];
  const layouts: EepromLayout[] = [];
  for (const entry of manifest.entries) {
    delete entry.layout;
    delete entry.layoutNote;
    if (entry.flashable === 'download-only') continue;
    const published = readFileSync(join(releaseDir, 'hex', entry.file), 'utf8');
    const d = decideLayout(entry, published, results.get(entry.name), commit);
    if ('layout' in d) {
      if (!existsSync(layoutsDir)) mkdirSync(layoutsDir);
      writeFileSync(join(layoutsDir, `${entry.name}.json`), JSON.stringify(d.layout, null, 2) + '\n');
      entry.layout = `layouts/${entry.name}.json`;
      if (d.defaultsAt === undefined) summary.identical.push(entry.name);
      else summary.byDefaults.push({ name: entry.name, address: d.defaultsAt });
      written.push({ entry: entry.name, fields: d.layout.fields });
      layouts.push(d.layout);
    } else {
      entry.layoutNote = d.note;
      summary.without.push({ name: entry.name, note: d.note });
    }
  }
  summary.withoutMeaning = [...fieldsWithoutMeaning(written)].map(([field, entries]) => ({ field, entries }));
  summary.combined = writeCombined(releaseDir, manifest, layouts);
  writeManifest(manifestPath, manifest);
  return summary;
}

export const COMBINED_FILE = 'settings-combined.json';

function writeManifest(path: string, manifest: ReleaseManifest): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n');
  renameSync(tmp, path);
}

/** Write or remove the combined layout and set `settingsCombined` in `manifest` (not saved). */
function writeCombined(releaseDir: string, manifest: ReleaseManifest, layouts: EepromLayout[]): number {
  const file = join(releaseDir, COMBINED_FILE);
  delete manifest.settingsCombined;
  if (!layouts.length) {
    rmSync(file, { force: true });
    return 0;
  }
  writeFileSync(file, JSON.stringify(combineLayouts(layouts), null, 2) + '\n');
  manifest.settingsCombined = COMBINED_FILE;
  return layouts.length;
}

/**
 * (Re)derive the combined settings layout of an ingested release from its layout files, without
 * building the firmware (add-favourite-settings D1). Touches only `settings-combined.json` and
 * `settingsCombined` in manifest.json. Returns the number of layouts combined.
 */
export function addCombinedLayout(releaseDir: string): number {
  const manifestPath = join(releaseDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ReleaseManifest;
  const layouts = manifest.entries.filter((e) => e.layout)
    .map((e) => JSON.parse(readFileSync(join(releaseDir, e.layout!), 'utf8')) as EepromLayout);
  const n = writeCombined(releaseDir, manifest, layouts);
  writeManifest(manifestPath, manifest);
  return n;
}
