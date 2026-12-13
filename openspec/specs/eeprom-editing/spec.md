# eeprom-editing Specification

## Purpose

Lets the user see the Anduril settings stored in a light's EEPROM by name, change them and write
them back to the same firmware, with a backup before and a read-back check after every write.

## Requirements

### Requirement: Editing needs a matched build
The system SHALL offer editing only for a matched build: either the flash in the session backup
equals a catalog hex that has an EEPROM layout, compared over every byte the hex defines (bytes
outside the hex are ignored), or the build is matched by its default values. A matching version
string alone SHALL NOT count as a match. After a verified flash write, the written image SHALL be
matched instead of the backup's flash.

#### Scenario: Light runs a release hex
- **WHEN** the session backup's flash equals `anduril.r2026-10-26.hank-lume-x1.hex` over its defined bytes and that entry has a layout
- **THEN** the page offers editing the light's settings and names the matched entry and release

#### Scenario: Same version string, other build
- **WHEN** the light's version string is `0281.2026-10-26`, its flash differs from the r2026-10-26 hex of model 0281, and no layout's default values are found in its flash
- **THEN** the build counts as unknown and editing is not offered

#### Scenario: Match in a release that is not selected
- **WHEN** the flash matches a hex of an ingested release other than the release selected for updates
- **THEN** that hex's layout is used and editing is offered

#### Scenario: Matching entry has no layout
- **WHEN** the flash matches a catalog hex whose entry has no layout, and no layout's default values are found in the flash
- **THEN** the build counts as unknown and editing is not offered

#### Scenario: Just flashed
- **WHEN** a light that ran r2026-09-12 was flashed with the r2026-10-26 hex of its model and the write was verified
- **THEN** the editor names the r2026-10-26 entry and uses its layout, not the build of the backup

### Requirement: Unknown builds are shown read-only
For an unknown build the system SHALL show the EEPROM read-only as raw bytes, state that the
settings cannot be edited because the firmware build is not known to the page, and offer a link
that opens a new issue in this project's GitHub repository with the build details filled in. When
the flash equals a fingerprinted upstream hex, the page SHALL name that release and entry.

#### Scenario: Unknown build
- **WHEN** a light with an unknown build has been backed up
- **THEN** the page shows the EEPROM bytes read-only, offers no write, and explains why

#### Scenario: Prefilled issue
- **WHEN** the user follows the issue link of an unknown build
- **THEN** a new GitHub issue opens with the MCU, model number and version string (or "none"), the SHA-256 of the flash, the fingerprint match (release and entry, or "none"), and the EEPROM bytes as hex filled in, asks the user to attach the backup file, and nothing is sent before the user submits it on GitHub

#### Scenario: Old release recognised
- **WHEN** the flash of an unknown build equals the fingerprinted hex `hank-emisar-d4v2` of `r2023-10-01`, a release the catalog has no layouts for
- **THEN** the page states that the light runs that release entry and that its settings layout is not in the catalog

#### Scenario: Locked or empty light
- **WHEN** the light is locked or its flash is empty
- **THEN** no settings and no issue link are shown

### Requirement: Settings are shown by name
For a matched build the system SHALL show every field of the build's layout with a readable label,
in groups, and with its value by meaning (for example "smooth", "off", "level 130 of 150", "45 °C").
The field's Anduril name SHALL be the tooltip of its label (shown when the pointer rests on it) and
shall be listed in the write confirmation; it SHALL NOT be shown next to the value or in the `[?]`.
Array fields SHALL show one value per element. Values SHALL be
decoded as the field's type (`uint8_t`, `int8_t` or `uint16_t` little-endian) before their meaning
is applied.

#### Scenario: Saved settings
- **WHEN** the EEPROM of a matched light holds the Anduril marker byte at the layout's start
- **THEN** each field shows the value stored after the marker, e.g. `ramp_ceils[0]` with byte `0x82` as "level 130 of 150" in the ramp group

#### Scenario: Settings never saved
- **WHEN** the byte at the layout's start is not the Anduril marker
- **THEN** each field shows the build's default value and the page states that the light runs on its default settings

#### Scenario: Field without semantics
- **WHEN** the layout of a matched build contains a field for which the page has no meaning
- **THEN** that field is shown with its Anduril name as its visible label and its raw number, editable within its type range as in phase 1

#### Scenario: Anduril name on request
- **WHEN** the pointer rests on the label "Ramp style"
- **THEN** its tooltip gives the Anduril name `ramp_style`, the `[?]` explains only what the setting does, and with the `[?]` closed the row shows only the label, the `[?]`, the favourite mark and the values

### Requirement: Values are checked by type
The system SHALL accept an edited value only if it lies within its field's range. The range comes
from the field's meaning, possibly from a fact of the matched build such as the ramp size. A field
without meaning SHALL be checked against its type: 0–255 for `uint8_t`, −128–127 for `int8_t`,
0–65535 for `uint16_t`.

