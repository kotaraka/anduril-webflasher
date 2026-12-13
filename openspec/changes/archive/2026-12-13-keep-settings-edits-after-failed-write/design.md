# Design

## Context

`Workflow.writeSettings()` (`src/workflow/machine.ts`) writes through `writeSettingsBlock()`. That
plans the write with `planWrite()`: only the changed bytes, or on a light without the marker the whole
struct and the marker last. It then reads the EEPROM back and verifies. On failure the phase becomes
`settings-failed`, with `kind: 'verify'` or `'connection'`. The next `connect()` sees `settingsUnknown`
and calls `resetSession()`, which drops `settings` (the edits included). It then reads a new backup,
and `backup()` → `checkSettings()` decodes the editor state from it. That last part is
add-eeprom-editor D7 and stays as it is.

The editor's edits are `inputs` (text per field element). `editedValues()` turns them into `Values`,
and `settingsChanges()` diffs them against `current`.

## Goals / Non-Goals

**Goals:**
- Edits survive a failed write and come back for the same light, after the normal new backup.
- No new trust in the old EEPROM picture: review always diffs against the freshly read values.

**Non-Goals:**
- The "retry write" key (next change). Here the user still presses reconnect, review and apply.
- Keeping edits on a reconnect without a failed write (the spec scenario "Light reconnected" stays).
- Storing anything in the browser. The widget.

## Decisions

### D1: What is kept: `unwritten`, a private Workflow field, not `State`

On failure, `writeSettings()` keeps
`{ device, layout, entry model number + release, edited: Values, before: Uint8Array, after: Uint8Array }`.
- `before` is `st.eeprom`, the EEPROM the write was planned from.
- `after` is `before` with every planned step's bytes applied: `planWrite()` again with the same
  arguments, which is pure. This is exactly what the light holds after a complete write, and nothing
  outside the steps differs from `before`.

The field is outside `State` because the view needs nothing from it, and `resetSession()` must not
clear it. It is set in both failure branches: a verify difference and a thrown programmer error.

*Alternative:* keep the edits as `inputs` text. Rejected: `edited` values are already validated, and
the review recomputes the text anyway.

### D2: When it is put back or dropped: in `checkSettings()`, after a backup

`checkSettings()` already runs after every backup. When `unwritten` is set and the result is
`editable`, it decides:
1. Same light (D3)?
2. Same layout? The same `entry.modelNumber` and `release`, and a layout with the same `eepStart`,
   `size`, `marker` and field list (name, type, offset, count). Comparing the layout itself, not only
   the names, guards against a match by defaults landing on a different build after a partial write.
3. If both hold: `inputs = edited.map(String)`, with an info notice ("N changes that were not written
   are back in the editor. Review them and write again."). Fields already on the light show as
   unchanged, so they drop out of the review. Nothing more is needed for the scenario "Some changes
   already written".
4. Otherwise: an info notice with the reason, and the edits are not applied.

In every case `unwritten` is cleared after this decision. A result other than `editable` (`unknown`,
`blocked`, `error`) discards with the reason "the settings layout of the light differs" or the error.
A stale check (token mismatch) neither applies nor clears.

The decision runs only on the first backup after the failure. A different light connected in between
starts a new session, and its backup's check discards the edits ("another light").

### D3: The identity check

- **Serial number readable** (UPDI): the signature and serial equal `unwritten.device`. The EEPROM is not
  compared: the same chip after a verify failure may hold a byte that is neither old nor new, and the
  edits are still wanted.
- **No serial** (ISP): the signature equals, and for every offset `i` of the EEPROM,
  `now[i] === before[i] || now[i] === after[i]`. Outside the written steps `before[i] === after[i]`, so
  this is one rule for the whole EEPROM. A light with other settings fails it with near certainty. An
  identical light that passes would get the same edits, which is harmless.

`now` is the new backup's EEPROM section.

### D4: Lifetime

`unwritten` is cleared by: the D2 decision, `startOver()`, `write()` (a flash write replaces the
settings anyway), and a successful `writeSettings()`. A reload drops it because it only exists in memory.

### D5: Texts

- The `settings-failed` result (`wizard-view.ts`) adds a sentence: "Your changes are kept: after
  reconnecting the same light they are back in the editor."
- Notices on discard, by reason: "another light is connected", "the light could not be confirmed as the
  one the write was meant for", "the settings layout of the light differs".
- `WorkflowError` is not used: these are info notices, not faults.
- The reconnect after a failed write starts a new session, which used to add "A different light is
  connected" even for the same light. That sentence is now left out when the signature and serial
  match, or (no serial) the signature matches: it contradicted the put-back notice. The EEPROM check
  of D3 still decides for ISP lights, and its discard notice names the reason.

## Risks / Trade-offs

- [ISP verify failure: a corrupt byte is neither old nor new, so the same light fails D3 and the edits
  are discarded.] → The notice says why. This is rare, and the one-press retry change can revisit it
  (it keeps the connection on a verify failure).
- [A light without the marker that loses the connection mid-block decodes as `saved: false`, i.e. the
  build's defaults, and a match by defaults may fail or change.] → D2's layout compare discards the
  edits instead of applying them to another layout. The direct (version string) match does not depend
  on the EEPROM.
- [The user changed their mind and doesn't want the edits back.] → They show as pending edits, and
  "reset" (`resetSettingsEdits`) clears them as any edit.
