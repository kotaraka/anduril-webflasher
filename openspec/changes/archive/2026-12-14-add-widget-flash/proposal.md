# Proposal

## Why

Host pages built on `<anduril-light>` can read a light and write its settings, but they still
have to send their users to this page to update the firmware. In the most common case, a
settings editor that wants to update a light and keep its settings, that means two tools and a
settings reset in between. A host asked whether the widget will also flash firmware. This
change adds flashing to the widget. The host chooses the firmware: the latest catalog release,
a named catalog build, or its own hex.

## What Changes

- **`flash()`** on `<anduril-light>` writes firmware to the connected light. Its source is
  `'latest'` (the newest catalog release for the light's model), a named catalog build
  (`{ build }`, optionally `{ model, build }`), or the host's own Intel HEX (`{ hex }`).
- **`hexMode`** (`enforce | advise | skip`, default `advise`) decides how much the version
  string in the hex has to agree with the light. It is built like `layoutMode`:
  - `enforce`: the hex has to name a known model, and that model has to be the light's own;
    changing the model is not allowed.
  - `advise`: a missing version string, an unknown model or another model is a warning in the
    confirmation, and then the hex is flashed.
  - `skip`: the hex is just flashed; the confirmation only names the light.

  `hexMode` applies to every source. `latest` always passes.
- **Never relaxed by any mode:** a full backup that is handed to the host first; a trusted
  press on an armed key; the hex has to fit the detected chip's flash; fuses are not written;
  the flash is read back and compared; locked lights are refused; the confirmation names the
  host page.
- **Settings in the same call (1-step), optional:** `flash({ ..., eeprom: { bytes, layoutMode } })`
  writes the settings right after a verified flash. The image is taken to be made for the
  flashed build, so it needs no `madeFor`. Every check, for the hex and for the settings, runs
  before the chip is erased. One confirmation covers both. Without `eeprom` the host can call
  `writeEeprom()` afterwards (2-step). The host chooses which way to go and may let its users
  choose.
- **Retry after a failed flash:** the component remembers a failed flash in memory only. After
  a reconnect it offers a one-press retry when MCU and signature are the same, the serial is
  the same where one is readable, and the flash content looks like this interrupted flash. The
  retry does not check `hexMode` again, take a new backup or ask for a second confirmation.
- **Restore stays on this page.** An error after a failed flash points to restoring the backup
  ZIP on the flasher page.
- **Not in this change:** a custom-hex path on this page, restore in the widget, flashing locked
  lights (chip erase without a backup), writing fuses, settings carried over automatically from
  the old build to the new build.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `embeddable-widget`: adds firmware flashing (`flash()`), its sources, the hex mode, the
  confirmation, the optional settings write in the same call, and the retry after a failed
  flash. The example integration gains a flash.

## Impact

- `src/core/session.ts`: a `flash()` operation, built from the page's existing flash path
  (chip erase, write, read-back) and the existing version-string reading in
  `src/lib/build-match.ts`, plus the dirty state for the retry.
- `src/widget/`: confirmation with firmware and settings sections, the retry key, new result
  fields.
- `docs/widget.md`, `examples/widget.html`: document `flash()`, add it to the example.
- Page (`src/workflow/machine.ts`): no change in behaviour.
- Versioned contract: additive within `widget/v1/` (a new method and new options; the
  existing error codes are reused, with new detail).
