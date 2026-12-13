# Design

## Context

Layouts come from building Anduril in the `scripts/layout/` container (`build-in-container.sh`,
`extract.py`) and checking the build against a published hex: byte-identical gives evidence
"identical build", the build's default bytes found exactly once give "defaults match"
(add-defaults-match). `--for-matching` writes such layouts for an upstream release as a
layout-only manifest listed in `layout-releases.json`; `matchByDefaults` reads those by model
number and MCU.

Everything around the build is upstream-shaped:

- the container clones `https://github.com/ToyKeeper/anduril.git` (fixed, line 19) and fetches its tags;
- ingest starts from a GitHub release: the `anduril.*.zip` gives `MODELS`, the hex files and the tag;
- a manifest is identified by `tag` and dated by `releaseDate`; page text names a match by
  `manifest.tag` (`machine.ts`, `widget/view.ts`).

A fork has none of that. loneoceans publishes hex files on his site, in no zip and with no tags; the
only link to source is the commit in each version string (`0281.0.7b19a51`). The 15 hex files name
five commits:

| Commit | Hex files (model) | MCU |
|--------|-------------------|-----|
| `7b19a51` | 0461, 0462, 0463, 0281, 0282 | attiny1616, avr32dd20 |
| `e1917f5` | 0451, 0452 | attiny1616 |
| `584d524` | 0453, 0200, 0201, 0283, 0284 | avr32dd20 |
| `721ca98` | 0443, 0444 | attiny1634 |
| `fb58c40` | 0445 | attiny85 |

The spike of 2026-12-12 (docs/ideas/vendor-firmware-layouts.md) found that layout and defaults do not
depend on the compiler, and that no r2025-07-07 build was byte-identical under our toolchain. So
"defaults match" is the expected evidence for fork builds, and writes carry the experimental
notice that this evidence already has.

### Spike results (task 1.1, 2026-12-13)

All 15 targets were built in `anduril-layout` from a `--no-tags` clone of `loneoceans/anduril`
(`/cache/src-loneoceans`, all local tags deleted). Every build has the commit-form version string
(`0281.0.7b19a51`, `0443.0.721ca98`, ...), `extract.py` gave a layout with facts (`rampSize`,
`channelModes`, `strobeModes`; e12c has no channel modes) for every one, and none is
byte-identical to his hex (expected, as for r2025-07-07).

| Built at | Targets (model) | Struct | Defaults in his hex |
|----------|-----------------|--------|---------------------|
| `e1917f5` | 0451, 0452 | 45 | once (45/45) |
| `584d524` | 0453, 0200, 0201, 0283, 0284 | 45 | once (45/45) |
| `721ca98` | 0443, 0444 | 43 | once (43/43) |
| `7b19a51` | 0461, 0462, 0463, 0281, 0282 | 45 | **none** (44/45: `post_off_voltage` 4, his hex 0) |
| `fb58c40` | 0445 | 27 | **none** (23/27: `ramp_floors`, `ramp_ceils` differ) |

The six misses are builds from an uncommitted tree: `git describe --always` gives the commit
form without a dirty mark. The next commit in his history is what he built:

| Version string commit | Built at | Result |
|-----------------------|----------|--------|
| `7b19a51` (2026-02-15) | `e1917f5` (2026-02-18, sets `DEFAULT_POST_OFF_VOLTAGE_SECONDS 0` in both Lume X1 drivers) | once (45/45) for all five |
| `fb58c40` (2024-01-20) | `721ca98` (2024-01-21, "improved fireflies-e12c ramp table") | once (27/27) |

So: 9 of 15 hex files get a layout by the rule "build at the version string's commit", 15 of 15
when the six dirty builds are built at the following commit. Both 2024 commits give layouts; there
is no struct `extract.py` cannot read.

## Goals / Non-Goals

**Goals:**
- One ingest path for any fork, driven by a checked-in source definition. loneoceans is the first.
- Reuse the layout step, its evidence rule, facts extraction and ingest report unchanged.
- Leave the matcher unchanged except for naming what it matched.

**Non-Goals:**
- Choosing a commit for a fork hex without a commit-form version string (for example a fork build
  made inside a tagged checkout). Such a hex is reported and skipped.
- A full-release (flashable) form of a fork.
- A CI job. Fork ingest is run by hand when an issue gives a reason.

## Decisions

### D1 Source definition, pinned hex files
A fork source is a JSON file under `scripts/forks/` (`loneoceans.json`): an id (`loneoceans`), the
repository URL, a human name (`loneoceans/anduril`), a page URL for the record, and the list of hex
files as `{ url, sha256, buildCommit?, reason? }`. `buildCommit` is a full or abbreviated hash;
`reason` is required with it (D2). Ingest downloads each file and stops on a checksum mismatch.

*Why pinned:* the evidence of a layout is "this build's defaults are in that hex". The hex must not
change silently between the ingest and an audit. *Alternative:* scrape his page for `hex/*.hex`
links. That adds files without review and breaks on any change of his HTML; rejected, consistent
with "per issue" ingest.

### D2 Commits from the hex, build commit pinned where needed
For each hex: the version string must be in commit form. The model number and the *version
commit* come from it. The build target name and MCU come from the fork's `MODELS` at the version
commit (read from the checked out tree in the container), never from the hex file name. The
*build commit* is the hex's `buildCommit` when the source pins one, else the version commit.
Hex files are grouped by version commit (one manifest each, D4); each distinct build commit is
built once with all its targets.

