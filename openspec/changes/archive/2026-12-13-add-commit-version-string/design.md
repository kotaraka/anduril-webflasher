# Design

## Context

See proposal.md for the motivation.

`extractVersion()` (`src/lib/version.ts`) scans the flash as Latin-1 text for `VERSION_RE`
(`<model>.<YYYY-MM-DD>(+N#N)?`), and only when nothing is found for `LEGACY_RE`. The result
(`VersionInfo`: `raw`, `modelNumber`, `buildDate`, `devSuffix`, `isDevBuild`) feeds:

- `backup.versionString` (= `raw`) → `matchBuild()` step 1 (`entry.embeddedVersion === raw`,
  then byte equality) and step 2 (`parseVersionString()` → model number for the defaults search,
  `nearest()` by date among agreeing layouts);
- `identify()` → `status: 'update' | 'up-to-date'` by string comparison of `buildDate` with
  `manifest.releaseDate` → wizard build row (`wizard-view.ts:450`) and flash key text (`:538`);
- the panel (`blinkDate()` in `blink.ts`, `panel.ts:68/77`) and the widget view (`widget/view.ts`);
- the session's `LightFacts.build`, `versionCheck()` and the `isOwn` test (`session.ts:379`).

`writeEeprom()` validates `madeFor.build` with `MADE_FOR_BUILD = /^\d{4}-\d{2}-\d{2}$/`
(`session.ts:993`). `write()` resolves `madeFor` through `embeddedVersion === model.build`
(`session.ts:893`), which already works for any build text. Two refusal texts take the build as
`embeddedVersion?.split('.')[1]` (`session.ts:386`, `:560`), which gives `0` for
`0461.0.7b19a51`.

Kotarak's commit `75605ea` (kotaraka/anduril-webflasher, parent 3 commits behind our
`claude/main`) adds `COMMIT_RE`, `isDateBuild()`, `VersionInfo.commit`, sets `buildDate` to
`0.<hash>`, makes `nearest()` fall back to the newest release, makes `identify()` report
`up-to-date` for commit builds, and shows `commit <hash>` as text in `blinkDate()`. It touches
`version.ts`, `build-match.ts`, `identify.ts`, `blink.ts` and two test files, none of which the
3 newer commits on `claude/main` changed in the same places.

## Goals / Non-Goals

**Goals:**
- One model of "build" for the whole page and the widget API: the text after the model's dot,
  a date or `0.<hash>`.
- Kotarak's commit lands unchanged with their authorship; everything we change on top is a
  separate commit that can be reviewed against it.

**Non-Goals:**
- Resolving a commit to a date (GitHub API, a commit table in the catalog). The page works
  offline and the catalog does not know fork commits.
- Hex files from loneoceans in our catalog, or updating a light to his builds.
- Changing what `layoutMode` / `version` do; only the accepted `madeFor.build` grows.

## Decisions

### D1. Cherry-pick `75605ea` as it is, then follow-up commits

`git cherry-pick 75605ea` keeps Kotarak as author and the commit message as written. Our
changes go on top as separate commits. The alternatives were to ask for a PR, which waits on
Kotarak, or to rewrite it, which loses the attribution and gains nothing. If the pick conflicts,
the resolution stays inside that commit (`-x` records the source).

### D2. Keep `buildDate` holding `0.<hash>`; guard every date use

