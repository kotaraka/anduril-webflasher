# Spec Delta

## MODIFIED Requirements

### Requirement: A backup precedes every write
The system SHALL write settings only after a backup of the connected light was read in the current
session and the settings shown were decoded from that backup or, after a verified flash write in
this session, from the EEPROM read after that write. The backup SHALL be kept like any other session
backup (backup library, ZIP).

#### Scenario: Write with session backup
- **WHEN** the user writes settings of a light that was backed up in this session
- **THEN** the write proceeds and the backup from before the write remains in the library or can be saved as ZIP

#### Scenario: Write after a flash
- **WHEN** the user writes settings right after flashing a light that was backed up before the flash
- **THEN** the write proceeds without a new backup, and the backup from before the flash holds the settings the light had before both writes

#### Scenario: Light reconnected
- **WHEN** the light was disconnected and reconnected since the settings were read, and no settings write failed in between
- **THEN** pending edits are discarded and the editor shows the settings of the new backup

#### Scenario: Light reconnected after a failed write
- **WHEN** a settings write failed and the user reconnects the light
- **THEN** the page reads a new backup and decodes the settings from it, and the edits of the failed write are handled as "Edits of a failed write are kept for the same light" requires

## ADDED Requirements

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
