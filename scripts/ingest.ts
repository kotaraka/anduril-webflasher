/**
 * Ingest an Anduril release into public/ (see ingest-lib.ts).
 *
 *   npm run ingest                      # newest upstream release, skip if already ingested
 *   npm run ingest -- --tag r2026-10-26 # a specific release
 *   npm run ingest -- --tag r2026-10-26 --zip ./anduril.r2026-10-26.zip   # offline
 *   npm run ingest -- --force           # re-ingest even if present
 *   npm run ingest -- --tag r2026-10-26 --layouts-only   # (re)build only the EEPROM layouts
 *   npm run ingest -- --no-layouts      # skip the layout step (no Docker needed)
 *   npm run ingest -- --tag r2026-10-26 --combined-only  # rederive only the combined settings layout
 *   npm run ingest -- --tag r2025-07-07 --for-matching   # layout-only release (add-defaults-match D3)
 *   npm run ingest -- --fork loneoceans  # layout-only sets from scripts/forks/loneoceans.json (add-fork-layouts)
 *
 * --for-matching downloads and builds the release like a full ingest, gives layouts by identical
 * build or defaults match against the downloaded hex files, then drops the hex files and readmes.
 * The release is listed in layout-releases.json, never in releases.json, so neither page nor
 * widget offers it for flashing; the page uses its layouts to match lights by default values.
 * A later full ingest of the same tag moves it to releases.json and keeps its layouts (no layout
 * build; run --layouts-only afterwards to rebuild them).
 *
 * The layout step (add-eeprom-editor) builds the release in Docker (scripts/layout/); its
 * clone and DFPs are cached in --layout-cache (default .cache/layout). A failing layout step
 * leaves entries without layouts and does not fail the ingest.
 *
 * --fork builds layouts from a fork of Anduril: the source definition in scripts/forks/<id>.json
 * pins the fork's published hex files by SHA-256; each is built at the commit its version string
 * names (or the build commit pinned for it) and checked against that hex. One layout-only set per
 * commit (`<id>-<commit>`) is listed in layout-releases.json. Nothing happens when the sets were
 * made from the same definition (--force rebuilds them).
 *
 * A full ingest also adds the release's hex fingerprints to fingerprints.json (add-defaults-match
 * D8; `npm run fingerprints` rebuilds that file from all upstream releases).
 *
 * Writes `changed=true|false` and `tag=<tag>` to $GITHUB_OUTPUT when set.
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { join } from 'node:path';
import { IngestError, UPSTREAM_REPO, ingestForMatching, ingestZip, readIndex, readLayoutIndex } from './ingest-lib';
import { forkReport, ingestFork, parseForkSource } from './fork-lib';
import { COMBINED_FILE, DockerLayoutBuilder, addCombinedLayout, addLayouts, layoutReport } from './layout-build';

interface GhRelease {
  tag_name: string;
  assets: { name: string; browser_download_url: string }[];
}

const { values } = parseArgs({
  options: {
    tag: { type: 'string' },
    zip: { type: 'string' },
    out: { type: 'string', default: 'public' },
    force: { type: 'boolean', default: false },
    'layouts-only': { type: 'boolean', default: false },
    'no-layouts': { type: 'boolean', default: false },
    'combined-only': { type: 'boolean', default: false },
    'for-matching': { type: 'boolean', default: false },
    fork: { type: 'string' },
    'layout-cache': { type: 'string', default: '.cache/layout' },
  },
});

function output(key: string, value: string): void {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
}

async function gh<T>(path: string): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'User-Agent': 'anduril-webflasher-ingest' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com${path}`, { headers });
  if (!res.ok) throw new IngestError(`GitHub API ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function layouts(releaseDir: string): Promise<void> {
  console.log('Building EEPROM layouts ...');
  const s = await addLayouts(releaseDir, new DockerLayoutBuilder(values['layout-cache']!));
  for (const line of layoutReport(s)) console.log(line);
}

async function fork(id: string, outDir: string): Promise<void> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new IngestError(`Unsafe fork id: ${id}`);
  const sourcePath = `scripts/forks/${id}.json`;
  if (!existsSync(sourcePath)) throw new IngestError(`No fork source ${sourcePath}`);
  const bytes = readFileSync(sourcePath);
  const src = parseForkSource(bytes.toString('utf8'), sourcePath);
  if (src.id !== id) throw new IngestError(`${sourcePath}: id is "${src.id}", not "${id}"`);
  const r = await ingestFork(src, {
    outDir, sourcePath, sourceSha256: createHash('sha256').update(bytes).digest('hex'), force: values.force,
    builder: new DockerLayoutBuilder(values['layout-cache']!),
    async fetchHex(url) {
      console.log(`Downloading ${url} ...`);
      const res = await fetch(url, { headers: { 'User-Agent': 'anduril-webflasher-ingest' } });
      if (!res.ok) throw new IngestError(`Download of ${url} failed: HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  });
  for (const line of forkReport(src, r)) console.log(line);
  output('changed', String(r.changed));
}

async function main(): Promise<void> {
  const outDir = values.out!;
  let tag = values.tag;

  if (values.fork !== undefined) {
    if (tag || values.zip) throw new IngestError('--fork takes no --tag or --zip');
    await fork(values.fork, outDir);
    return;
  }

  if (values['combined-only']) {
    if (!tag) throw new IngestError('--combined-only needs --tag');
    if (!readIndex(outDir).releases.some((r) => r.tag === tag)) throw new IngestError(`Release ${tag} is not ingested`);
    const n = addCombinedLayout(join(outDir, 'releases', tag));
    console.log(n ? `Combined settings layout: ${COMBINED_FILE} over ${n} layouts` : 'No layouts; no combined settings layout');
    output('changed', 'true');
    output('tag', tag);
    return;
  }
  if (values['layouts-only']) {
    if (!tag) throw new IngestError('--layouts-only needs --tag');
    if (!readIndex(outDir).releases.some((r) => r.tag === tag)) throw new IngestError(`Release ${tag} is not ingested`);
    await layouts(join(outDir, 'releases', tag));
    output('changed', 'true');
    output('tag', tag);
    return;
  }
  let zip: Uint8Array;
  let zipName: string;

  if (values.zip) {
    if (!tag) throw new IngestError('--zip needs --tag');
    zip = new Uint8Array(readFileSync(values.zip));
    zipName = basename(values.zip);
  } else {
    const rel = await gh<GhRelease>(
      tag ? `/repos/${UPSTREAM_REPO}/releases/tags/${encodeURIComponent(tag)}` : `/repos/${UPSTREAM_REPO}/releases/latest`,
    );
    tag = rel.tag_name;
    const present = values['for-matching'] ? readLayoutIndex(outDir) : readIndex(outDir);
    if (!values.force && present.releases.some((r) => r.tag === tag)) {
      console.log(`Release ${tag} is already ingested; nothing to do.`);
      output('changed', 'false');
      output('tag', tag);
      return;
    }
    const asset = rel.assets.find((a) => /^anduril\..+\.zip$/.test(a.name));
    if (!asset) throw new IngestError(`Release ${tag} has no anduril.*.zip asset (assets: ${rel.assets.map((a) => a.name).join(', ') || 'none'})`);
    console.log(`Downloading ${asset.name} ...`);
    const res = await fetch(asset.browser_download_url, { headers: { 'User-Agent': 'anduril-webflasher-ingest' } });
    if (!res.ok) throw new IngestError(`Download of ${asset.name} failed: HTTP ${res.status}`);
    zip = new Uint8Array(await res.arrayBuffer());
    zipName = asset.name;
  }

  if (values['for-matching']) {
    if (!tag) throw new IngestError('--for-matching needs --tag');
    console.log('Building EEPROM layouts (layout-only release) ...');
    const { manifest, releaseDir, summary } = await ingestForMatching(zip, { tag, zipName, outDir },
      (dir) => addLayouts(dir, new DockerLayoutBuilder(values['layout-cache']!)));
    console.log(`Ingested ${tag} as a layout-only release into ${releaseDir} (no hex files; listed in layout-releases.json)`);
    console.log(`  entries: ${manifest.entries.length}`);
    for (const line of layoutReport(summary)) console.log(line);
    output('changed', 'true');
    output('tag', tag);
    return;
  }

  const { manifest, releaseDir, promoted } = await ingestZip(zip, { tag: tag!, zipName, outDir });
  const verified = manifest.entries.filter((e) => e.verified).length;
  console.log(`Ingested ${tag} into ${releaseDir}`);
  console.log(`  hex entries:        ${manifest.entries.length} (${verified} verified)`);
  console.log(`  models without hex: ${manifest.modelsWithoutHex.map((m) => m.name).join(', ') || '-'}`);
  console.log(`  hex without model:  ${manifest.hexWithoutModel.map((h) => h.file).join(', ') || '-'}`);
  for (const e of manifest.entries.filter((x) => !x.verified)) {
    console.warn(`  WARNING: ${e.file}: embedded model ${e.embeddedModelNumber ?? 'none'} != MODELS ${e.modelNumber}`);
  }
  if (promoted) console.log('  was a layout-only release: layouts kept (rebuild with --layouts-only)');
  else if (!values['no-layouts']) await layouts(releaseDir);
  output('changed', 'true');
  output('tag', tag!);
}

main().catch((e: unknown) => {
  console.error(e instanceof IngestError ? `Ingest failed: ${e.message}` : e);
  process.exit(1);
});