#### Scenario: Level out of range
- **WHEN** the user enters level 160 for `ramp_ceils[0]` on a build with ramp size 150
- **THEN** the field is marked invalid, states the allowed range, and writing is not possible until it is corrected

#### Scenario: Value in range
- **WHEN** the user enters level 120 for `ramp_ceils[0]`
- **THEN** the field is accepted and listed as a change

#### Scenario: Value out of type range
- **WHEN** the user enters 300 for a `uint8_t` field the page has no meaning for
- **THEN** the field is marked invalid and writing is not possible until it is corrected

### Requirement: A backup precedes every write
The system SHALL write settings only after a backup of the connected light was read in the current
session and the settings shown were decoded from that backup or, after a verified flash write in
this session, from the EEPROM read after that write, or, after a settings write on the same connection
whose read-back differed, from that read-back. The backup SHALL be kept like any other session
backup (backup library, ZIP).

#### Scenario: Write with session backup
- **WHEN** the user writes settings of a light that was backed up in this session
- **THEN** the write proceeds and the backup from before the write remains in the library or can be saved as ZIP

#### Scenario: Write after a flash
- **WHEN** the user writes settings right after flashing a light that was backed up before the flash
- **THEN** the write proceeds without a new backup, and the backup from before the flash holds the settings the light had before both writes

#### Scenario: Retry after a read-back that differs
- **WHEN** a settings write's read-back differed, the connection is still open, and the user retries the write
- **THEN** the write is planned against that read-back without a new backup, and the backup from before the first attempt remains the session backup

#### Scenario: Light reconnected
- **WHEN** the light was disconnected and reconnected since the settings were read, and no settings write failed in between
- **THEN** pending edits are discarded and the editor shows the settings of the new backup

#### Scenario: Light reconnected after a failed write
- **WHEN** a settings write failed and the user reconnects the light
- **THEN** the page reads a new backup and decodes the settings from it, and the edits of the failed write are handled as "Edits of a failed write are kept for the same light" requires

### Requirement: Edits of a failed write are kept for the same light
When a settings write fails (lost connection or a read-back that differs), the system SHALL keep the
edited values in memory only. After the next backup, it SHALL put them back as pending edits on top of
the settings read, if the light is the same and its build has the same settings layout. Otherwise it
SHALL discard them with a notice saying why. Start over, a flash write and a page reload SHALL discard them.

#### Scenario: Connection lost, same UPDI light
- **WHEN** the connection was lost while writing a change of `ramp_ceils[0]` to a UPDI light, and the user reconnects to a light with the same signature and serial number
- **THEN** the editor shows `ramp_ceils[0]` with the edited value as a pending edit, and a notice says that the changes that were not written are back in the editor

#### Scenario: Same ISP light
- **WHEN** the connection was lost while writing to an ISP light, and after reconnecting every EEPROM byte equals either its value before the write or the value being written
- **THEN** the edits are put back as pending edits

#### Scenario: ISP light changed in between
- **WHEN** the connection was lost while writing to an ISP light, and after reconnecting an EEPROM byte equals neither its value before the write nor the value being written
- **THEN** the edits are discarded, and the notice says that the light could not be confirmed as the one the write was meant for

#### Scenario: Another light
- **WHEN** after a failed write the user reconnects to a light with a different serial number or signature
- **THEN** the edits are discarded, and the notice says that another light is connected

#### Scenario: Some changes already written
- **WHEN** the write failed after some of the changed bytes were written, and the edits are put back
- **THEN** "review changes" lists only the fields whose value on the light still differs from the edit

#### Scenario: Other layout
- **WHEN** after a failed write the reconnected light's build is matched to another settings layout, or no longer matched
- **THEN** the edits are discarded, and the notice says that the settings layout of the light differs

#### Scenario: Start over
- **WHEN** a settings write failed and the user chooses "start over" before reconnecting
- **THEN** the edits are discarded, and reconnecting the same light shows its settings without pending edits

#### Scenario: Reload
- **WHEN** a settings write failed and the page is reloaded
- **THEN** no edits are kept: nothing of them was stored in the browser

### Requirement: Changes are confirmed before writing
Before writing, the system SHALL list every changed field with its label and its old and new value
by meaning, and SHALL write only after the user confirms that list. Without changes there SHALL be
nothing to write. A retry of a failed write SHALL NOT ask again: the user confirmed the resulting
settings before the first attempt, and the retry writes only what the light still needs to reach them.

#### Scenario: Confirm a change
- **WHEN** the user changed `ramp_ceils[0]` from level 130 to level 120 and chooses to write
- **THEN** the page lists the ceiling change as "level 130 → level 120" together with the name `ramp_ceils[0]`, and writes only after the user confirms

#### Scenario: Confirm a packed change
- **WHEN** the user changed the aux LEDs in off mode from low red to off
- **THEN** the list shows "low, red → off" for `auxrgb_off_mode`, not the raw numbers

#### Scenario: Cancel
- **WHEN** the user cancels the confirmation
- **THEN** nothing is written and the edits stay in the editor

