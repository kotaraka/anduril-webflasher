# Proposal

## Why

Lights on loneoceans' Lume drivers (FireflyLite, Hank) report no version string we recognise.
Kotarak (kotaraka, the integrator of the `<anduril-light>` widget in their EEPROM editor)
reported on 2026-12-13 that the widget "fails to recognize" these lights.

The cause: `bin/version-string.sh` writes `0.<git hash>` instead of a date when `git describe`
finds no release tag. loneoceans' fork (`github.com/loneoceans/anduril`) has no tags and no GitHub
releases, so every build from it stores `MODEL.0.<hash>`. All 15 hex files on loneoceans.com/labs/lume
(checked 2026-12-13, including files from 2024-01) have this form: `0461.0.7b19a51` for the Lume X1
on attiny1616, `0200.0.584d524` for the Lume N1. The factory firmware of the FireflyLite X4 Stellar
(2024-09-07, commit `14be873`) presumably has it too. A ToyKeeper checkout without tags (a
shallow CI clone) produces the same form.

Our widget finds no version string for such a light. `read()` reports neither model nor build,
the match by default values is never tried, and `writeEeprom()` rejects a `madeFor.build` that
is not a date. Kotarak worked around this in their fork of this repository (commit `75605ea`,
2026-12-13) and pins the widget to it. We take that commit over and finish what it leaves open.

A related gap in the same code: `version-string.sh` appends `+N` (commits since the tag) and `#1`
(dirty tree) independently. We only accept both together, so `0461.2023-12-03+158`, which
loneoceans builds made in a checkout with ToyKeeper's tags carry, is cut to `0461.2023-12-03` and
taken for a release build.

## What Changes

- **Commit form of the version string.** `<model>.0.<hash>` (lowercase hex, 7 to 40 characters)
  is recognised. Its model counts as identified, and its build is `0.<hash>`, the part after the
  model's dot as stored. It has no build date. Taken over from Kotarak's commit `75605ea`, with
  them as author.
- **Development suffix in every form `version-string.sh` writes:** `+N`, `#N` and `+N#N`.
- **Build age unknown.** A commit build cannot be compared with a release date. The page states
  that, names the commit and the release, and offers the matching hex. It does not call the light
  "up to date" (Kotarak's commit does, which is right for their editor but wrong for our wizard).
- **Display.** The build readout of a commit build shows what the light's Version Check blinks:
  `0`, then the hash, where `a`–`f` buzz.
- **Widget API.** `read()` reports `build: "0.<hash>"`. `write()` and `writeEeprom()` accept
  `madeFor.build` as a date or as `0.<hash>`. The version check compares the build exactly. The
  match by default values takes the newest release when the build has no date. Additive within
  `widget/v1`: hosts that only handle dates see a new string where they used to get `null`.
- **Fixtures** from real loneoceans hex files: one per MCU, in the commit form.
- **Not in scope:** loneoceans as a catalog source with hex files (updating a light to his builds).
  Hosts can already add his layouts as layout-only releases, as Kotarak does.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `firmware-identification`: version string forms (commit form, every development suffix), and
  the comparison with the release when the build has no date.
- `embeddable-widget`: `build` as a date or `0.<hash>` in `read()`, `write()`, `writeEeprom()`
  and the version check.
- `appearance`: the display's build readout and build row for a commit build.
- `eeprom-editing`: the match by default values picks the newest release when the build has no
  date.

## Impact

- `src/lib/version.ts`, `src/lib/build-match.ts`, `src/workflow/identify.ts`,
  `src/core/session.ts` (`MADE_FOR_BUILD`, version check, texts that split `embeddedVersion` at
  the first dot), `src/ui/blink.ts`, `src/ui/panel.ts`, `src/ui/wizard-view.ts`,
  `src/widget/view.ts`.
- Tests: `tests/version.test.ts`, `tests/build-match.test.ts`, the identify/wizard tests,
  `tests/session-write-eeprom.test.ts`; new fixtures under `tests/fixtures/`.
- Docs: `docs/widget.md` (`build`, `madeFor`), `docs/hardware-log.md` (the 2026-12-07 X4 entry
  attributes `0461.2026-10-26` to loneoceans' site; his files carry the commit form).
- Kotarak can return to pinning an upstream commit once this is merged.
