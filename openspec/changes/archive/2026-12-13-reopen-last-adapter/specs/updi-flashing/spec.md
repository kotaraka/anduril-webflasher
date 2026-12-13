# Spec Delta

## MODIFIED Requirements

### Requirement: Start over ends the session from any step
The workflow frame SHALL offer a "start over" key whenever the workflow is past the first step. Start over SHALL end the connection and discard the session's backup, identification, firmware choice, pending confirmations and notices. The page then returns to the connect step. Backups kept in this browser SHALL stay. Start over SHALL be disabled while erasing, backing up or flashing.

#### Scenario: Start over after an update
- **WHEN** a light was flashed and verified and the user chooses "start over"
- **THEN** the connection is closed, the readout shows "no device", the connect step is active, and the light's stored backups are still listed in the overview

#### Scenario: Start over while writing
- **WHEN** the light is being flashed
- **THEN** "start over" is shown disabled

#### Scenario: Start over would lose the only backup
- **WHEN** the session backup is neither kept in this browser nor saved as a ZIP and the user chooses "start over"
- **THEN** the page asks for confirmation, says that the backup will be lost, and offers to save it as a ZIP first

#### Scenario: Start over after no light was found
- **WHEN** no light was found on the port and the user chooses "start over"
- **THEN** the page returns to the connect step without an error notice

#### Scenario: Connect again after start over
- **WHEN** the user chose "start over" and the adapter used before is still plugged in
- **THEN** the connect step offers that adapter as its first key ("connect the UPDI adapter" or "connect the USBasp"), which connects without a device chooser; the page does not connect by itself