*Why:* the hex file names carry his own dates and suffixes (`-hwid0201-2026-10-22`), and names in
his trunk `MODELS` changed over time (0201 is `hank-lume-n1` on trunk, the file says `n1-24A`).
`MODELS` at the commit is what that build used.

*Why a pinned build commit:* the spike (Context) found six hex files built from an uncommitted
tree that his next commit holds. `git describe --always` gives the commit form without a dirty
mark, so the version string names the parent. The evidence rule still decides: a wrong pin gives
"defaults not found" and no layout, never a false layout. `reason` documents the pin for review.
*Alternative:* search the following commits automatically when the defaults are not found.
Rejected: it guesses, and the result is not reviewable in the source definition.

### D3 Repository as a container parameter, separate clone
`build-in-container.sh` takes the repository URL (`REPO`, default upstream) and keeps one clone
per repository in the cache (`/cache/src-<id>`). A fork clone never fetches upstream's tags.

*Why:* `version-string.sh` runs `git describe`. With upstream tags fetched into the fork clone, a
build of `7b19a51` would get a date-form version string. Its flash would then differ from his hex
in the version bytes, and an identical build would become impossible for a reason we caused. The
defaults would still match, but the record would be wrong. A build at a pinned build commit
(D2) carries that commit in its version string (`0461.0.e1917f5`), so it is never identical to
the hex; defaults match is its only evidence.

### D4 One layout-only manifest per fork commit
Ingest writes `public/releases/<id>-<commit>/manifest.json` (for example `loneoceans-584d524`) as
a `LayoutOnlyManifest` and lists it in `layout-releases.json`:

- `tag`: `loneoceans-584d524`, used as the directory and index key only; the version commit, which
  is what the light reports (`loneoceans-7b19a51` holds the five hex files built at `e1917f5`);
- `releaseDate`: null (the commit has no date we can trust; `nearest()` already takes the newest
  candidate for an undated build and sorts null last);
- `zip`, `zipSha256`: the source definition's path (`scripts/forks/loneoceans.json`) and the
  SHA-256 of that file (decided in task 3.2). The type stays as it is, the record says which
  definition the set was made from, and ingest does nothing when every set of the fork carries the
  current definition's SHA-256 (no download, no build; `--force` rebuilds). The page reads neither
  field;
- `source.release`: the fork's page; `source.tree`: `<repo>/tree/<full version commit>`; `source.license`:
  the fork's `LICENSE` at the commit (GPL-3.0, as upstream);
- new `fork: { id, name, commit }`, `commit` the version commit;
- each layout's `build.commit`: the commit actually built (`e1917f5` for the `7b19a51` set);
- entries as for layout-only releases: name, vendor, model number, MCU, embedded version, layout.

*Alternative:* one manifest per fork holding all five commits. Rejected: a manifest is "one source
tree", and the matcher, report and directory layout all assume that.

### D5 Naming a fork match
Where the page and widget name the release of a match (`release: m.manifest.tag` in
`machine.ts`, the "from release …" line in `widget/view.ts`, the settings view), a manifest with
`fork` is named "loneoceans/anduril, commit 584d524". One helper (`sourceLabel(manifest)`) gives
this text for both cases, so the two cannot drift. The panel's model row takes the fork entry's name and vendor when the settings match is from a fork
(found on hardware, task 5.1: it showed upstream's name from the identification by model number,
next to the fork's name in the settings section). Its build row is unchanged (out of scope).
`read()` gains no field: `name` and `evidence`
already say what a host needs; a host that wants the source can read the layout's own record.

### D6 Fork entries never reach the catalog view
Fork manifests are layout-only, so they inherit "not a flash target": not in the release
selection, not in the catalog, never offered for download or update. Nothing new is needed; a test
pins it for a fork manifest.

## Risks / Trade-offs

- [The 2024 commits (`721ca98`, `fb58c40`) predate r2025-07-07; `extract.py` may not read their
  facts] → The entry gets no layout and the report names the reason (existing rule). Spike task
  first, on one 2026 and one 2024 commit, before the pipeline work.
- [His `MODELS` at a commit lacks a hex's model number] → Report "no target for <model> at
  <commit>" and skip that hex.
- [A fork layout and an upstream layout of the same model both match one light with different
  structs] → The matcher already returns `ambiguous` and leaves the light read-only. The explore
  session showed upstream defaults absent from all 15 fork images; a test checks the reverse
  (fork defaults absent from the upstream r2026-12-11 hex of the same models).
- [A pinned build commit is a claim about his working tree] → The defaults check verifies it for
  each hex; `reason` says why it was pinned. A wrong pin leaves the hex without a layout.
- [He publishes new builds] → Lights with them stay read-only until someone adds the hex to the
  source definition and runs the ingest. This is the intended per-issue behaviour.
- [Layout files from fork source carry field names the page has no meaning for] → The existing
  "fields without meaning" report lists them; they do not block the layout.

## Migration Plan

Additive. Existing manifests and layouts are unchanged; the new manifest field is optional. Rollback
is removing the fork entries from `layout-releases.json` and their directories.

## Open Questions

None. (`zip`/`zipSha256`: decided in D4.)
