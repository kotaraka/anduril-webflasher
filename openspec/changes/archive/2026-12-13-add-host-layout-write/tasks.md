# Tasks

## 1. Byte-level pieces

- [x] 1.1 Add `readRawImage(input, eepromSize)` next to `src/lib/image-check.ts`: Intel HEX text or bytes into a sparse offset → byte map, `invalid-image` problems for unparsable input and for bytes at or beyond the EEPROM size (design D3); verify unit tests for a full HEX image, a partial HEX image, raw bytes, a too-large image and broken HEX
- [x] 1.2 Add `writeEepromBytes(prog, mcu, eeprom, image, onProgress)` to `src/core/settings-write.ts`: changed offsets grouped into runs within EEPROM pages, written from the highest offset to the lowest, whole EEPROM read back and compared, first differing offset returned (design D3); verify tests with `fake-programmer.ts` that the lowest offset is written last, untouched bytes keep their values, and a corrupted read-back names the offset

## 2. Session operation

- [x] 2.1 Factor the shared front of `write()` (argument checks, `ensureBackup()`, catalog retry) into a private helper without changing `write()`'s behaviour; verify `tests/session.test.ts` passes unchanged
- [x] 2.2 Add `Session.writeEeprom(opts)` with argument checks (`madeFor`, image type, `version` in `strict | warn` defaulting to `strict`, note text ≤ 500 characters) before connecting, and the version check with outcomes `match | missing | differs` (design D2); verify tests for each argument refusal (no chooser opened), strict match, strict differing build, strict missing version string, warn differing, warn missing
- [x] 2.3 Known branch (design D1): `writeCheck()` for defaults matches, `resolveBuild()` with fallback to the light's layout on `unknown-build`, `layoutsAgree()`, `checkImage()`, change confirmation, `writeConfirmed()`; verify tests for an out-of-range value in `warn` mode (rejected), `madeFor` unknown to the catalog (checked against the light's layout), disagreeing layouts (`mismatch`), and a verified write returning `layoutChecked: true` with changes and bytes
- [x] 2.4 Byte branch (design D3, D4): diff against the light's EEPROM, nothing-differs resolves without confirming, `confirming` phase with the `bytes` description (`madeFor`, `identified`, `versionCheck`, note, bytes), EEPROM re-read for `light-changed`, `writeEepromBytes()`, result of design D5, `verify` and `connection` errors; verify tests for an unknown build (`no-match`), a `no-layout` catalog build, a never-saved light with the marker written last, a changed light after the press, a read-back difference and a mid-write disconnect
- [x] 2.5 Check that `require`, `busy`, the `backup` event, the keep hook and `catalog` behave for `writeEeprom()` as for `write()`; verify one session test each

## 3. Widget

- [x] 3.1 Add `writeEeprom(opts)` to `src/widget/element.ts` through the same `start()` path as `write()` (adapter hint, gesture, `unsupported-browser`); verify element tests with the fake programmer and stubbed browser APIs
- [x] 3.2 Render the byte confirmation in `src/widget/view.ts`: warning line "layout not checked by the flasher; the page says this image is for {model} {build}", identification line, version-check line in `warn` mode, the note as text under "The page says:", count and offset ranges, "write"/"cancel" keys; and the version warning above the change list in the known branch (design D4); verify view tests for each line, that a note with markup is shown literally, and that a synthetic click on "write" writes nothing
- [x] 3.3 Result view after a verified byte write ("{n} bytes written and verified"); verify a view test

## 4. Example and documentation

- [x] 4.1 Extend `examples/widget.html` with a host-layout write: file input, model and build fields, note field, version mode choice, calling `writeEeprom()`; verify it works in the dev server with the fake light for a build without a layout
- [x] 4.2 Document `writeEeprom()` in `docs/widget.md`: parameters, version modes and why there is no mode without the check, when our own checks still run, the confirmation the user sees, result fields, which error codes it uses; verify every example in the section runs against the example page

## 6. Layout mode (strict | warn | off)

- [x] 6.1 Session: `layout` argument check (`strict | warn | off`, default `strict`, `invalid-image` otherwise) before connecting; `writeFront()` rejects with `catalog` only in `strict`; `off` sends every light to the byte branch; `warn` collects the known branch's failures (and an unreadable catalog) as warnings and takes the byte branch on any (design D7); `Identified` `known` variant, `layoutMode` and `warnings` in the byte confirmation, `layoutWarnings` in the result; verify session tests for an unknown layout mode, `off` on a known light, `off` and `warn` with the catalog offline, `warn` with an out-of-range value, `warn` with passing checks (changes by meaning), and `off` with a strict version mismatch
- [x] 6.2 View: the identification line for a known light written as bytes, the warning list in `warn`; verify view tests
- [x] 6.3 Example page (layout mode select), `docs/widget.md` (layout modes, what no mode relaxes, `layoutWarnings`, error table); verify the example with the fake light in `off` on a catalog build with a layout

## 7. Review follow-up (names and wording, design D4, D7)

