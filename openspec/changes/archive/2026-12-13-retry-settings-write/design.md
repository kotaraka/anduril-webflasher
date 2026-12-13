# Design

## Context

After keep-settings-edits-after-failed-write, `writeSettings()` keeps the private `unwritten` record
(device, layout, model number, release, `edited`, `before`, `after`) on failure and goes to
`settings-failed` with `kind: 'verify'` or `'connection'`. `connect()` after `settings-failed` starts
a new session; the following `backup()` → `checkSettings()` → `settleUnwritten()` puts the edits back
or discards them with a notice. The wizard's "reconnect" calls `connect('last')`
(reopen-last-adapter), which never opens a chooser. `writeSettings()` needs `confirming` (set by
`reviewSettings()`) and a phase of `ready` or `verified`.

On a verify difference the connection is still open: `writeSettingsBlock()` returned a `readBack`.

## Goals / Non-Goals

**Goals:**
- One workflow method that chains the existing steps, so the retry reuses every check of the manual
  path (identity, layout, plan against the fresh EEPROM, verify).
- The retry writes only after the put-back succeeded.

**Non-Goals:**
- Flash and restore retry. Keeping a "retry intent" across other pages (see D4).

## Decisions

### D1: `Workflow.retrySettingsWrite(choice)` chains the manual steps

```
require phase settings-failed and unwritten set
if kind = verify and the programmer is still open:   (D2)
    editor := read-back, inputs := edited; phase := the phase the write started from
else:
    await connect(choice)                            (the view passes 'last')
    if phase = connected: await backup()             (autoBackup off)
    if phase = no-device: back to settings-failed    (D4)
    if the put-back did not happen: stop             (the notice from settleUnwritten stays)
if nothing differs: notice "all changes are already on the light", stop
reviewSettings(); await writeSettings()
```

`settleUnwritten()` records its outcome in a private field (`restored` with the counts, or
`discarded`), reset when the retry starts; the retry reads it after the backup. `writeSettings()`
runs unchanged, so a failure keeps `unwritten` again and lands on `settings-failed` again.

*Alternative:* a "retry pending" flag that makes `settleUnwritten()` continue into the write. Rejected:
it would write after any later backup (for example a "try again" on another page), not only directly
after the press.

### D2: Verify difference: write again on the same connection

`unwritten` gains `readBack` (verify failures only) and `from` (the phase the write started from,
`ready` or `verified`). The retry sets the editor to `eeprom: readBack`, `current` and `saved` decoded
from it, `inputs` from `edited`, and the phase to `from`, then writes as in D1. The read-back is what
the light holds as far as the page can tell; `planWrite()` against it rewrites every byte that differs
from the confirmed settings, including one that landed wrong. No new backup: the session backup from
before the first attempt stays (spec "A backup precedes every write", scenario "Retry after a
read-back that differs"). The identity check is not needed: the connection never closed.

If the programmer is gone (a reconnect failed in between), the reconnect path of D1 runs instead.

### D3: Counts in the result

`unwritten` gains `confirmed`: the (field, element) pairs of the confirmed change list. Before the
retry writes, `already` = the confirmed pairs whose value on the light already equals the edit, and
`toWrite` = `settingsChanges().length`. The success notice of `writeSettings()` gets a suffix when
`already > 0`: "Settings written and verified (1 change). 2 changes were already on the light from the
failed attempt." With `toWrite = 0`: "All changes are already on the light." and no write. A field
outside the confirmed list that differs (a corrupt byte after a verify difference) is written back to
its confirmed value and counted in `toWrite`.

### D4: No light on the retry: back to the failed-write result

When `connect()` ends in `no-device`, the retry sets the phase back to
`settings-failed`, kind `connection`, with a `retry` line: "No light answered on the adapter
(<error>). Check the contact and press "retry write" again." `no-device` does not reset the session,
so the backup, `unwritten` and the "settings unknown" state stay. Other outcomes of `connect()` (adapter
choices because the adapter cannot be told apart, locked, unsupported) and a failed backup are shown as
a reconnect shows them; the edits still come back after the next backup and are then reviewed by hand.

### D5: The keys on the failed-write result

"retry write" is primary, "reconnect" plain. When the backup from before the write is neither kept in
the browser nor saved as ZIP, "save ZIP" stays primary and both others are plain, as "reconnect" is
today: a retry after a lost connection reads a new session backup.

## Risks / Trade-offs

- [The user presses retry while the pogo pins are still off the pads.] → D4: the page says so and the
  key stays; nothing is written.
- [A flaky contact passes the reconnect and fails during the write again.] → The write fails as before
  and the edits stay kept; each retry needs a new press, so it never loops.
- [A verify difference caused by a bad read, not a bad write.] → The retry plans against that read; at
  worst it rewrites bytes that were already right, and the verify decides.
- [No second confirmation.] → The retry only reaches settings the user confirmed, on a light the
  identity and layout checks accept; anything else discards and writes nothing.
