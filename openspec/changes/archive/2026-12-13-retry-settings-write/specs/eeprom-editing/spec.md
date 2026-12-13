# Spec Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