- [x] 7.1 Session: rename the layout modes to `enforce | advise | skip` (default `enforce`) in `LayoutMode`, the argument check, `writeFront()`, `writeEeprom()` and messages; update the session tests; verify an unknown value (including the old `strict`, `warn`, `off`) still rejects with `invalid-image` naming it, and that `enforce` writes an unknown build as bytes
- [x] 7.2 View: the byte confirmation of design D4 (heading with the host name, attribution line, version line with the light's side only, one layout line per case, identification hint only for builds without a layout, note under "Note from {host}:", small-print offsets) with warning styling only on the version line and the `advise` failures; the host name from `location.hostname`, "this page" without one; attribution, version line and note in `writeEeprom()`'s by-meaning confirmation; verify view tests for the unknown build, `skip` on a known build, `advise` with failures, a differing version, the "this page" fallback, a note with markup, and that `write()`'s confirmation is unchanged
- [x] 7.3 Docs and example: `docs/widget.md` (mode names in the table and text, the confirmation as the user sees it, no `require` mode and why, `catalog` in `enforce` next to the default); `examples/widget.html` (option values and texts, the button renamed to "write with writeEeprom()"); verify every example in the section against the example page
- [x] 7.4 Re-check the example page with the fake light: `skip` and `advise` (an image with a value out of range) on a catalog build with a layout, and an unknown build through the layout-free catalog copy (`catalog` attribute)

## 8. Maintainer's reading of the layout modes (design D1, D4, D7, revised 2026-12-12)

- [x] 8.1 Session: default `advise`; `enforce` rejects a light that is not `matched` with `unknown-build` after the version check; `advise` adds "the flasher has no settings layout for this firmware" to the warnings of an unknown build; `skip` writes without warnings; verify session tests for `enforce` on an unknown build, the default being `advise`, `advise` on an unknown build (warning in the confirmation and in `layoutWarnings`), and `skip` without warnings
- [x] 8.2 View: `advise` on an unknown build shows the warning line and the identification hint; `skip` shows no layout line, only the neutral identification hint; verify view tests for each case, including that `skip` shows no warning and no line about the flasher's checks
- [x] 8.3 Docs and example: `docs/widget.md` (table with `enforce` rejecting unknown builds, default `advise`, the "no such mode" paragraph removed, the confirmation walkthrough, `unknown-build` and `catalog` in the error table); `examples/widget.html` (`advise` first and selected, option texts); verify every example in the section against the example page
- [x] 8.4 Re-check the example page with the fake light: `enforce` on the layout-free catalog copy (refused), `advise` on the same (warning and write), `skip` on a known build (identification only)

## 9. Review follow-up (design D6, D8, 2026-12-13)

- [x] 9.1 Session: option `layoutMode` (the option `layout` rejects pointing to it), error code `invalid-options` for unsupported options, options read once, `madeFor` a model number and a date; verify session tests for each refusal before connecting, the old option name and a getter read once
- [x] 9.2 Session: on a known build the checks run on the image laid over the light's EEPROM; bytes changed outside the settings block fail the checks (`invalid-image` in `enforce`, a warning in `advise`); verify session tests for a one-record Intel HEX on a known build (by meaning, no warning) and a byte after the block in both modes
- [x] 9.3 Texts: readable setting names in failures (`checkImage`), a layout difference without internal names, refusals ending with "Nothing was written", the firmware list instead of "catalog" in user texts; confirmation lines of design D8 (heading with the host on both variants, "these settings", version line, layout lines, no-note line, backup line by state); a cancel as a plain notice; verify session and view tests
- [x] 9.4 The write key of a confirmation arms after 0.7 s (`testHooks.armMs` in tests); verify a view test that an early trusted press writes nothing and a later one writes
- [x] 9.5 Docs and example: `docs/widget.md` (`layoutMode`, `invalid-options`, partial images in every mode, which mode to choose, the read-then-write flow, the confirmation walkthrough, what the checks protect against), `docs/testing-writeeeprom.md`, the example page (`layoutMode`, `detail` in failures), the widget module exporting the `writeEeprom()` types; verify the example page with the fake light
- [x] 9.6 Three levels in the confirmation, kept apart (maintainer, hardware check 2026-12-13): the confirmation gets a neutral frame (housing ink) instead of the fault red; warnings keep the caution line; red stays for refusals and faults. Verify: screenshots of a `skip` confirmation, an `advise` warning and an `enforce` refusal

## 5. Hardware check

- [x] 5.1 On a UPDI light running a release the catalog has no layout for (or a fake catalog without its layout), write an edited EEPROM via `writeEeprom()` from the example page: strict refusal with a wrong `madeFor`, warn confirmation, a verified byte write, and the backup restoring the previous EEPROM; one ISP light over the USBasp for the byte write; one light the catalog knows written with `layoutMode: 'skip'`; one unknown build refused with `layoutMode: 'enforce'`; record the result in `docs/hardware-log.md` (procedure, mock images and `?catalog=`: `docs/testing-writeeeprom.md`)
