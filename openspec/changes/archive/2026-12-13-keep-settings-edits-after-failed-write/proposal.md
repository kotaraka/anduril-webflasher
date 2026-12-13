# Proposal

## Why

Reported on hardware on 2026-12-13: connect, change a setting, lift the adapter off the pads, put it back,
then "review changes" and "apply changes". The write failed, and "reconnect" brought the light back
(without the chooser, since reopen-last-adapter). But the editor then showed the light's settings, and
every change the user had made was gone and had to be entered again.

Today this is deliberate. After a failed write the EEPROM is not known, so reconnecting starts a new
session (add-eeprom-editor D7), and that session reset also drops the edits. Reading the EEPROM again is
right. Losing the edits is not: they are exactly what the user wants to write once the contact is good
again. This is the first half of a one-press retry. The "retry write" key itself is the next change.

## What Changes

- When a settings write fails (connection lost, or the read-back differs), the page keeps the user's
  edited values in memory. They are never stored in the browser, so a reload drops them.
- Reconnecting still reads a new backup and decodes the settings from it, as today.
- If the reconnected light is the light the write was meant for, and its build resolves to the same settings
  layout, the kept edits are put back into the editor as pending edits on top of the freshly read
  values. "Review changes" then lists only what still differs on the light, so a field that was already
  written before the failure does not show up again.
  - UPDI lights: same signature and serial number.
  - ISP lights (no serial number): same signature, and every EEPROM byte is either its value before the
    failed write or the value being written.
- In every other case the kept edits are discarded, and a notice says so and why: another light, the
  check failed, a different layout, or the build could not be matched.
- The kept edits last until they are put back or discarded, and also end with start over, with a flash
  write, and with a page reload.
- The failure message no longer says only that the settings are not known. It also says that the changes
  are kept for the same light.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `eeprom-editing`: "A backup precedes every write" changes its scenario "Light reconnected" (edits are
  still discarded on a reconnect, except after a failed write) and gains scenarios for the failed-write
  case. A new requirement covers how kept edits are put back or discarded.

## Impact

- `src/workflow/machine.ts`: `writeSettings()` keeps the edits, the light's identity, the EEPROM before
  the write and the planned image on failure. The settings check after a backup puts them back or
  discards them. `startOver()` and `write()` (flash) drop them.
- `src/ui/wizard-view.ts`: the text of the failed-write result.
- Tests: `tests/settings-workflow.test.ts` (UPDI and ISP fakes with `failEepromWriteAfter` and
  `corruptEepromWrites`), `tests/wizard-view.test.ts`.
- Not affected: the widget (`src/core/session.ts`), where the host owns the edits; flash and restore
  retry.
