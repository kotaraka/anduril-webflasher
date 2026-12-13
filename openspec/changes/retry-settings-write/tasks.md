# Tasks

## 1. Workflow: the retry (D1–D4)

- [x] 1.1 Extend `unwritten` in `src/workflow/machine.ts` with `confirmed` (field, element pairs of the confirmed list), `from` (`ready` or `verified`) and, on a verify difference, `readBack`. Let `settleUnwritten()` record its outcome in a private field that the retry resets before it starts. Verify with `npx tsc --noEmit` and the existing `tests/settings-workflow.test.ts` cases still passing.
- [x] 1.2 Add `retrySettingsWrite(choice)` with the reconnect path of D1: connect, backup when `autoBackup` is off, stop unless the edits were put back, then review and write without the user's confirmation. Verify in `tests/settings-workflow.test.ts` (UPDI fake): connection lost on `ramp_ceils[0]` = 120, one `retrySettingsWrite('last')` call ends in `ready` with `current` 120 and the "written and verified" notice; a fake with another serial ends with no further EEPROM write and the "another light" notice; an ISP (attiny85) fake with an EEPROM changed elsewhere ends with no write and the "could not be confirmed" notice.
- [x] 1.3 Add the verify path of D2: same connection, editor from `readBack`, phase back to `from`. Verify with a test: `corruptEepromWrites` on the first attempt, off for the retry; the retry makes no `connect` call (the fake's log has no second connect), writes, verifies, and the session backup is the same object as before the first attempt. Add an ISP variant (attiny85), which the reconnect path would discard.
- [x] 1.4 Counts of D3. Verify with tests: three confirmed changes, `failEepromWriteAfter = 2` (two land): the retry writes one step and the notice says "1 change" and "2 changes were already on the light"; all steps landed but the read-back failed by a lost connection (`failReadAfter` on the verify read): the retry writes nothing and says "All changes are already on the light".
- [x] 1.5 No light on the retry (D4). Verify with a test: after a lost connection, the programmer factory throws `NoDeviceError` (or the fake is `absent`) for the retry; the phase is `settings-failed` with the retry line, the backup and kept edits are unchanged, and a second retry with the light present writes. Also a retry whose write fails again ends in `settings-failed` with the edits still kept.

## 2. View (D5)

- [x] 2.1 In `src/ui/wizard-view.ts`, add the `retry-settings` action calling `wf.retrySettingsWrite('last')`, the "retry write" key on the failed-write result (primary; plain when "save ZIP" is primary), the retry line of D4, and update the kept-changes sentence to mention both keys. Verify with `tests/wizard-view.test.ts` cases for both failure kinds and the unsaved-backup case, and that `tests/page-text.test.ts` passes.

## 3. Integration

- [x] 3.1 Run `npm test` and `npx tsc --noEmit`. Verify that both pass.
- [x] 3.2 On hardware (UPDI light): change a setting, lift the adapter, apply (fails), press "retry write" with the adapter still lifted (expect the "no light answered" line), put it back, press "retry write" once. Verify that the setting is written and verified without a review step. Record in `docs/hardware-log.md`.

## Workflow follow-up

- Sync the delta spec and archive after 3.2.
- Next: flash and restore retry, with the flash page check for ISP lights (memory: write-retry-direction).