`VersionInfo.buildDate` stays a string that is a date or `0.<hash>`, with `commit` set for the
latter, and `isDateBuild()` decides. This matches the widget API (`read().build`), which hosts
already consume as `0.<hash>` (Kotarak's editor: `commitOf()`), and it keeps the cherry-pick
intact.

Every reader of `buildDate` is checked and either guarded or shown to be text-only:
`identify()`, `nearest()`, `blinkDate()`, `panel.ts`, `wizard-view.ts` (the installed-build
sentence and the build row), `widget/view.ts`, `session.ts` (`versionFacts`, `isOwn`,
`versionCheck`).

Alternative: rename to `build` with an optional `buildDate`, or use a discriminated union. That
is cleaner, but it touches about 15 sites right after a cherry-pick and changes nothing a user
or host sees. It is worth a later refactor if a third form appears.

### D3. A third identify status: `age-unknown`

`Identification.status` becomes `'update' | 'up-to-date' | 'age-unknown'`. A commit build with
a hex in the release gets `age-unknown`, which replaces Kotarak's `up-to-date`. That status
only suited a host that offers no update. The wizard shows it as an unlit lamp with
"commit <hash>, age unknown" and "<release> available" on the build row, and the flash key reads
`flash <release>` (not "again"). Treating it as `update` was rejected: an amber up arrow would
claim the release is newer, which we do not know. loneoceans' builds can carry newer driver
tuning than a ToyKeeper release.

### D4. Build comparison is exact; `0.` is required

`versionCheck()` and `require.build` compare the trimmed text exactly: `0.7b19a51` matches only
`0.7b19a51`. A host gets the light's build from `read()` and passes it back, so a prefix match
only matters for a host that guessed. It would also let `0.7b1` match several commits.
`MADE_FOR_BUILD` becomes `^(\d{4}-\d{2}-\d{2}|0\.[0-9a-f]{7,40})$`. A bare hash is rejected
with `invalid-options` because it is a likely host mistake, and saying so early is clearer than
a `mismatch` after connecting.

### D5. Development suffix: `+N`, `#N` and `+N#N`

`VERSION_RE` and `parseVersionString()` take `(\+\d+)?(#\d+)?` followed by a negative lookahead
for a digit. `raw` then includes the suffix, `devSuffix` is the matched suffix text, and
`isDevBuild` is true when either part is present. `raw` is what step 1 compares with
`embeddedVersion`. Upstream release entries have no suffix, so nothing that matched before stops
matching. A light with `+158` that used to be compared as a release build now gets "no
identical hex", which is the truth, and still has the defaults search.

### D6. Commit readout as the light blinks it

`blink.ts` gets a build readout that renders a date as today and `0.<hash>` as the light's
Version Check gives it. `0` and the hash's digits become dot cells (0 as the short bar), and
`a`–`f` become a buzz mark: a short zigzag in the same amber and the same cell width, so the
row stays countable. The separator after `0` is drawn like the date's dash. The element's
accessible name is "build commit <hash>". This replaces Kotarak's plain-text fallback in
`blinkDate()`. The appearance spec puts every Version Check readout on the display, and the
user compares it with what the light blinks.

### D7. Texts that cut `embeddedVersion`

The two refusal texts take the build as the text after the first dot
(`v.slice(v.indexOf('.') + 1)`), through one helper shared with `versionFacts()`.

### D8. Real fixtures from loneoceans' site

Three hex files from `loneoceans.com/labs/lume/hex/` (downloaded 2026-12-13) go to
`tests/fixtures/loneoceans/`:

- `anduril.fireflies-lume-x1-40w-2026-02-18.hex` (`0461.0.7b19a51`, attiny1616);
- `anduril.fireflies-lume-x1-avr32dd20-2026-02-18.hex` (`0462.0.7b19a51`);
- `anduril.fireflies-e12c-2024-01-20.hex` (`0445.0.fb58c40`, a 2024 build).

A `SOURCE.md` records the URL, the download date and the licence (GPL-3.0, as Anduril). The
fixtures replace nothing: Kotarak's synthetic tests stay.

### D9. Hardware test through "restore backup"

The page flashes only catalog hex files and backups. A loneoceans hex renamed to the backup
scheme (`lume-x1_attiny1616_20261213-120000_flash.hex`) goes through the restore path, which
checks the MCU from the name. That is enough to put `0461.0.7b19a51` on the X4 for the test.
Afterwards the X4 goes back to r2026-12-11 through the normal flow.

## Risks / Trade-offs

- [`COMMIT_RE` matches random bytes] → It needs a model-like prefix, `.0.`, at least 7 lowercase
  hex characters and no letter or digit on either side. A false hit alongside a real string
  shows as `ambiguous` (manual choice), not as a wrong model. The real fixtures and the existing
  release fixtures are tested to give exactly one candidate.
- [Hosts that treat `build` as a date] → Before, `build` was `null` for these lights, so the
  shape of a non-null value is new. `docs/widget.md` states both forms, and the only known host
  already handles it.
- [`buildDate` is a misleading name] → D2 accepts this and lists the guarded sites. A reader
  that slips through shows `0.<hash>` as text, which does not break anything.
- [The X4 hardware test flashes a non-release build] → It is the same firmware family loneoceans
  ships for this board (Rev A2/A3 → 0461). The backup taken before is restorable, and r2026-12-11
  goes back on afterwards.

## Migration Plan

Additive. Lights with dated strings behave as before. Kotarak moves their pin from `75605ea` to
the merge commit. No catalog or storage format changes.
