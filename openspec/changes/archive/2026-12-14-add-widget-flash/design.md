# Design

## Context

See proposal.md for the motivation.

The page flashes in `src/workflow/machine.ts`. It refuses an image larger than the flash, pads
it to whole pages, runs a chip erase, writes every page that is not all `0xFF`, in ascending
order, and reads the flash back. A chip erase also clears the EEPROM, so a flashed light starts
on the new firmware's defaults (`docs/guide.md`, step 5). After a failed flash the page keeps
its backup and the chosen hex for a reconnect. On UPDI the reconnect has to be the same chip,
with the same MCU, signature and serial. On ISP lights, which have no readable serial, the page
uses a `recovery` group keyed by the MCU. The page only flashes catalog hex files and backups it
saved itself. It has no path for someone else's hex.

The widget core (`src/core/session.ts`) offers `read()`, `write()` and `writeEeprom()`. They
share `ensureBackup()` (connect, full backup, `matchBuild()`, `backup` event, keep hook), the
trusted, armed confirmation and the EEPROM re-read before writing (`light-changed`).
`extractVersion(flash, isKnownModel)` (`src/lib/version.ts`) finds the version string in any
flash image, not only in the light's.

## Goals / Non-Goals

**Goals:**
- `flash()` reuses the page's flash path and the widget's safeguards. The only new trust
  question is how much the hex has to agree with the light (`hexMode`).
- Updating and keeping the settings works in one call, and nothing is erased before every check
  has passed.
- A light left in the middle of an interrupted flash can be finished from the widget, and only
  on that light.

**Non-Goals:**
- Moving the page onto `flash()`, or giving the page a custom-hex path.
- Restore in the widget. Recovery from a bad image goes through the page and the backup ZIP.
- Translating the old settings into the new build's layout. The host provides the image.
- Keeping the retry state across page reloads. The widget stores nothing.

## Decisions

### D1. `flash()` as a fourth session operation

`Session.flash(opts)` uses the same front as `writeEeprom()`: it parses its options once, before
connecting, and rejects bad ones with `invalid-options`. A hex that is not valid Intel HEX, is
empty, or has records outside the flash of every catalog MCU is rejected with `invalid-image`.
Then come required values, `ensureBackup()` and the keep hook. After that it resolves the
source (D2), evaluates `hexMode` (D3), checks the settings image if one is given (D4), confirms
(D5), re-reads the EEPROM (`light-changed`), and runs the flash stages (D6).

The erase, page write and read-back loop is shared with the page by moving it out of
`machine.ts` into a helper both can call. Its behaviour does not change.

*Alternative:* the widget calls into `machine.ts`. Rejected, because the machine brings the page's
library, favourites and UI notices with it, against the direction of the headless core.

### D2. Sources

- `'latest'`: the newest catalog release for the **light's** model number, taken from the
  version string in the backup. A light without a version string (an empty flash, or a
  firmware we cannot read) has no model to look up, so the call rejects with `unknown-build`.
  The host can then name the model itself.
- `{ build, model? }`: that catalog build. `model` defaults to the light's. An unknown
  combination rejects with `unknown-build`.
- `{ hex }`: the host's Intel HEX, as text or as the bytes of the file.

A catalog source that cannot be fetched rejects with `catalog`. A host hex works without the
catalog, except in `hexMode: 'enforce'`, which needs the catalog to know the model; there an
unreachable catalog rejects with `catalog`.

### D3. `hexMode`

