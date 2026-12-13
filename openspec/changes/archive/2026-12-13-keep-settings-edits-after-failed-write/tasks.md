# Tasks

## 1. Keep the edits on a failed write (D1, D4)

- [x] 1.1 In `src/workflow/machine.ts`, add the private field `unwritten` (device, layout, entry model number and release, `edited`, `before`, `after` computed from `planWrite()` steps). Set it in both failure branches of `writeSettings()` (verify difference and thrown error), and clear it on a successful write, in `startOver()` and in `write()`. `resetSession()` leaves it alone. Verify with `tests/settings-workflow.test.ts` cases: after `failEepromWriteAfter = 0` the field is set (through a test-only getter or the observable outcome of group 2), and `startOver()` and a flash write clear it.

## 2. Put back or discard after the next backup (D2, D3)

- [x] 2.1 In `checkSettings()`, when `unwritten` is set and the result is `editable`, apply the identity check of D3 (signature + serial when the device has a serial; otherwise signature + every EEPROM byte equals `before` or `after`) and the layout compare of D2. On success set `inputs` from `edited` and an info notice naming the number of changes. Otherwise set an info notice with the reason. Clear `unwritten` in both cases, but not on a stale check. Verify with `tests/settings-workflow.test.ts`:
  - UPDI, connection lost, reconnect the same fake: `ramp_ceils[0]` input is `'120'`, and `settingsChanges()` lists it. Update the existing test "reports a lost connection, and a reconnect reads a new backup", which expects `'130'` today.
  - UPDI, `corruptEepromWrites`: the edits are put back.
  - UPDI, reconnect to a fake with another serial: the edits are discarded with the "another light" notice.
  - Some changes already written (`failEepromWriteAfter = 1` with two separate changes): after the put-back, `settingsChanges()` lists only the unwritten one.
  - Start over before reconnecting: no edits come back.
- [x] 2.2 Cover ISP lights (no serial) with the same rule. Verify with cases on an attiny85 fake in `tests/settings-workflow.test.ts` or `tests/isp-workflow.test.ts`:
  - connection lost after the first step, same fake: the edits are put back;
  - a fake whose EEPROM was changed at an unrelated offset before reconnecting: discarded, with the "could not be confirmed" notice;
  - `corruptEepromWrites`: discarded (the trade-off in design Risks).
- [x] 2.3 Discard on another layout: after a failed write, the reconnected light's build no longer matches (e.g. its flash replaced in the fake by `unmatchedFlash`). Verify with a test asserting the settings are not `editable` with the edits, and the "settings layout of the light differs" notice is shown.

## 3. Texts (D5)

- [x] 3.1 Add the kept-changes sentence to the `settings-failed` result in `src/ui/wizard-view.ts`. Verify with a `tests/wizard-view.test.ts` case on a failed write that renders it, and check that `tests/page-text.test.ts` still passes (update it if it pins that text).

## 4. Integration

- [x] 4.1 Run `npm test` and `npx tsc --noEmit`. Verify that both pass.
- [x] 4.2 On hardware (UPDI light): connect, change a setting, lift the adapter, put it back, review, apply (fails), reconnect. Verify that the change is back in the editor as a pending edit and that "review changes" lists it, then write it. Record the result in `docs/hardware-log.md`.

## Workflow follow-up

- Sync the delta spec and archive after 4.2.
- Next: the one-press "retry write" key (reconnect, check, write, verify), and flash/restore retry with the flash-page check for ISP lights.
