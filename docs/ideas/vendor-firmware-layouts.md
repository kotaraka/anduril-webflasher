# Idea: settings layouts for vendor firmware and older releases

Status: explored 2026-12-12 (`/gsd-explore`), spike done the same day (see below). Implemented
and archived as [add-defaults-match](../../openspec/changes/archive/2026-12-12-add-defaults-match/)
(2026-12-12). Builds on [eeprom-editor](eeprom-editor.md). Fork sources (below) added by
[add-fork-layouts](../../openspec/changes/add-fork-layouts/) (2026-12-13).

## Question
How do we ingest for the settings editor beyond the current releases? Ingest all 43 upstream
releases completely, or only the EEPROM side and the interesting old ones?

## Decisions (maintainer, 2026-12-12)
- **Purpose of old releases: recognise and edit, not flash.** An old release is not offered as a
  flash target unless a reason turns up (none known). The editor needs a fingerprint of the
  flash, the version string and the layout per entry. Hex files, readmes and the release
  dropdown are not needed for that.
- **No blanket ingest of all releases.** Which lights run which firmware is unknown. Most lights
  probably ship with vendor builds, which match no release at all.
- **Vendor firmware via GitHub issues.** An unknown light stays read-only and offers an issue
  (model number, version string, MCU, raw EEPROM, as already planned in phase 1). The issue is
  analysed and, where possible, a layout is added for that firmware.
- **Second evidence level "defaults match" may write, with an experimental notice** (like ISP
  writes). The byte-identical build stays the first level and writes as today.
- Value ranges of the semantics table (for example a field that only takes 0 to 6) are an extra
  plausibility check on the EEPROM read, not the main criterion.

### Why model and version are not enough
- The fields of `Config` are switched by build `#define`s. A vendor build with other options has
  other offsets under the same model number.
- `MODEL.DATE` in vendor builds is a build date, not a commit, and says nothing about vendor
  patches.
- Value ranges catch little: most fields are `uint8_t` levels 0 to 255, so a layout shifted by
  one byte rarely fails them, and a light whose settings were never saved has no EEPROM to check.

## Defaults match
The `cfg` initializer (all default bytes, exactly `sizeof(Config)` long) sits once in the flash
(see the phase 1 spike in [eeprom-editor](eeprom-editor.md)). For a firmware whose source is
not known exactly:

1. Pick a candidate commit (release tag, or for vendor firmware the commit nearest to `DATE`
   in the version string) and build the model there.
2. Look for the build's default bytes in the firmware's flash. Exactly one hit: struct size and
   the default of every field agree with the build, so the build's layout applies.
3. No hit: the struct (or its defaults) differs; try another commit or leave the firmware
   without a layout.

This checks the struct itself, needs no saved EEPROM and no hand-written ranges, and does not
depend on the compiler: layout and defaults are the same under any avr-gcc.

## Spike (2026-12-12)
Throwaway scripts (not committed) over the ingested layouts and fresh builds in the existing
layout container (`anduril-layout`, `scripts/layout/build-in-container.sh`).

| Test | Result |
|---|---|
| Same default bytes with different structs, all 245 ingested layouts | 0 (106 distinct default strings, each with one struct) |
| Defaults of model A found in the flash of model B, r2026-12-11 and r2026-10-26 | 17,144 pairs, 168 hits, all with an identical struct; 0 false positives |
| r2026-09-12: the 26 entries without a layout (published hex built from the unpublished commit `r2026-09-12-1-g66a469d`), built at the tag | 26 of 26: defaults found exactly once |
| r2025-07-07 built at its tag | 0 of 77 byte-identical (over 7,000 differing bytes each, other toolchain); defaults found in 39 of 39 builds that gave a layout |
| r2025-07-07 hexes against a build of `979a582` (two months earlier; `Config` gained `button_led_low/high_ramp_level` in between) | 12 correctly rejected (defaults not found), 27 correctly matched (struct unchanged for them) |

Consequences:
- **Byte-identical works only for current releases.** From r2025-07-07 back, our container does
  not reproduce the published hex. Ingesting old releases under today's rule would give no
  layouts.
- **Defaults match covers them,** and it is the same situation as vendor firmware: a guessed
  commit, checked against the flash. A struct change between guess and firmware is caught.