#### Scenario: Retry without a second confirmation
- **WHEN** the user presses "retry write" after a failed write
- **THEN** the page writes without showing the change list again

### Requirement: A failed settings write is retried in one press
The result of a failed settings write SHALL offer "retry write", which SHALL in one press bring the
light to the confirmed settings: after a lost connection by reconnecting, reading a new backup and
putting the kept edits back first; after a read-back that differs on the same connection. It SHALL
NOT write when the edits are discarded. "Reconnect" SHALL stay offered and SHALL NOT write.

#### Scenario: Retry after a lost connection
- **WHEN** the connection was lost while writing a change of `ramp_ceils[0]` to 120, the contact is good again, and the user presses "retry write"
- **THEN** the page reconnects without a chooser, reads a new backup, writes `ramp_ceils[0]`, verifies it, and reports the settings as written and verified

#### Scenario: Retry after a read-back that differs
- **WHEN** a write's read-back differed and the user presses "retry write"
- **THEN** the page writes again on the same connection without reconnecting, verifies, and reports the result

#### Scenario: Some changes already written
- **WHEN** two of three confirmed changes reached the light before the connection was lost, and the retry succeeds
- **THEN** only the third change is written, and the result says that 1 change was written and 2 were already on the light

#### Scenario: Everything already written
- **WHEN** every confirmed change reached the light before the failure, and the user presses "retry write"
- **THEN** nothing is written, and the page says that all changes are already on the light

#### Scenario: Another light on the retry
- **WHEN** the user presses "retry write" and the reconnected light has another serial number, could not be confirmed, or has another settings layout
- **THEN** nothing is written, and the editor shows the settings of the new backup with the notice saying why the edits were discarded

#### Scenario: No light found on the retry
- **WHEN** the user presses "retry write" and no light answers on the adapter
- **THEN** nothing is written, the page stays on the failed-write result saying that no light was found, and "retry write" can be pressed again

#### Scenario: Retry fails again
- **WHEN** the write of a retry fails again
- **THEN** the page shows the failed-write result again, the edits stay kept, and "retry write" can be pressed again

#### Scenario: Reconnect instead of retry
- **WHEN** the user presses "reconnect" on the failed-write result
- **THEN** the kept edits come back as pending edits and nothing is written until the user reviews and confirms them

### Requirement: Only changed bytes are written
The system SHALL write only the EEPROM bytes of changed fields. When the marker byte was missing it
SHALL write the whole settings block with the build's defaults for unchanged fields, followed by
the marker. It SHALL NOT write flash, fuses, lock bits or the user row.

#### Scenario: Saved settings changed
- **WHEN** one `uint8_t` field changes on a light whose EEPROM holds the marker
- **THEN** only that field's byte is written

#### Scenario: First write on default settings
- **WHEN** the user writes a change on a light without the marker
- **THEN** the whole settings block is written with defaults for unchanged fields, and the marker is written

### Requirement: Writes are verified by read-back
After writing, the system SHALL read the EEPROM back and compare the whole settings block, marker
included, with the intended content. On success it SHALL show the written values as the current
settings. On a difference or a lost connection it SHALL report the failure and that the backup from
before the write holds the previous settings.

#### Scenario: Verify passes
- **WHEN** the read-back equals the intended settings block
- **THEN** the page reports the settings as written and shows them as current

#### Scenario: Verify fails
- **WHEN** the read-back differs from the intended content
- **THEN** the page names the first differing field and states that the previous settings are in the backup taken before the write

### Requirement: Choices are named by the matched build
For fields whose values name a mode of the build, the system SHALL offer a choice labelled with
the build's own mode names: strobe modes, channel modes and aux patterns and colours. Their order
and numbers SHALL come from the matched build, never from a fixed list, because they differ
between builds.

#### Scenario: Strobe order differs between builds
- **WHEN** `strobe_type` is 2 on a `fireflies-e01` light and 3 on a `hank-emisar-2ch-fet` light
- **THEN** both show "lightning storm"

#### Scenario: Mode only some builds have
- **WHEN** the matched build has a police colour strobe
- **THEN** it is offered in the strobe choice, and it is not offered on a build without it

### Requirement: Values a build does not name are kept
When a stored value has no name in the matched build, the system SHALL show it as an unnamed value
with its number, SHALL keep it unchanged unless the user picks another value, and SHALL NOT replace
it silently with a named one.

#### Scenario: Unnamed colour in a packed field
- **WHEN** `auxrgb_off_mode` holds pattern "off" with colour 15, which the build does not name
- **THEN** the pattern shows "off", the colour shows "15 (not named by this build)", and writing other changes leaves the byte as it was

### Requirement: Packed aux fields are edited as pattern and colour
Fields that pack an aux LED pattern and colour into one byte SHALL be shown and edited as two
choices, pattern and colour, and SHALL be written back as one byte. The pattern SHALL be a row of
segments, one per pattern of the matched build, and the colour a row of lamps, one per colour of
the matched build, each a single choice that can be operated by keyboard.

