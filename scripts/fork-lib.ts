/**
 * Layouts from a fork of Anduril (add-fork-layouts): the checked-in source definition
 * (`scripts/forks/<id>.json`, design D1) and the fork ingest path (D2, D4).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IngestError, LAYOUT_INDEX_FILE, publish, readIndex, readLayoutIndex, updateIndex } from './ingest-lib';
import { decideLayout, type BuildResult, type ForkLayoutBuilder, type ForkRepo, type SourceInfo } from './layout-build';
import { parseModels, type ModelEntry } from '../src/lib/models';
import { extractVersion } from '../src/lib/version';
import { parseIntelHex } from '../src/lib/ihex';
import { sha256Hex } from '../src/lib/hash';
import { flashableFor } from '../src/lib/mcu';
import { fieldsWithoutMeaning } from '../src/lib/semantics';
import type { LayoutField, LayoutOnlyEntry, LayoutOnlyManifest, ManifestEntry, UnmatchedHex } from '../src/lib/manifest';

/** One published hex of a fork, pinned by SHA-256 (D1). */
export interface ForkHex {
  url: string;
  sha256: string;
  /** Commit to build instead of the version string's commit, for a build from an uncommitted tree (D2). */
  buildCommit?: string;
  /** Why `buildCommit` is pinned; required with it. */
  reason?: string;
}

/** `scripts/forks/<id>.json`. */
export interface ForkSource {
  /** `[a-z0-9-]+`: directory prefix and clone key. */
  id: string;
  /** Human name, e.g. `loneoceans/anduril`. */
  name: string;
  /** Git URL of the fork. */
  repository: string;
  /** The page the hex files are published on, for the record. */
  page: string;
  /** Date the hex files were downloaded and pinned (YYYY-MM-DD). */
  downloaded?: string;
  hex: ForkHex[];
}

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const COMMIT_RE = /^[0-9a-f]{7,40}$/;

function str(o: Record<string, unknown>, key: string, where: string): string {
  const v = o[key];
  if (typeof v !== 'string' || !v.trim()) throw new IngestError(`${where}: missing or empty "${key}"`);
  return v;
}

function httpsUrl(v: string, where: string): string {
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new IngestError(`${where}: not a URL: ${v}`);
  }
  if (u.protocol !== 'https:') throw new IngestError(`${where}: not an https URL: ${v}`);
  return v;
}

