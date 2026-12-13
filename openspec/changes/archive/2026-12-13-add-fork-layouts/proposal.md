# Proposal

## Why

Lights running loneoceans' Lume firmware (FireflyLite and Hank lights with Lume1, Lume10, Lume X1,
Lume X1-C and Lume N1 drivers) are identified by model number and commit since
add-commit-version-string, but their settings cannot be edited: no layout in the catalog matches.

An explore session on 2026-12-13 ran all 15 hex files from loneoceans.com/labs/lume through the
page's own matcher (`extractVersion`, `matchBuild`, `matchFingerprints`) against the catalog:

| Step | Result |
|------|--------|
| Version string (`MODEL.0.<hash>`) | 15 of 15 |
| Model number in the catalog | 12 of 15 (0443, 0444, 0445 are fork-only numbers) |
| Identical catalog build / fingerprint | 0 of 15 (expected) |
| Defaults of a catalog layout found once | **0 of 15** |

The reason is the struct, not the toolchain. His 2026 builds carry a 45-byte `cfg` initializer of
the r2025-07-07 shape (33 to 35 of 36 non-ramp bytes agree) with his own ramp defaults (for
example floors 7,7,11 and ceilings 124,124,112 on the Lume X1). The catalog's layouts for the same
model numbers (r2026-x) have 65 or 69 bytes. Using them would put every field at the wrong offset;
refusing them is correct. The two 2024 builds have an older struct still.

All five commits his hex files name (`7b19a51`, `e1917f5`, `584d524`, `721ca98`, `fb58c40`) are
public in `github.com/loneoceans/anduril`. Building his source at those commits gives the layout
and defaults of exactly the firmware on these lights, which the existing defaults match can then
find. This follows the 2026-12-12 decision for vendor firmware: layouts for recognising and
editing, added per source when there is a reason, never as flash targets.

## What Changes

- **Fork sources for layouts.** Ingest can build layouts from a fork of Anduril: a named
  repository, the commits named by the version strings of its published hex files, and those hex
  files as the reference that the layouts' evidence is checked against. loneoceans/anduril is the
  only fork source configured; the mechanism does not hard-code it. A hex built from uncommitted
  changes pins the commit to build, with a reason; six of loneoceans' 15 need it.
- **The fork's hex files are input, not catalog content.** They are pinned by URL and SHA-256 in a
  checked-in source definition, downloaded during ingest, and not stored or offered by the page,
  as with layout-only releases.
- **Fork entries in `layout-releases.json`.** One layout-only entry set per fork commit, with the
  fork's own `MODELS` names (`fireflies-lume-x1-40w`, not upstream's `fireflies-lume-x1-attiny1616`)
  and no release date. The matcher already reads layout-only releases by model number and MCU and
  picks the newest when the build has no date.
- **Naming a fork match.** When a light is matched with a fork layout, the page names the fork and
  commit (for example "loneoceans/anduril, commit 584d524") where it names a release tag today.
- **Layout container takes the repository** as a parameter instead of the fixed ToyKeeper URL.
- **Not in scope:**
  - Fork hex files as flash or download targets, or "update" offers to fork builds.
  - Fork hex files in the fingerprint index (once a fork layout matches, the build is known).
  - Wording of the upstream update offer to a light that runs a fork build ("r2026-12-11
    available" replaces his ramps and struct, not only the date). Raised in the same session; a
    separate change if wanted.
  - Discovering fork commits or hex files automatically (scraping his page, polling his repo).

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `firmware-catalog`: a new requirement for layouts from a fork source (source definition, pinned
  hex files as reference, commit per version string, same evidence rule as releases, layout-only
  and never a flash target); fork entries carry the fork's names and no release date.
- `eeprom-editing`: a match by defaults with a fork layout names the fork and commit instead of a
  release.

## Impact

- `scripts/layout/build-in-container.sh`, `scripts/layout-build.ts`: repository parameter, fork
  clone in the cache next to upstream's.
- `scripts/ingest.ts`, `scripts/ingest-lib.ts`: a fork ingest path (source definition in, layout-only
  manifest out), sharing the layout step and evidence rule with `--for-matching`.
- New checked-in source definition for loneoceans (repository, `MODELS` from the fork at the commit,
  hex URLs with SHA-256, optional build commit per hex).
- `public/layout-releases.json` and `public/releases/<fork id>/`: up to five new layout-only sets
  (12 to 15 layouts).
- `src/lib/manifest.ts`, `src/lib/build-match.ts`: a layout-only manifest without a release date and
  with a fork source. `nearest()` already handles a missing date.
- Page and widget text where a defaults match names its release (wizard build row, panel,
  `<anduril-light>` `read()` result).
- Tests: the three loneoceans fixtures in `tests/fixtures/loneoceans` become positive matches.
- Hardware: the Stellar X4 (attiny1616) restored with `lume-x1-40w`, as in the hardware log of
  2026-12-13. A Lume X1 on avr32dd20 if one is at hand.
