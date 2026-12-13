# Tasks

## 1. Take over Kotarak's commit (D1)

- [x] 1.1 Fetch `github.com/kotaraka/anduril-webflasher` and `git cherry-pick -x 75605ea` onto a `claude/feature-commit-version-string` branch off `claude/main`. Verify `git log -1 --format='%an %s'` names Kotarak's author, resolve any conflict inside that commit, and `npm test` passes.

## 2. Version string forms (D5, D8)

- [x] 2.1 Add `tests/fixtures/loneoceans/` with the three hex files from design D8 and a `SOURCE.md` (URL, download date 2026-12-13, GPL-3.0). Verify their SHA-256 sums are recorded in `SOURCE.md`.
- [x] 2.2 Test `extractVersion()` on the three fixtures: exactly one candidate each, `0461.0.7b19a51` / `0462.0.7b19a51` / `0445.0.fb58c40` with `commit` set and no other candidate. Re-run the existing release-fixture tests to confirm `COMMIT_RE` adds no candidates there. Verify with `npx vitest run tests/version.test.ts`.
- [x] 2.3 Test and implement the development suffix forms `+N`, `#N` and `+N#N` in `VERSION_RE` and `parseVersionString()`: `raw` keeps the suffix, `isDevBuild` is set, and `0461.2023-12-03+158` is no longer cut. Add scenarios for a too-short hash (`0461.0.7b19a`) and a hash followed by a letter. Verify with `npx vitest run tests/version.test.ts`.

## 3. Identification and matching (D3, D2)

- [x] 3.1 Add `'age-unknown'` to `Identification.status` and return it from `identify()` for a commit build with a hex in the release, replacing the cherry-picked `up-to-date`. Verify with an identify test for `0461.0.14be873` against a release with 0461.
- [x] 3.2 Show `age-unknown` in the wizard: the build row has an unlit lamp with "commit <hash>, age unknown · <release> available", the flash key reads `flash <release>`, and the installed-build sentence names the commit instead of "build 0.<hash>". Verify with `tests/wizard-view.test.ts` cases.
- [x] 3.3 Test `matchBuild()` on the 0461 loneoceans fixture against the r2026-12-11 catalog: no identical match, and the defaults result (matched or `no-match`) is recorded in the test as observed, with a comment. Keep Kotarak's newest-release test for agreeing layouts. Verify with `npx vitest run tests/build-match.test.ts`.
- [x] 3.4 Audit every reader of `VersionInfo.buildDate` / `parseVersionString().buildDate` listed in design D2. Guard date-only uses with `isDateBuild()` and leave text-only uses. Verify by `grep -rn buildDate src` with each hit noted as guarded or text-only in the commit message.

## 4. Widget API (D4, D7)

- [x] 4.1 Accept `madeFor.build` as `YYYY-MM-DD` or `0.<hash>` (7 to 40 lowercase hex) in `writeEeprom()` and `write()`, and reject a bare hash with `invalid-options` naming the build. Verify with `tests/session-write-eeprom.test.ts` cases for both and for the bare hash.
- [x] 4.2 Test `versionCheck()` and `require.build` with commit builds: `0461 0.7b19a51` against `0461.0.7b19a51` gives `match`, and against `0461.0.14be873` gives `mismatch` (strict) or `differs` (warn) with both builds named. Verify with `npx vitest run tests/session-write-eeprom.test.ts`.
- [x] 4.3 Take the build after the first dot of `embeddedVersion` in the two refusal texts (`session.ts` near 386 and 560) through one helper. Verify with a test whose refusal text contains `0.7b19a51`.
- [x] 4.4 Test that `read()` resolves `build: '0.7b19a51'` and model `0461` for a fake light with the 0461 fixture as flash. Verify with `npx vitest run tests/widget.test.ts`.
- [x] 4.5 Update `docs/widget.md`: `build` is a date or `0.<hash>` (with the loneoceans example), the `madeFor.build` forms and the bare-hash rejection, and the version check comparing exactly. Verify that the examples in the doc use values the tests accept.

## 5. Display (D6)

- [x] 5.1 Add a build readout to `blink.ts` that renders a date as before and `0.<hash>` as Version Check cells: 0 as the bar, digits as dots, `a`–`f` as the amber zigzag buzz mark in the same cell width, accessible name "build commit <hash>". Use it in `panel.ts` and the widget view instead of the cherry-picked text fallback. Verify with a panel test for `0.7b19a51` (cell sequence and accessible name), and with screenshots of the panel in both themes under `docs/screenshots/`.
- [x] 5.2 Add a fake light with the 0461 loneoceans fixture as flash to the dev fakes (`?fake=…`). Verify by loading the main page and `examples/widget.html` with it: model 0461, commit readout, "age unknown" build row.

## 6. Hardware and docs

- [x] 6.1 Correct the 2026-12-07 X4 entry in `docs/hardware-log.md`: `0461.2026-10-26` was not from loneoceans' site, whose files all carry the commit form (note the 15 checked files). Verify that the entry no longer claims the site as the source.
- [x] 6.2 Hardware test on the Stellar X4 (Lume X1 Rev A3, attiny1616): back up, restore `anduril.fireflies-lume-x1-40w-2026-02-18.hex` renamed to the backup scheme (D9), then read it again. Check that the panel shows 0461 and the commit readout, the build row says "age unknown", `writeEeprom()` with `madeFor 0461 0.7b19a51` writes and verifies on `examples/widget.html`, and Version Check on the light blinks what the panel shows. Then flash r2026-12-11 back. Verify with a new entry in `docs/hardware-log.md`.

## Workflow follow-up

- Tell Kotarak which commit to pin once merged, together with the update on the `layoutMode` question (enforce / advise / skip).
- Archive the change after review.