/** Parse and check a fork source definition. Throws `IngestError` naming the first problem. */
export function parseForkSource(text: string, file = 'fork source'): ForkSource {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new IngestError(`${file}: not JSON (${(e as Error).message})`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new IngestError(`${file}: not an object`);
  const o = raw as Record<string, unknown>;
  const id = str(o, 'id', file);
  if (!ID_RE.test(id)) throw new IngestError(`${file}: id "${id}" must be lowercase letters, digits and dashes`);
  const src: ForkSource = {
    id,
    name: str(o, 'name', file),
    repository: httpsUrl(str(o, 'repository', file), file),
    page: httpsUrl(str(o, 'page', file), file),
    hex: [],
  };
  if (o.downloaded !== undefined) src.downloaded = str(o, 'downloaded', file);
  if (!Array.isArray(o.hex) || o.hex.length === 0) throw new IngestError(`${file}: missing or empty "hex"`);
  const urls = new Set<string>();
  o.hex.forEach((h: unknown, i: number) => {
    const where = `${file}: hex[${i}]`;
    if (!h || typeof h !== 'object') throw new IngestError(`${where}: not an object`);
    const x = h as Record<string, unknown>;
    const url = httpsUrl(str(x, 'url', where), where);
    if (!url.endsWith('.hex')) throw new IngestError(`${where}: not a .hex URL: ${url}`);
    if (urls.has(url)) throw new IngestError(`${where}: duplicate URL ${url}`);
    urls.add(url);
    const sha256 = str(x, 'sha256', where);
    if (!SHA_RE.test(sha256)) throw new IngestError(`${where}: sha256 is not 64 lowercase hex digits: ${sha256}`);
    const e: ForkHex = { url, sha256 };
    if (x.buildCommit !== undefined) {
      const c = str(x, 'buildCommit', where);
      if (!COMMIT_RE.test(c)) throw new IngestError(`${where}: buildCommit is not a commit hash: ${c}`);
      e.buildCommit = c;
      e.reason = str(x, 'reason', `${where} (buildCommit ${c} needs a reason)`);
    } else if (x.reason !== undefined) {
      throw new IngestError(`${where}: "reason" without "buildCommit"`);
    }
    src.hex.push(e);
  });
  return src;
}

// ---- fork ingest (D2, D4) ----

export interface ForkIngestOptions {
  /** Site data root, normally `public`. */
  outDir: string;
  /** Path of the source definition as recorded in the manifests (`zip`), e.g. `scripts/forks/loneoceans.json`. */
  sourcePath: string;
  /** SHA-256 of the source definition file (`zipSha256`). */
  sourceSha256: string;
  fetchHex(url: string): Promise<Uint8Array>;
  builder: ForkLayoutBuilder;
  /** Re-ingest even when the layout-only sets were made from this very definition. */
  force?: boolean;
}

/** One hex of the source, as the ingest saw it. */
export interface ForkHexReport {
  file: string;
  embeddedVersion: string | null;
  /** Version commit, when the version string has the commit form. */
  commit?: string;
  /** Commit built for it (the version commit or the pinned build commit). */
  builtAt?: string;
  name?: string;
  /** `identical` / `defaults` with a layout, else `skipped` with the reason in `note`. */
  result: 'identical' | 'defaults' | 'skipped';
  note?: string;
  defaultsAt?: number;
}

export interface ForkIngestResult {
  /** false when nothing was done (the sets are already made from this definition). */
  changed: boolean;
  /** Tags written, e.g. `loneoceans-7b19a51`. */
  tags: string[];
  /** Tags of this fork removed because the definition no longer names their commit. */
  removed: string[];
  hex: ForkHexReport[];
  withoutMeaning: { field: string; entries: string[] }[];
}

const fileOf = (url: string) => decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
export const forkTag = (id: string, commit: string) => `${id}-${commit}`;

/** Layout-only manifests of fork `id` listed in layout-releases.json, by tag. */
function forkSets(outDir: string, id: string): Map<string, LayoutOnlyManifest> {
  const sets = new Map<string, LayoutOnlyManifest>();
  for (const r of readLayoutIndex(outDir).releases) {
    const p = join(outDir, r.manifest);
    if (!existsSync(p)) continue;
    const m = JSON.parse(readFileSync(p, 'utf8')) as LayoutOnlyManifest;
    if (m.fork?.id === id) sets.set(r.tag, m);
  }
  return sets;
}

interface Group {
  commit: string;
  info: SourceInfo;
  items: { hex: ForkHex; file: string; text: string; sha256: string; version: string; model: ModelEntry; builtAt: string; entry: LayoutOnlyEntry }[];
  skipped: UnmatchedHex[];
}

/**
 * Build the layouts of a fork source (add-fork-layouts D2, D4): download and check every pinned
 * hex, take model and commit from its version string, the target from the fork's MODELS at that
 * commit, build at the commit or the pinned build commit, keep layouts by the evidence rule of
 * any release, and write one layout-only set per version commit, listed in layout-releases.json.
 * A checksum mismatch stops before anything is written.
 */
export async function ingestFork(src: ForkSource, opts: ForkIngestOptions): Promise<ForkIngestResult> {
  const existing = forkSets(opts.outDir, src.id);
  if (!opts.force && existing.size && [...existing.values()].every((m) => m.zipSha256 === opts.sourceSha256)) {
    return { changed: false, tags: [...existing.keys()], removed: [], hex: [], withoutMeaning: [] };
  }
  const full = readIndex(opts.outDir);

  // 1. download everything and check it before any build or write
  const downloads: { hex: ForkHex; file: string; bytes: Uint8Array }[] = [];
  for (const hex of src.hex) {
    const file = fileOf(hex.url);
    const bytes = await opts.fetchHex(hex.url);
    const sha = await sha256Hex(bytes);
    if (sha !== hex.sha256) throw new IngestError(`${file}: SHA-256 ${sha} differs from ${hex.sha256} in the source; nothing written for ${src.id}`);
    downloads.push({ hex, file, bytes });
  }

  // 2. version string -> model number and version commit
  const report: ForkHexReport[] = [];
  type Read = (typeof downloads)[number] & { text: string; version: string; modelNumber: string };
  const byCommit = new Map<string, Read[]>();
  for (const d of downloads) {
    const text = new TextDecoder().decode(d.bytes);
    const v = extractVersion(parseIntelHex(text).data);
    const version = v.status === 'found' ? v.version : null;
    if (!version?.commit) {
      report.push({ file: d.file, embeddedVersion: version?.raw ?? null, result: 'skipped',
        note: version ? `version string ${version.raw} has no commit` : `no version string (${v.status})` });
      continue;
    }
    const list = byCommit.get(version.commit) ?? [];
    list.push({ ...d, text, version: version.raw, modelNumber: version.modelNumber });
    byCommit.set(version.commit, list);
  }

  // 3. MODELS at each version commit -> target name and MCU
  const repo: ForkRepo = { id: src.id, url: src.repository };
  const groups: Group[] = [];
  for (const [commit, list] of byCommit) {
    if (full.releases.some((r) => r.tag === forkTag(src.id, commit))) throw new IngestError(`${forkTag(src.id, commit)} is a full release`);
    const info = await opts.builder.sourceInfo(commit, repo);
    const models = parseModels(info.models);
    const g: Group = { commit, info, items: [], skipped: [] };
    for (const d of list) {
      const model = models.find((m) => m.modelNumber === d.modelNumber);
      if (!model) {
        report.push({ file: d.file, embeddedVersion: d.version, commit, result: 'skipped', note: `no target for model ${d.modelNumber} in MODELS at ${commit}` });
        g.skipped.push({ file: d.file, embeddedVersion: d.version, embeddedModelNumber: d.modelNumber, sha256: d.hex.sha256 });
        continue;
      }
      const entry: LayoutOnlyEntry = {
        name: model.name, vendor: model.vendor, modelNumber: model.modelNumber, mcu: model.mcu,
        flashable: flashableFor(model.mcu), embeddedVersion: d.version, embeddedModelNumber: d.modelNumber, verified: true,
        ...(model.note ? { note: model.note } : {}),
      };
      g.items.push({ hex: d.hex, file: d.file, text: d.text, sha256: d.hex.sha256, version: d.version, model, builtAt: d.hex.buildCommit ?? commit, entry });
    }
    groups.push(g);
  }

  // 4. one build per distinct build commit, with all its targets
  const wanted = new Map<string, Set<string>>();
  for (const g of groups) for (const it of g.items) {
    if (it.entry.flashable === 'download-only') continue;
    const s = wanted.get(it.builtAt) ?? new Set();
    s.add(it.model.name);
    wanted.set(it.builtAt, s);
  }
  const results = new Map<string, Map<string, BuildResult>>();
  for (const [c, names] of wanted) {
    try {
      results.set(c, await opts.builder.build(c, [...names], null, repo));
    } catch (e) {
      const error = (e as Error).message.split('\n')[0].slice(0, 200);
      results.set(c, new Map([...names].map((n) => [n, { status: 'fail', error: `layout step failed: ${error}` } as BuildResult])));
    }
  }

  // 5. layouts by the evidence rule, staged per version commit
  const releasesDir = join(opts.outDir, 'releases');
  mkdirSync(releasesDir, { recursive: true });
  const staged: { tag: string; staging: string; manifest: LayoutOnlyManifest }[] = [];
  const written: { entry: string; fields: LayoutField[] }[] = [];
  try {
    for (const g of groups) {
      const tag = forkTag(src.id, g.commit);
      const staging = join(releasesDir, `.staging-${tag}-${process.pid}`);
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true });
      staged.push({ tag, staging, manifest: null as unknown as LayoutOnlyManifest });
      const entries: LayoutOnlyEntry[] = [];
      for (const it of g.items) {
        const e = it.entry;
        const base: ForkHexReport = { file: it.file, embeddedVersion: it.version, commit: g.commit, builtAt: it.builtAt, name: e.name, result: 'skipped' };
        if (e.flashable === 'download-only') {
          e.layoutNote = 'no layout: MCU not read by the page';
        } else {
          const d = decideLayout(e as ManifestEntry, it.text, results.get(it.builtAt)?.get(e.name), it.builtAt);
          if ('layout' in d) {
            mkdirSync(join(staging, 'layouts'), { recursive: true });
            writeFileSync(join(staging, 'layouts', `${e.name}.json`), JSON.stringify(d.layout, null, 2) + '\n');
            e.layout = `layouts/${e.name}.json`;
            written.push({ entry: e.name, fields: d.layout.fields });
            report.push({ ...base, result: d.layout.evidence ?? 'identical', ...(d.defaultsAt === undefined ? {} : { defaultsAt: d.defaultsAt }) });
            entries.push(e);
            continue;
          }
          e.layoutNote = it.hex.buildCommit ? `${d.note} (built at pinned commit ${it.builtAt})` : d.note;
        }
        report.push({ ...base, note: e.layoutNote });
        entries.push(e);
      }
      const manifest: LayoutOnlyManifest = {
        schema: 1,
        tag,
        releaseDate: null,
        zip: opts.sourcePath,
        zipSha256: opts.sourceSha256,
        source: { release: src.page, tree: `${treeBase(src.repository)}/tree/${g.info.commit}`, license: 'LICENSE' },
        layoutOnly: true,
        fork: { id: src.id, name: src.name, commit: g.commit },
        entries,
        modelsWithoutHex: [],
        hexWithoutModel: g.skipped,
      };
      if (g.info.license === null) throw new IngestError(`${src.name} has no LICENSE at ${g.commit}`);
      writeFileSync(join(staging, 'LICENSE'), g.info.license);
      writeFileSync(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
      staged[staged.length - 1].manifest = manifest;
    }
  } catch (e) {
    for (const s of staged) rmSync(s.staging, { recursive: true, force: true });
    throw e;
  }

  // 6. publish, list, and drop sets of this fork the definition no longer names
  for (const s of staged) {
    publish(s.staging, join(releasesDir, s.tag));
    updateIndex(opts.outDir, LAYOUT_INDEX_FILE, s.tag, { releaseDate: null, hexCount: s.manifest.entries.length + s.manifest.hexWithoutModel.length });
  }
  const tags = staged.map((s) => s.tag);
  const removed = [...existing.keys()].filter((t) => !tags.includes(t));
  for (const t of removed) {
    updateIndex(opts.outDir, LAYOUT_INDEX_FILE, t, null);
    rmSync(join(releasesDir, t), { recursive: true, force: true });
  }
  const withoutMeaning = [...fieldsWithoutMeaning(written)].map(([field, entries]) => ({ field, entries }));
  return { changed: true, tags, removed, hex: report, withoutMeaning };
}

