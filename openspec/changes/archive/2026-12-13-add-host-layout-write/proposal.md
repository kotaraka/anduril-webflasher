# Proposal

## Why

`write()` writes only when the light's build is in our catalog with a settings layout. Our catalog
covers a few recent releases plus the builds we recognise by their default values. Lights in the
field run many older firmwares, and people do not always update. A host's EEPROM editor
(kortrak) has settings maps for every ToyKeeper release since r2023-12-03 plus unofficial builds
(Loneoceans Lume drivers). Our `write()` refuses all of those with `unknown-build`, so the widget
is of little use exactly where a third-party editor knows more than we do.

kortrak asked (2026-12-12) for a second call that skips our catalog and layout comparison but
keeps the rest of the pipeline: backup handover, confirmation in the component, re-read before
writing, changed bytes only, read-back verify. The host then answers for the layout.

kortrak's answer to the first draft (2026-12-12): writing without the checks against our catalog
is easier for them, because our catalog becomes an obstacle whenever it is not in step with their
collected TK and LO EEPROM maps. So the integrator also chooses how much our layout knowledge
counts: `layoutMode: 'enforce' | 'advise' | 'skip'`.

A review of the first implementation (2026-12-12) renamed the layout modes (first drafted as
`strict | warn | off`; "strict" read as "refuses unknown builds", which no mode does) and reworked
the byte confirmation so it names the page by its host name and styles only real problems as
warnings.

The maintainer's reading of the renamed modes (2026-12-12): enforce = the layout has to be known
and match; advise = warn when it is unknown or does not match; skip = just flash. The modes now
do that, with `advise` as the default so a plain call still serves the builds that motivated it.

Three reviews (2026-12-13: an integrator, a safety reviewer, an end user) led to: the option
renamed `layoutMode`, a new error code `invalid-options` for unsupported options, partial images
and bytes outside the settings block handled alike in every mode, `madeFor` limited to a model
number and a date, the options read once, a write key that arms after a moment, and plainer
texts in the confirmation (design D8).

## What Changes

- **New call `writeEeprom({ eeprom, madeFor, note, version, require, adapter })`** on
  `<anduril-light>` and the headless session. Additive within `widget/v1`.
- **The host answers for the layout when we do not know it.** When our catalog has no layout for
  the light's build, the component writes the image's changed bytes without interpreting them
  (layout modes `advise` and `skip`). The confirmation names the page by its host name:
  "example.org says this image is for firmware {model} {build}", in `advise` the warning "The
  flasher does not know this firmware's settings and has not checked them; example.org answers
  for them", how the light was identified, the host's `note` under "Note from example.org:", and
  the offsets of the bytes that change. Warning styling only for real problems.
- **Layout mode, set by the integrator** (`layoutMode`, default `advise`):
  - `enforce`: the flasher's layout has to be known and match. A build not in our catalog with a
    layout rejects with `unknown-build`; a known one is checked (marker, value ranges, layout
    agreement when `madeFor` is in the catalog too) and written by meaning, as `write()` does;
    failures reject. An unreachable catalog rejects with `catalog`.
  - `advise` (default): the same checks run where we know the layout; failures, an unknown
    build and an unreachable catalog are shown as warnings and the image is written as bytes.
  - `skip` ("I know what I'm doing"): our catalog decides nothing; every light gets the byte
    write, and the confirmation only names the light.
- **Version check, set by the integrator:** `version: 'strict'` (default) rejects with `mismatch`
  when the light's version string is missing or names another model or build than `madeFor`;
  `version: 'warn'` lets the write go to the confirmation with a warning stating both. There is
  deliberately no option that skips the check or hides its outcome from the user.
- **Unchanged pipeline:** backup read and handed over (`backup` event, `keepBackup`) before
  writing, a trusted "write" press, the EEPROM read again before writing (`light-changed`), only
  changed bytes written, the whole EEPROM read back and compared (`verify`).
- The layout mode and the version mode are independent; no layout mode skips the version check
  or any step of the unchanged pipeline.
- **Result** carries `bytes` (offset, old, new), `changes` by meaning when the layout was checked,
  `layoutChecked`, `layoutWarnings` (`advise` mode) and `versionCheck` (`match | missing | differs`).
- `docs/widget.md` and `examples/widget.html` gain the call.

Not in this change: a layout format hosts could hand us to show changes by meaning; ingesting
kortrak's maps into our catalog; changes to the page's own settings editor; a `widget/v2`.

## Capabilities

### New Capabilities
<!-- none: the call belongs to the embeddable component's contract -->

### Modified Capabilities
- `embeddable-widget`: new `writeEeprom()` call with the host answering for the layout,
  version check (`strict` / `warn`), layout mode (`enforce` / `advise` (default) / `skip`) for how much
  the flasher's layout counts, a byte-level
  confirmation and write/verify; error codes and the example page extended accordingly.

## Impact

- Core: `src/core/session.ts` (new operation, confirmation phase variant, result type),
  `src/core/settings-write.ts` (a byte-level write and verify beside `writeSettingsBlock`),
  a raw-image reader next to `src/lib/image-check.ts`.
- Widget: `src/widget/element.ts` (new method), `src/widget/view.ts` (byte confirmation, warnings,
  note).
- Docs and example: `docs/widget.md`, `examples/widget.html`.
- No catalog, ingest or page changes. No new programmer operations.