- **Extractor gap:** for 38 of the 77 r2025-07-07 builds `extract.py` gives no layout ("build
  fact channelModes not found, needed by field channel_mode"). The older source has no
  `enum channel_modes_e` under that name; the extractor needs to learn the older form.

Not checked:
- Real vendor firmware (no dump at hand; the D4v2 from the USBasp check may still be in the
  maintainer's browser backup library).
- Wear-levelling builds (marker at `EEPROM_SIZE/2`, as on that D4v2), which phase 1 gives no
  layout.
- Releases before r2025-07-07 (r2018 to r2023 were uploaded on 2023-12-02 after the move to git).

## Open for the change
- A fingerprint index of all 43 releases (hash and version string per hex, no build) so triage
  sees at once whether a dump is a known release or vendor firmware.
- Where vendor layouts live in the catalog (per issue, keyed by flash hash) and how the page
  shows the evidence level.
- Commit choice for vendor firmware from `DATE`, and how many candidates to try.

## Hardware check (2026-12-12, add-defaults-match 7.2)

Reported by the maintainer:
- An Emisar D4v2 (attiny1634, USBasp) was flashed with the upstream hex
  `anduril.r2025-07-07.hank-emisar-d4v2.hex` by avrdude, outside the page. Its EEPROM held no
  saved settings afterwards.
- The page (local dev instance) matched it by default values: "Firmware 0113 hank-emisar-d4v2
  from release r2025-07-07", with "No settings have been saved on this light yet", the notice
  "matched by default values, not by an identical build", and the attiny1634 experimental notice.
- Favourites applied as edits: "Interface: full UI" changed; the two aux favourites ("Aux LEDs
  while off", "Aux LEDs in lockout") were left out as not available on this build (r2025-07-07
  names those fields `rgb_led_off_mode` / `rgb_led_lockout_mode`, the favourites were stored
  under the later names `auxrgb_off_mode` / `auxrgb_lockout_mode`).
- The write succeeded, and the light then started in the advanced UI.

Not checked on hardware: a light matched by defaults with settings saved by the light itself
(marker present, range check), and factory firmware.

## Fork sources (add-fork-layouts, 2026-12-13)

The per-issue mechanism for firmware from a fork of Anduril whose source is public. A light that
runs such a build reports a commit-form version string (`0461.0.7b19a51`): its builder had no
release tags. If the fork's commits are public, building them gives the layout and defaults of
exactly that firmware, and the defaults match recognises the light.

A fork source is a checked-in definition, `scripts/forks/<id>.json`:

- `id` (`loneoceans`: directory prefix and clone key), `name` (`loneoceans/anduril`, what the page
  shows), `repository` (git URL), `page` (where the hex files are published), `downloaded`;
- `hex`: the published hex files, each `{ url, sha256 }`, pinned when downloaded. Optionally
  `buildCommit` with a `reason`: the commit to build when the hex was built from an uncommitted
  tree (`git describe --always` marks no dirty tree, so the version string names the parent).

Ingest takes model number and commit from each hex's version string, the target name and MCU from
the fork's `MODELS` at that commit, builds the fork (or the pinned commit) in the layout container
from a tag-free clone, and keeps a layout when the build's defaults occur exactly once in the hex.
One layout-only set per commit (`public/releases/<id>-<commit>/`) is listed in
`layout-releases.json`, without release date, never offered for flashing. The page names a match
"loneoceans/anduril, commit 7b19a51".

**Adding a fork, or new builds of one** (when an issue gives a reason):

1. Download the hex files; for each, read its version string (commit form required) and note the
   SHA-256 (`sha256sum`).
2. Add or extend `scripts/forks/<id>.json`.
3. Run `npm run ingest -- --fork <id>`. The report lists each hex with its evidence, or why it
   got no layout. A hex reported "build differs, defaults not found" may have been built from an
   uncommitted tree: compare the defaults with the build (`extract.py` output) and look at the
   fork's next commit; if a build there matches, pin it as `buildCommit` with the reason.
4. Review the report's "fields without meaning" section, and commit the definition with
   `public/layout-releases.json` and `public/releases/<id>-*/`.

Running it again with an unchanged definition does nothing; `--force` rebuilds. Removing a hex
whose commit then has no hex left drops that set.

loneoceans (15 hex files from loneoceans.com/labs/lume, 2026-12-13): 15 of 15 matched by
defaults. Six were built from uncommitted trees and are pinned: the five `7b19a51` builds to
`e1917f5`, the e12c `fb58c40` build to `721ca98` (see the change's design, spike results).