#### Scenario: Aux off
- **WHEN** `auxrgb_off_mode` is 16
- **THEN** it shows pattern "low" and colour "red", and choosing pattern "off" writes the byte with pattern 0 and the colour kept

#### Scenario: Aux blinking voltage
- **WHEN** `auxrgb_lockout_mode` is 57
- **THEN** it shows a blinking pattern and colour "voltage"

#### Scenario: Pattern by keyboard
- **WHEN** the pattern segment "low" has focus and the user presses the right arrow key
- **THEN** the next pattern of the build is chosen and marked as a change, as a click on it would

#### Scenario: Pattern order of an AW2016 build
- **WHEN** the matched build lists the breathing patterns before the blinking ones
- **THEN** the segments follow the build's order, and each segment writes that build's number for its pattern

### Requirement: Enabled channel modes are edited per mode
`channel_modes_enabled` SHALL be shown as one switch per channel mode of the matched build, named
by that mode, and SHALL be written back as the bit mask with bit *m* for mode *m*.

#### Scenario: Channel modes of a two-channel light
- **WHEN** a `hank-emisar-2ch-fet` light has `channel_modes_enabled` with bits 0 and 3 set
- **THEN** the switches for channel 1 and blend are on and the others are off

### Requirement: Levels are shown against the ramp size
Fields that hold a brightness level SHALL show it as "level N of R", R being the matched build's
ramp size. A tactical slot holding a value above the ramp size SHALL show the strobe mode it
selects, named by the build.

#### Scenario: Ceiling
- **WHEN** `ramp_ceils[0]` is 130 on a build with ramp size 150
- **THEN** it shows "level 130 of 150"

#### Scenario: Tactical slot with a strobe
- **WHEN** `tactical_levels[2]` is 152 on a build with ramp size 150
- **THEN** it shows the build's strobe mode with index 1, not a level

### Requirement: Editing works on UPDI and ISP lights
The system SHALL offer editing on the UPDI MCUs, attiny1616 and avr32dd20, and on the ISP MCUs,
attiny85 and attiny1634 over a USBasp. On ISP MCUs the settings section SHALL be marked
experimental and advise keeping the backup.

#### Scenario: UPDI light
- **WHEN** an avr32dd20 light whose flash matches a catalog hex with a layout is connected over UPDI
- **THEN** its settings can be edited and written

#### Scenario: ISP light
- **WHEN** an attiny1634 light whose flash matches a catalog hex with a layout is connected through a USBasp
- **THEN** its settings can be edited and written, and the section is marked experimental

### Requirement: Related settings are shown as a matrix
Settings whose elements share rows SHALL be shown as one table with a row per element and a column
per setting: ramps by floor, ceiling and steps; channel modes by current mode, manual memory mode,
rotation, tint and manual memory tint; strobe modes by start mode, channel and speed. Rows and
columns SHALL come from the matched build. The aux LEDs SHALL NOT be shown as a matrix.

#### Scenario: Ramp matrix
- **WHEN** a matched build has `ramp_floors`, `ramp_ceils` and `ramp_stepss` with three elements each
- **THEN** the ramp group shows one table with the rows smooth ramp, stepped ramp and Simple UI ramp and the columns floor, ceiling and steps, instead of nine rows

#### Scenario: Channel matrix of a two-channel light
- **WHEN** a `hank-emisar-2ch-fet` light is matched
- **THEN** the channel group shows a row per channel mode of that build, named by the build, with the current mode and the manual memory mode as one choice per column, rotation as a switch, and tint and manual memory tint as values

#### Scenario: Matrix column the build lacks
- **WHEN** a matched build has `channel_mode_args` but no `manual_memory_channel_args`
- **THEN** the channel matrix has no manual memory tint column and shows the other columns

#### Scenario: Strobe speed only for some rows
- **WHEN** `strobe_delays` has elements for the party and the tactical strobe only
- **THEN** the speed cells of the other strobe rows are empty and not editable

### Requirement: Matrix cells edit like rows
Each matrix cell SHALL offer the same control, range check, unnamed-value handling and change
marking as the setting element it replaces. The setting's Anduril name SHALL be the tooltip of its
column header's label (with the row as the index of an array field, e.g. `ramp_ceils[…]`) or, where
the field differs per row, of its row header, and in full the tooltip of the cell. A matrix heading
SHALL NOT repeat the name of its group (e.g. "Per ramp" in "Ramps").
Settings not covered by a matrix SHALL stay rows in their group.

#### Scenario: Invalid level in a cell
- **WHEN** the user enters level 160 in the ceiling cell of the smooth ramp on a build with ramp size 150
- **THEN** the cell is marked invalid with the allowed range and writing is not possible until it is corrected

#### Scenario: Changed cell in the confirmation
- **WHEN** the user changes the stepped ramp's steps cell from 7 to 5 and reviews the changes
- **THEN** the confirmation lists it with its label, the name `ramp_stepss[1]` and "7 → 5"