/** `https://github.com/x/y.git` -> `https://github.com/x/y`. */
function treeBase(repository: string): string {
  return repository.replace(/\.git$/, '');
}

/** Ingest output lines for a fork ingest. */
export function forkReport(src: ForkSource, r: ForkIngestResult): string[] {
  if (!r.changed) return [`${src.name}: layout-only sets ${r.tags.join(', ')} are made from this source definition; nothing to do.`];
  const n = (k: ForkHexReport['result']) => r.hex.filter((h) => h.result === k).length;
  const lines = [`${src.name}: ${r.hex.length} hex files, ${n('identical')} identical build, ${n('defaults')} defaults match, ${n('skipped')} without layout`];
  for (const t of r.tags) lines.push(`  ${t}`);
  for (const h of r.hex) {
    const built = h.builtAt && h.builtAt !== h.commit ? ` (built at ${h.builtAt})` : '';
    const what = h.result === 'skipped' ? `skipped: ${h.note}` : h.result === 'defaults' ? `defaults at 0x${h.defaultsAt!.toString(16)}` : 'identical build';
    lines.push(`    ${h.file}: ${h.embeddedVersion ?? '-'}${h.name ? ` ${h.name}` : ''}${built}: ${what}`);
  }
  if (r.removed.length) lines.push(`  removed (commit no longer in the source): ${r.removed.join(', ')}`);
  if (r.withoutMeaning.length) {
    lines.push(`  fields without meaning in src/lib/semantics.ts (shown as raw numbers): ${r.withoutMeaning.length}`);
    for (const m of r.withoutMeaning) lines.push(`    ${m.field}: ${m.entries.join(', ')}`);
  }
  return lines;
}
