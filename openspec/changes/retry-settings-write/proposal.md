# Proposal

## Why

Since keep-settings-edits-after-failed-write, a failed settings write no longer loses the edits. But
getting them onto the light still takes three presses after the contact is good again: "reconnect",
"review changes", "apply changes". The user already confirmed exactly these changes once. On hardware
(2026-12-13) the user asked for the obvious thing: "retry" on the failed write should run the whole
cycle by itself.

## What Changes

- The failed-write result offers "retry write". One press:
  - **Connection lost:** reconnect to the adapter used last (reopen-last-adapter), read a new backup,
    check that it is the same light with the same settings layout and put the kept edits back
    (keep-settings-edits-after-failed-write), then write what still differs and verify it. There is no
    second confirmation.
  - **Read-back differs (still connected):** write again on the same connection, planned against the
    EEPROM just read back, then verify. No reconnect, no new backup.
- The retry never writes when the identity or layout check discards the edits. The page then shows the
  freshly read settings with the reason, as a reconnect does today.
- When no light answers on the adapter (contact still bad), the page stays on the failed-write result
  and says so, so "retry write" can be pressed again.
- The result of a successful retry says how many changes were written, and how many were already on
  the light from the failed attempt. When nothing is left to write, it says that all changes are already
  on the light.
- "Reconnect" stays on the failed-write result for users who want to look at the light before
  writing: it puts the edits back and waits for "review changes", as today.

Out of scope: retry of a flash or restore write (the next change, with the flash page check for ISP
lights), and the widget, where the host owns its edits and its writes.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `eeprom-editing`: "Changes are confirmed before writing" gains the exception for a retry of a write
  that was already confirmed. A new requirement covers the one-press retry. "A backup precedes every
  write" allows the settings to come from the read-back of a write on the same connection (retry after a
  verify difference).

## Impact

- `src/workflow/machine.ts`: a new `retrySettingsWrite()`; `settleUnwritten()` reports its outcome to
  it; the number of confirmed changes is kept with the edits; the no-device outcome of a retry returns
  to `settings-failed`.
- `src/ui/wizard-view.ts`: the "retry write" key and texts on the failed-write result, the retry result
  notice.
- Tests: `tests/settings-workflow.test.ts` (UPDI and ISP fakes), `tests/wizard-view.test.ts`.
- Not affected: the widget (`src/core/session.ts`), flash and restore.