#### Scenario: Column explanation
- **WHEN** the user opens the `[?]` of the ramp matrix's "steps" column
- **THEN** it explains that steps is the speed of the smooth ramp and the number of steps of the stepped ramps, and the pointer resting on "steps" shows `ramp_stepss[…]`

#### Scenario: Two kinds of aux LEDs
- **WHEN** a build has both RGB aux LEDs and a single-colour aux LED
- **THEN** the aux group shows "RGB aux LEDs" and "Single-colour aux LED" under their own headings, and their `[?]` explains that some lights have a single-colour aux LED (for example in the button) besides the RGB ones and that it has patterns only

#### Scenario: Channel modes explained
- **WHEN** the user opens the `[?]` of the channel modes table
- **THEN** it explains what a channel mode is, that 3C while on goes to the next mode in rotation and 9H while on chooses the rotation, and what its columns mean

### Requirement: Ramps are drawn on a level axis
The ramp group SHALL draw an axis from level 1 to the build's ramp size with a span per ramp from
its floor to its ceiling, the levels a stepped ramp or the Simple UI ramp stops at, and the ramp
the light uses now marked. It SHALL follow the edited values and mark invalid values as not drawn.

#### Scenario: Stepped ramp levels
- **WHEN** the stepped ramp has floor 20, ceiling 120 and 5 steps
- **THEN** the axis marks its stops at levels 20, 45, 70, 95 and 120

#### Scenario: Ramp with one step
- **WHEN** the stepped ramp has floor 20, ceiling 120 and 1 step
- **THEN** the axis marks one stop at level 70

#### Scenario: Smooth ramp
- **WHEN** the smooth ramp has floor 1 and ceiling 150
- **THEN** the axis shows it as one continuous span from 1 to 150 without stops

#### Scenario: Active ramp
- **WHEN** `simple_ui_active` is on
- **THEN** the Simple UI ramp is marked as the one in use, whatever `ramp_style` says

#### Scenario: Levels, not brightness
- **WHEN** the axis is shown
- **THEN** it is labelled in levels, and its `[?]` states that levels are steps of the firmware's ramp, not brightness, and that the output rises steeply toward the top

#### Scenario: Ramps as text for assistive technology
- **WHEN** the axis is shown
- **THEN** each ramp's range and stops are available as text to assistive technology, and that text is not shown visually next to the axis

### Requirement: Level settings are markers on the ramp axis
Settings that hold a level SHALL be shown as labelled markers on the ramp axis: manual memory, jump
start level, aux low and aux high thresholds, tactical slots that hold a level, and the bike
flasher level. A setting whose value is not a level (off, never, a strobe) SHALL have no marker.

#### Scenario: Manual memory
- **WHEN** `manual_memory` is 65
- **THEN** a manual memory marker is drawn at level 65

#### Scenario: Manual memory off
- **WHEN** `manual_memory` is 0
- **THEN** no manual memory marker is drawn

#### Scenario: Tactical slot with a strobe
- **WHEN** `tactical_levels[2]` selects a strobe mode
- **THEN** that slot has no marker on the axis, and slots that hold a level have one

### Requirement: Floor and ceiling can be dragged on the axis
The system SHALL let the user drag a ramp's floor and ceiling on the axis to a whole level within
the field's range. A drag SHALL change the same value as the matching number input, and the number
inputs SHALL remain the way to edit those values by keyboard.

#### Scenario: Drag a ceiling
- **WHEN** the user drags the smooth ramp's ceiling handle from level 150 to level 130
- **THEN** the ceiling cell shows 130, the row is marked changed, and the change is listed like a typed one

#### Scenario: Drag beyond the range
- **WHEN** the user drags a floor handle below level 1
- **THEN** the floor stops at level 1

### Requirement: Settings can be edited after a verified flash
After a verified flash write, the system SHALL read the light's EEPROM and, when the written image is
a matched build, offer the settings editor with the flash result, without a reconnect. Review,
confirmation, write and read-back SHALL follow the existing settings write.

#### Scenario: Flash, then apply favourites
- **WHEN** the user flashes a new release onto a light, the flash is verified, and the user applies favourites, reviews and confirms the changes
- **THEN** the favourites are written to the light and read back, without reconnecting the light

#### Scenario: Erased settings after a flash
- **WHEN** the EEPROM read after the flash does not hold the Anduril marker
- **THEN** the editor shows the defaults of the new firmware and states that no settings are saved yet

#### Scenario: Written image not matched
- **WHEN** the verified write was a restore whose image matches no catalog hex with a layout
- **THEN** no editor is shown with the result, and the result states that the settings are reset and can be seen after reconnecting

#### Scenario: EEPROM read fails after the flash
- **WHEN** the connection is lost while the EEPROM is read after a verified flash
- **THEN** the flash is still reported as verified and the page states that the settings could not be read and are shown after reconnecting

### Requirement: The flash result stays after a settings write
A settings write after a verified flash SHALL keep the flash result shown, with the light's
firmware as flashed, and SHALL report the settings write with it.

