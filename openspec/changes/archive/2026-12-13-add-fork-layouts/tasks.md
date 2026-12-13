# Tasks

## 1. Spike: do fork builds give layouts? (D3, Risks)

- [x] 1.1 By hand, in the `anduril-layout` container with a separate clone of `loneoceans/anduril` and no upstream tags: build `hank-lume-x1` at `7b19a51` and `fireflies-lume1-2020` at `721ca98`, and run `extract.py` on both. Verify for each: the build's version string has the commit form, `extract.py` gives a layout (or the reason it cannot), and the build's defaults occur exactly once in the matching hex from `tests/fixtures/loneoceans` or the site. Record the results (evidence level, struct size, any facts `extract.py` could not read) in `design.md` under Context. If the 2024 commit gives no layout, note it in the proposal as a known gap before going on.

## 2. Container and source definition (D1, D3)

- [x] 2.1 Make the repository a parameter of `build-in-container.sh` and `DockerLayoutBuilder.build()` (default upstream), with one clone per repository in the cache and no upstream tag fetch for a fork. Verify by building `hank-lume-x1` at `7b19a51` through `DockerLayoutBuilder` and getting version string `0281.0.7b19a51`, and with an existing upstream `--layouts-only` run giving unchanged layouts (`git diff --stat public/` empty).
- [x] 2.2 Add `scripts/forks/loneoceans.json`: id, repository, name `loneoceans/anduril`, page URL, and the 15 hex files with URL and SHA-256 as downloaded on 2026-12-13. Pin `buildCommit` with a `reason` (spike, design Context): `e1917f5` for the five `7b19a51` hex files, `721ca98` for `anduril.fireflies-e12c-2024-01-20.hex`. Verify that the three SHA-256 sums shared with `tests/fixtures/loneoceans/SOURCE.md` agree.
- [x] 2.3 Add the source definition's type and parser (`scripts/fork-lib.ts` or in `ingest-lib.ts`) with tests for a missing field, a bad SHA-256 string, a duplicate URL, a `buildCommit` that is not a hash and a `buildCommit` without `reason`. Verify with `npx vitest run`.

## 3. Fork ingest (D2, D4)

- [x] 3.1 Implement the fork ingest path (`npm run ingest -- --fork loneoceans`) with a stubbed `LayoutBuilder` in tests: download and checksum check, version string → model and version commit, `MODELS` at the version commit → name and MCU, build commit (pinned or the version commit; one build per distinct build commit), grouping by version commit, layout `build.commit` = the commit built, one layout-only manifest per commit with `fork`, `releaseDate: null` and the fork's `source`, listed in `layout-releases.json`. Cover the spec scenarios "Version string without a commit", "Checksum differs", "Model not in the fork's MODELS", "Hex built from an uncommitted tree" and "Pinned build commit does not match". Verify with `npx vitest run tests/ingest*.test.ts`.
- [x] 3.2 Add `fork?: { id; name; commit }` to the layout-only manifest type and settle the `zip`/`zipSha256` question (design Open Questions). Record the choice in `design.md` D4. Verify with `npm run typecheck` and a manifest round-trip test.
- [x] 3.3 Run the real ingest for loneoceans. Verify: `public/layout-releases.json` lists the fork commits; the ingest report lists every one of the 15 hex files as a layout with its evidence, or as skipped with a reason (expected: 15 of 15 by defaults match); and the report's "fields without meaning" section is reviewed and noted in the commit message.

## 4. Matching and naming (D5, D6)

- [x] 4.1 Test `matchBuild()` on the three fixtures in `tests/fixtures/loneoceans` against the catalog with the fork sets: 0461 and 0462 are matched by defaults with the fork's layout and name, and 0445 is matched by defaults with the fork's `fireflies-e12c` layout. Replace the "recorded as observed" assertion from add-commit-version-string 3.3. Add the reverse check: upstream r2026-12-11 hex files of 0461, 0462 and 0281 still match their upstream layouts. Verify with `npx vitest run tests/build-match.test.ts`.
- [x] 4.2 Add one `sourceLabel(manifest)` helper ("release r2026-12-11" / "loneoceans/anduril, commit 7b19a51") and use it wherever a match names its release (`machine.ts` `release`, `widget/view.ts` "from release …", the settings view). Verify with wizard, settings-view and widget-view tests for a fork match, and `grep -rn "manifest.tag" src/ui src/widget src/workflow` showing only key or URL uses.
- [x] 4.3 Test that fork manifests never reach the release selection, the catalog view or an update offer. Verify with a catalog-model test that loads an index plus `layout-releases.json` holding a fork set.
- [x] 4.4 Point the 0461 loneoceans dev fake (`?fake=…`) at the new match. Verify by loading the main page and `examples/widget.html` with it: settings shown by name, experimental notice, "loneoceans/anduril, commit 7b19a51".
- [x] 4.5 Update `docs/widget.md`: `name` can be a fork's name, and a defaults match can come from a fork. Update `docs/ideas/vendor-firmware-layouts.md` with fork sources as the per-issue mechanism and how to add one. Verify that the command in the doc runs as written (`npm run ingest -- --fork loneoceans` with nothing new is a no-op).
- [x] 4.6 The panel's model row names the fork entry (name and vendor) when the settings match is from a fork, also for a fork-only model number not in the selected release. Verify with a wizard-view test for 0461 (upstream name replaced) and the dev fake `?fake=attiny1616&loneoceans`.

## 5. Hardware

- [x] 5.1 On the Stellar X4 (attiny1616): back up, restore `anduril.fireflies-lume-x1-40w-2026-02-18.hex` as in the hardware log of 2026-12-13, read it again. Check that the page matches it by defaults with `fireflies-lume-x1-40w` from "loneoceans/anduril, commit 7b19a51", shows the settings (defaults on the erased EEPROM), writes one changed ramp ceiling, and the light reflects it. Then flash r2026-12-11 back. Verify with a new entry in `docs/hardware-log.md`.
- [x] 5.2 If an avr32dd20 Lume light is at hand (DA1K with Lume X1), repeat 5.1 with `anduril.hank-lume-x1-2026-02-18.hex`. Otherwise note in the hardware log that the avr32dd20 fork path is checked by tests only.

## Workflow follow-up

- Archive the change after the hardware entries are in, and sync the specs.
- Update the memory note on vendor firmware layouts: fork sources exist, loneoceans is ingested.