The hex is read with `extractVersion(hexImage, isKnownModel)`, which gives one of four outcomes:
`ok` (the string names a known model, the same as the light's), `missing`, `unknown-model` or
`other-model`. The light's own model comes from the backup. When the light has no version
string, the comparison cannot be made, and it counts as `other-model`, with "none" for the
light.

| Outcome         | enforce                                 | advise                          | skip          |
|-----------------|-----------------------------------------|---------------------------------|---------------|
| `ok`            | flash                                   | flash                           | flash         |
| `missing`       | `unknown-build`                         | warning, flash                  | flash         |
| `unknown-model` | `unknown-build`                         | warning, flash                  | flash         |
| `other-model`   | `mismatch` (field `model`, both values) | warning with both models, flash | flash         |
| Confirmation    | light + hex build                       | light + hex build + warnings    | light only    |

A known model whose catalog MCU differs from the detected MCU is a separate check. `enforce`
rejects it with `mismatch` (field `mcu`), and `advise` states it as a warning. `skip` does not
look. The checks that `skip` does not relax are listed in the spec ("Safeguards no hex mode
relaxes").

The name is `hexMode` rather than `versionMode`, because `writeEeprom()` already has `version`,
which compares `madeFor` with the light. Two options both named after "version" but checking
different things would be misread, which already happened once with `layout` and `layoutMode`.
The default is `advise`, the same as `layoutMode`.

### D4. Settings in the same call

`eeprom: { bytes, layoutMode? }` reuses `writeEeprom()`'s image parsing and layout checks, with
three differences:
- **The build is known.** The image is for the build being flashed. A catalog source gives the
  layout directly. A host hex is matched against the catalog the way `read()` matches a flash
  (identical hex, or defaults found). `madeFor` and the `version` comparison do not apply.
- **The base is blank.** The image is laid over an erased EEPROM (`0xFF`), not over the light's
  current EEPROM, because that is what the light will hold after the erase.
- **Everything is checked before the erase.** An image that `layoutMode` rejects rejects the whole
  call before anything is erased. If there is no layout (`hexMode: 'skip'` with no version
  string, or a hex the catalog does not know), `layoutMode` behaves as for an unknown build:
  `enforce` rejects with `unknown-build`, `advise` warns, `skip` writes the bytes.

The settings are written after the flash is verified, the marker last, and are then read back
in full.

*Alternative:* `flash()` only, with `writeEeprom()` always afterwards. That path stays available
as the 2-step way. 1-step is there because "update and keep my settings" should be one decision
for the user, not two.

### D5. Confirmation

There is one confirmation, armed after 0.7 s and accepted only from a trusted press. It names
the page by `location.hostname`, as `writeEeprom()` does. It has up to two sections:
- **Firmware:** the light (model, name, build) and the firmware to be flashed. For a catalog
  source that is the catalog build. For a host hex it is "<host> gives firmware …" with the
  version string found, or that none was found. Then come the `hexMode` warnings. In `skip`,
  only the light.
- **Settings** (1-step only): the byte count, the layout it was checked against or the
  `layoutMode` warnings, and "the light's current settings are erased; the backup holds them".
  The changed bytes are not listed, because after an erase every byte is new.

Without `eeprom`, the confirmation states that the settings are reset to the new firmware's
defaults.

### D6. Stages, dirty state and retry

The stages are: erase, write the pages, read back the flash, then (1-step) write and read back
the settings. A **dirty** record is created just before the erase and kept in memory only. It
holds MCU, signature, serial (or none), the light's model, the padded hex, the settings image,
the backup, and the last stage that passed.

On a failure the call rejects with `connection` or `verify`. Its `detail` carries
`{ stage: 'flash' | 'settings', retry: true }`, and the message points to restoring the backup
ZIP on the flasher page if the light stays dark.

After a reconnect the component checks the light against the dirty record:
1. MCU and signature are the same, and the serial is the same where one is readable.
2. The flash content (read as a full backup, which is **not** handed over as a new backup) is
   either the backup from before the flash, or every page equals the new hex's page or is all
   `0xFF`, except at most two other pages (`MAX_TORN_PAGES`): the page being written when the
   connection was cut, or one that failed the read-back. This also covers a flash that is
   complete but failed the read-back. Another firmware differs in far more pages.

If both hold, the component shows a **retry** key, which needs a trusted press and is armed after
0.7 s, with no second review. The retry runs the stages from the start, or only the settings
stages when the flash was already verified. It does not evaluate `hexMode` again, because the
light's model was taken before the erase and cannot be read from a half-written flash. If either
check fails, the dirty record is dropped, a new session starts, and a waiting `retry()` rejects
with `light-changed`.

The retry may run any number of times: a retry that fails again keeps the dirty record and offers
the retry again. The retry key also stays while a reconnect for it finds no adapter or no light,
and after its confirmation is cancelled; only the checks above, "start over", removing the element
and another call drop the record.

`el.retry()` lets the host wait for the outcome. It resolves like `flash()`, or rejects with
`invalid-options` when nothing is dirty. The component also offers the retry key without a
`retry()` call; the outcome then reaches the host through `state` events. "Start over" and
removing the element drop the dirty record. The component then shows the restore hint.

*Alternative:* matching on MCU and serial only. Rejected, because ISP chips have no serial and
the clip can be moved to another attiny85. The content check also catches the same chip having
been flashed by another tool in between.

### D7. Errors and result

No new error codes. The existing ones are used with new detail:
- `mismatch`: `model` or `mcu`.
- `unknown-build`: no model, or an unknown model.
- `invalid-image`: a bad hex or settings image.

`flash()` resolves with:
- `source` (`'catalog' | 'host'`), `model`, `build`, `layout` and `evidence` as `read()` reports
  them for the new firmware
- `hexWarnings` (text shown to the user, `[]` when there were none)
- `flashVerified: true`
- in 1-step, `settings`: the `writeEeprom()` result fields that apply (`bytes`,
  `layoutChecked`, `layoutWarnings`, `readBack`)

## Risks / Trade-offs

- [A host hex bricks the light (a wrong MCU under `skip`, a broken build)] → There is always a
  backup that was handed over before the erase. The error points to restoring on the page.
  `enforce` is available to hosts that want to rule this out.
- [`advise` is the default, so a hex for another model is flashed after a warning] → The warning
  names both model numbers, the user has to press the armed key, and the default matches
  `layoutMode`. This was decided with the maintainer.
- [The retry is lost when the host page reloads] → The page's restore works from the ZIP, and the
  error says so.
- [1-step leaves the light on defaults when the settings stage fails] → It is reported as
  "firmware verified, settings not written", and the retry only redoes the settings. The light
  is usable in the meantime.
- [The shared flash helper changes the page's code path] → The page's flash tests have to pass
  unchanged.

## Migration Plan

This is an additive change within `widget/v1/`, with no change for existing hosts. The example
page gains a flash section.