#### Scenario: Settings written after a flash
- **WHEN** the settings written after a verified flash are read back and match
- **THEN** the page still shows the flash as done and verified, and also reports the settings as written and verified

### Requirement: Editor actions are offered above and below the settings
The editor of a matched light SHALL offer its actions — review changes, apply favourites and undo
edits — both above and below the settings table, with the same state in both places. The apply
report and the confirmation SHALL be shown above the table, and the confirmation SHALL be brought
into view when opened.

#### Scenario: Apply from the top
- **WHEN** the user chooses "apply favourites" above the settings table
- **THEN** the apply report and the review key are shown above the table, without scrolling to its end

#### Scenario: Review from the bottom
- **WHEN** the user chooses "review changes" below the settings table
- **THEN** the confirmation is shown above the table and scrolled into view, and neither action bar is shown while it is open

#### Scenario: Disabled in both places
- **WHEN** an edited value is invalid
- **THEN** the review key is disabled above and below the table, each with the reason

### Requirement: Builds are matched by their default values
When no identical catalog hex with a layout matches, the system SHALL look for the default values
of every layout with the light's model number and MCU, from all full and layout-only releases, in
the light's flash. A layout counts when its default bytes occur exactly once in the flash. The
model number SHALL come from the version string; without one, no match by defaults is tried.

#### Scenario: Vendor firmware with a known struct
- **WHEN** a light reports version string `0113.2025-11-02`, its flash equals no catalog hex, and the default bytes of the `hank-emisar-d4v2` layout of `r2025-07-07` occur once in its flash
- **THEN** the build is matched by defaults with that layout, and the page names the layout's entry and release and states that the match is by default values

#### Scenario: Release hex whose layout is a defaults match
- **WHEN** the flash equals the hex of an entry whose layout has evidence "defaults match"
- **THEN** the build is matched with that layout as a match by defaults

#### Scenario: Other model number
- **WHEN** the default bytes of a layout occur in the flash but the layout's entry has another model number or MCU than the light
- **THEN** that layout is not used

#### Scenario: Defaults found twice
- **WHEN** a layout's default bytes occur more than once in the flash
- **THEN** that layout is not used

#### Scenario: Several layouts agree
- **WHEN** the defaults of several layouts occur once each and they have the same start, size and fields
- **THEN** the layout from the release whose date is nearest to the light's build date is used

#### Scenario: Several layouts agree, build without a date
- **WHEN** the light reports build `0.7b19a51` and the defaults of several layouts with the same start, size and fields occur once each
- **THEN** the layout from the newest of those releases is used

#### Scenario: Several layouts disagree
- **WHEN** the defaults of several layouts occur once each and they differ in start, size or fields
- **THEN** the build counts as unknown

### Requirement: Writing on a match by defaults
For a build matched by defaults the system SHALL offer writing only when the EEPROM holds the
Anduril marker at the layout's start, or every EEPROM byte is `0xFF`, and every saved value lies in
the range its field's meaning allows. The settings section SHALL be marked experimental and advise
keeping the backup. Otherwise the settings SHALL be shown by name, read-only, with the reason.

#### Scenario: Saved settings in range
- **WHEN** a light matched by defaults has the marker at the layout's start and every saved value is in range
- **THEN** its settings can be edited and written, and the section is marked experimental

#### Scenario: Never saved
- **WHEN** every EEPROM byte of a light matched by defaults is `0xFF`
- **THEN** the build's defaults are shown, they can be edited and written, and the section is marked experimental

#### Scenario: Marker elsewhere
- **WHEN** a light matched by defaults has no marker at the layout's start but other EEPROM bytes are not `0xFF` (for example the marker at `0x80`, as in builds that wear-level their memorized level)
- **THEN** the settings are not offered for writing and the page states that the settings are not where the layout puts them

#### Scenario: Value out of range
- **WHEN** a light matched by defaults has the marker at the layout's start and `ramp_style` holds 7, outside the choices its meaning allows
- **THEN** the settings are shown by name, the page names `ramp_style` as out of range, offers no write, and offers the prefilled issue link

### Requirement: Setting help is behind its `[?]`
Each setting row, matrix and matrix column that has a description SHALL show it only in its `[?]` explanation. A description that only repeats its label SHALL be left out, and an item without a description SHALL have no `[?]`. The editor's own introduction (how settings are shown and checked) SHALL be in a `[?]` next to "Settings of this light". Status lines of the editor ("Change a value to write it.", the previous value of a changed cell, kept bits) SHALL stay visible.

#### Scenario: Compact settings table
- **WHEN** the settings editor is open, the explanations switch is off and no `[?]` has been opened
- **THEN** no setting description, Anduril name or column definition list is shown, and each single-value row is one line tall

#### Scenario: Explanations switch on
- **WHEN** the explanations switch is on and the settings editor is open
- **THEN** every setting's description is shown below its label, and the Anduril names stay in the tooltips

#### Scenario: No key for the obvious
- **WHEN** the ramp matrix is shown
- **THEN** its "floor" and "ceiling" columns and the "Per ramp" heading have no `[?]`

### Requirement: Aux LEDs are edited in a block per state
The aux group SHALL show the RGB aux LEDs and the single-colour aux LED each under its own heading,
with one block per state, "while off" and "in lockout", holding that state's pattern segments and,
for RGB aux LEDs, its colour lamps. Each state's label SHALL carry the Anduril name of its field as
tooltip. The blocks SHALL mark changes and keep unnamed values like any other setting.

#### Scenario: RGB aux LEDs in two blocks
- **WHEN** a build has RGB aux LEDs
- **THEN** "RGB aux LEDs" shows a "while off" and an "in lockout" block, each with its pattern segments and colour lamps, and the pointer resting on "while off" shows `auxrgb_off_mode`

#### Scenario: Single-colour aux LED
- **WHEN** a build has a single-colour aux LED
- **THEN** its blocks show pattern segments and no colour lamps, and choosing a lockout pattern changes only the lockout half of `aux1_mode`

#### Scenario: Changed aux colour in the confirmation
- **WHEN** the user changes the lockout colour from "voltage" to "blue" and reviews the changes
- **THEN** the confirmation lists it with its label and the name `auxrgb_lockout_mode`

#### Scenario: Unnamed colour as a segment
- **WHEN** `auxrgb_off_mode` holds colour 15, which the build does not name
- **THEN** the colour row shows a chosen text choice "15 (not named by this build)" next to the build's lamps

### Requirement: Aux patterns show their timing
Each pattern segment SHALL show the pattern's name and, where the firmware's timing is known, a
small sketch of it: a flat line at no, low or high brightness for off, low and high, and the
firmware's animation frames for the blinking patterns, one bar per frame at its brightness.
Patterns with no known timing SHALL show their name only.

#### Scenario: Blinking pattern
- **WHEN** the matched build has the pattern "blinking"
- **THEN** its segment shows 19 bars, one high, then low bars on frames 2, 10 and 19, and the rest empty

#### Scenario: Blinking on the single-colour aux LED
- **WHEN** the single-colour aux LED's patterns are shown
- **THEN** "blinking" and every pattern after it show the single-colour LED's own 16-frame sequence (low, high, low, then a low bar on frame 11), not the RGB animations

#### Scenario: Breathing pattern
- **WHEN** the matched build has the AW2016 pattern "breathing"
- **THEN** its segment shows the name "breathing" and no sketch

### Requirement: Colour lamps show the LED colour
Each colour of the matched build that the page knows SHALL be shown as a lamp filled with that LED
colour, disco, rainbow and voltage as gradients, with the build's name below it. A colour name the
page does not know SHALL be shown as a text choice. While the state's pattern is "off" the lamps
SHALL be dimmed and stay selectable.

#### Scenario: Colours of a build with black
- **WHEN** the matched build lists "black" before "red"
- **THEN** the lamps start with a black lamp, and choosing the red lamp writes that build's number for red

#### Scenario: Pattern off
- **WHEN** the pattern of the aux LEDs while off is "off"
- **THEN** the colour lamps of that block are dimmed, and choosing one still changes the stored colour

### Requirement: "Voltage again" is not offered
The colour "voltage again", the firmware's second copy of "voltage", SHALL NOT be offered. When it
is stored, the voltage lamp SHALL be shown as chosen and the stored value SHALL be kept until the
user chooses a colour.

#### Scenario: Stored voltage again
- **WHEN** `auxrgb_lockout_mode` holds pattern "blinking" with colour "voltage again"
- **THEN** the voltage lamp is shown as chosen, no "voltage again" choice is offered, and writing other changes leaves the byte as it was

### Requirement: Small fixed choices are segments
A setting with a fixed choice of at most four options SHALL be shown as a row of segments, one per
option and all visible at once, with the chosen one marked by more than colour. Each segment SHALL be
reachable and selectable by keyboard. Choices named by the matched build, and fixed choices with more
than four options, SHALL keep their dropdown.

#### Scenario: Ramp style
- **WHEN** the settings editor shows `ramp_style` with value 0
- **THEN** "Ramp style" shows the segments "smooth" and "stepped" side by side, with "smooth" chosen, and no dropdown

#### Scenario: Choose by keyboard
- **WHEN** the focus is on the chosen "smooth" segment and the user presses the right arrow key
- **THEN** "stepped" becomes the chosen segment and the row is marked changed

#### Scenario: Four options
- **WHEN** the editor shows `aux_while_on`
- **THEN** it shows the four segments "off", "single-colour aux on", "RGB aux on" and "all aux on"

#### Scenario: Build-named choice keeps its dropdown
- **WHEN** the editor shows `strobe_type`
- **THEN** it is shown as a dropdown of the build's strobe modes, not as segments

#### Scenario: Unnamed stored choice
- **WHEN** `ramp_style` holds 7, which no option names
- **THEN** an extra chosen segment "7 (not named by this build)" is shown before "smooth" and "stepped", and writing other changes leaves the byte as it was

### Requirement: Segments sketch behaviour that has a shape
A segment SHALL show a small sketch of the behaviour it selects for: ramp style, smooth steps, hold
from off, turbo style (also in the Simple UI) and the smooth and stepped tint ramp. A sketch SHALL be
decorative, hidden from assistive technology, and drawn in the segment's text colour so it inverts with
the chosen segment. The other segments SHALL show their name only.

#### Scenario: Ramp style sketches
- **WHEN** the ramp style segments are shown
- **THEN** "smooth" shows a straight rising line and "stepped" shows a rising staircase

#### Scenario: Smooth steps sketches
- **WHEN** the smooth steps segments are shown
- **THEN** "off" shows a jump between two levels and "on" shows a short fade between the same two levels

#### Scenario: Turbo style sketches
- **WHEN** the turbo style segments are shown
- **THEN** each segment shows where 2C goes from a middle level: to the ceiling, to the top, or to the ceiling and then to the top

#### Scenario: Text-only segments
- **WHEN** the interface segments "full UI" and "Simple UI" are shown
- **THEN** they show their names and no sketch

### Requirement: Special values are segments beside the number
A number or level setting whose special values turn it off or switch its mode SHALL show one segment
per special value and one segment that holds the number field. The field SHALL be shown only while its
segment is chosen. Choosing that segment SHALL set the light's value if it is not special, else the
build's default if it is not special, else the lowest allowed value that is not special. The smooth ramp speed's "full
speed" SHALL stay a plain number.

#### Scenario: Auto lock off
- **WHEN** `autolock_time` is 0
- **THEN** "Auto lock" shows the segments "off" (chosen) and "after … min" with no number field visible

#### Scenario: Turn auto lock on
- **WHEN** the light's `autolock_time` is 0, the build's default is 0, and the user chooses the number segment
- **THEN** the number field appears with 1, the lowest allowed value that is not special, the row is marked changed, and the field can be edited and checked like any number

#### Scenario: Manual memory back on
- **WHEN** the light's `manual_memory` is 65, the user chooses "off (last level)" and then the level segment again
- **THEN** the level field shows 65 and the row is no longer marked changed

#### Scenario: Tint ramp
- **WHEN** `tint_ramp_style` is 5
- **THEN** "Tint ramp" shows the segments "smooth", "middle only" and the steps segment, with the steps segment chosen and its field showing 5

#### Scenario: Special typed into the field
- **WHEN** the number segment of "Voltage after off" is chosen and the user enters 0
- **THEN** the value is accepted as "off", and after the change the "off" segment is shown as chosen

#### Scenario: Smooth ramp speed
- **WHEN** the editor shows the smooth ramp speed with value 1
- **THEN** it is shown as a number field with "= full speed", not as segments

### Requirement: Settings without effect are dimmed
A setting that has no effect because of another setting SHALL be dimmed. It SHALL stay editable, and its
`[?]` SHALL say which setting it depends on. This applies to the manual memory timer while manual
memory is off. It also applies to aux low and aux high while on while "Aux LEDs while on" is off.

#### Scenario: Timer without manual memory
- **WHEN** `manual_memory` is 0
- **THEN** the "Manual memory timer" row is dimmed, its segments and field can still be changed, and a change is listed like any other

#### Scenario: Dimming follows the edit
- **WHEN** `aux_while_on` is "off" and the user chooses "RGB aux on"
- **THEN** the "Aux low while on" and "Aux high while on" rows are no longer dimmed

### Requirement: A match with a fork layout names its source
When a build is matched with a layout from a fork source, the page and the widget SHALL name the
fork and the commit wherever they name the release of a match. Such a match SHALL otherwise be
handled as any match of its evidence, including the experimental notice for a match by defaults.

#### Scenario: loneoceans Lume X1 on a light
- **WHEN** a Stellar X4 reports `0461.0.7b19a51`, its flash equals no catalog hex, and the defaults of the `fireflies-lume-x1-40w` layout of loneoceans' commit `7b19a51` occur once in its flash
- **THEN** the build is matched by defaults with that layout, the page names `fireflies-lume-x1-40w` and "loneoceans/anduril, commit 7b19a51" and states that the match is by default values, and the settings section is marked experimental

#### Scenario: Panel names the fork entry
- **WHEN** a light is matched by defaults with a fork layout and the selected release has an entry of the same model number under another name
- **THEN** the panel's model row shows the fork entry's name (`fireflies-lume-x1-40w`), not the release entry's (`fireflies-lume-x1-attiny1616`)

#### Scenario: Upstream build of the same model
- **WHEN** a light runs the upstream hex `0461.2026-12-11` of `fireflies-lume-x1-attiny1616`
- **THEN** it is matched with the upstream layout of `r2026-12-11`, and the fork layout of model `0461` is not used, because its defaults do not occur in that flash

#### Scenario: Fork build not in the source
- **WHEN** a light reports a commit-form version string of a fork commit whose hex files were not ingested, and no layout's defaults occur once in its flash
- **THEN** the build counts as unknown, as before
