# Spec Delta

## ADDED Requirements

### Requirement: Flashing firmware
The component SHALL offer `flash()`, taking a source, and optionally a hex mode (`hexMode`: `enforce`, `advise` or `skip`, default `advise`), a settings image (`eeprom`), required values and an adapter. It SHALL read its options once, at the call, and reject unknown or malformed options with `invalid-options` before connecting.

#### Scenario: Minimal call
- **WHEN** the host calls `flash({ source: 'latest' })`
- **THEN** the component treats the hex mode as `advise` and goes on to connect

#### Scenario: Unknown hex mode
- **WHEN** the host calls `flash({ source: 'latest', hexMode: 'open' })`
- **THEN** the call rejects with `invalid-options` and the browser's device chooser does not open

### Requirement: Firmware sources
The source SHALL be `'latest'` (the newest catalog release for the light's model number), `{ build, model? }` (that catalog build, model defaulting to the light's) or `{ hex }` (Intel HEX as text or file bytes). A hex that is not Intel HEX, is empty, or has records beyond the flash SHALL reject with `invalid-image` before connecting.

#### Scenario: Latest release
- **WHEN** the host calls `flash({ source: 'latest' })` for a light whose version string names model `0631`
- **THEN** the confirmation offers the newest catalog release of `0631`

#### Scenario: Latest without a model
- **WHEN** the host calls `flash({ source: 'latest' })` and the light's flash holds no version string
- **THEN** the call rejects with `unknown-build` and nothing is written

#### Scenario: Named catalog build
- **WHEN** the host calls `flash({ source: { build: '2024-04-20' } })` for a `0631` light
- **THEN** the confirmation offers the catalog hex of `0631` built `2024-04-20`

#### Scenario: Catalog build that does not exist
- **WHEN** the host names a build the catalog does not have for that model
- **THEN** the call rejects with `unknown-build` and nothing is written

#### Scenario: Host hex that is not Intel HEX
- **WHEN** the host calls `flash({ source: { hex: 'hello' } })`
- **THEN** the call rejects with `invalid-image` before connecting

#### Scenario: Catalog offline
- **WHEN** the source is `'latest'` or a catalog build and the catalog cannot be read
- **THEN** the call rejects with `catalog` and nothing is written

### Requirement: Hex mode enforce
In hex mode `enforce`, the version string in the hex SHALL name a model the catalog knows, that model SHALL be the light's model, and its MCU SHALL be the detected MCU. A missing version string or an unknown model SHALL reject with `unknown-build`, another model or MCU with `mismatch` naming the field, expected and found. An unreachable catalog SHALL reject with `catalog`.

#### Scenario: Same model
- **WHEN** the hex mode is `enforce`, the light is a `0631` and the hex's version string is `0631.2024-04-20`
- **THEN** the call goes on to the confirmation

#### Scenario: Other model
- **WHEN** the hex mode is `enforce`, the light is a `0631` and the hex's version string is `0632.2024-04-20`
- **THEN** the call rejects with `mismatch` naming the model, `0631` expected and `0632` found, and nothing is written

#### Scenario: No version string in the hex
- **WHEN** the hex mode is `enforce` and the hex holds no version string
- **THEN** the call rejects with `unknown-build` and nothing is written

#### Scenario: Light without a version string
- **WHEN** the hex mode is `enforce` and the light's flash holds no version string
- **THEN** the call rejects with `mismatch` naming the model, with none found on the light

### Requirement: Hex mode advise
In hex mode `advise`, a missing version string, a model the catalog does not know, another model than the light's or another MCU SHALL each be stated as a warning in the confirmation, and the hex SHALL be flashed after the user confirms.

#### Scenario: Other model with warning
- **WHEN** the hex mode is `advise`, the light is a `0631` and the hex's version string is `0632.2024-04-20`
- **THEN** the confirmation states as a warning that the firmware is for `0632` while the light is a `0631`, and the hex is flashed after the user presses "flash"

#### Scenario: No version string
- **WHEN** the hex mode is `advise` and the hex holds no version string
- **THEN** the confirmation warns that the firmware has no version string, and the hex is flashed after the user confirms

### Requirement: Hex mode skip
In hex mode `skip`, the component SHALL NOT compare the hex's version string with the light. The confirmation SHALL name only the light.

#### Scenario: Other model, no line about it
- **WHEN** the hex mode is `skip` and the hex is for another model
- **THEN** the confirmation names the light and offers "flash" with no line about the hex's model

### Requirement: Safeguards no hex mode relaxes
In every hex mode, `flash()` SHALL follow `write()`'s rules for connecting, one operation at a time, required values, backup before writing and its handover, the keep hook, cancelling, and the EEPROM re-read after confirming (`light-changed`). It SHALL refuse a hex larger than the chip's flash, never write fuses, reject a locked light with `locked`, and read back the flash.

#### Scenario: Backup before flashing
- **WHEN** the host calls `flash()` with no backup in the session
- **THEN** a full backup is read, the `backup` event dispatched and the keep hook awaited before the confirmation appears

#### Scenario: Hex too large
- **WHEN** the hex mode is `skip` and the hex is larger than the detected chip's flash
- **THEN** the call rejects with `invalid-image` and nothing is erased

#### Scenario: Locked light
- **WHEN** the connected light is locked
- **THEN** the call rejects with `locked` and nothing is erased

#### Scenario: Fuses kept
- **WHEN** a flash completes
- **THEN** the fuses read the same as in the backup

### Requirement: Confirmation of a flash
The component SHALL flash only after a trusted press of its "flash" key, armed 0.7 s after the confirmation appeared. The confirmation SHALL name the page by host name, the light, and the firmware: the catalog build, or for a host hex the page's offer with the version string found or that none was found. It SHALL state that the settings are reset unless a settings image is given.

#### Scenario: Host hex
- **WHEN** a page on `example.org` calls `flash({ source: { hex } })` and the hex's version string is `0631.2024-04-20`
- **THEN** the confirmation states that example.org gives firmware `0631 2024-04-20` for the connected light, and that the light's settings are reset to the firmware's defaults

#### Scenario: Script presses the key
- **WHEN** a script dispatches a click on the "flash" key
- **THEN** nothing is erased

#### Scenario: Cancelled
- **WHEN** the user presses "cancel"
- **THEN** the call rejects with `cancelled` and nothing is erased

### Requirement: Flashing and verifying
After the confirmation, the component SHALL erase the chip, write the hex and read the flash back. It SHALL resolve with the source, the new firmware's model, build, layout and match evidence, the hex warnings shown, and that the flash was verified, or reject with `verify` or `connection`.

#### Scenario: Verified flash
- **WHEN** a confirmed flash of the latest release completes and the read-back matches
- **THEN** the call resolves with `source: 'catalog'`, the release's model and build, its layout and `flashVerified: true`, and the component shows the firmware written and verified

#### Scenario: Read-back differs
- **WHEN** the flash read back differs from the hex
- **THEN** the call rejects with `verify`, and the component offers the retry and points to the backup

### Requirement: Settings in the same call
With `eeprom: { bytes, layoutMode? }`, the component SHALL treat the image as made for the build being flashed, lay it over an erased EEPROM, and check it with `writeEeprom()`'s layout modes before anything is erased. A rejected image SHALL reject the call with nothing erased. Firmware and settings SHALL share one confirmation.

#### Scenario: Update keeping settings
- **WHEN** the host calls `flash({ source: 'latest', eeprom: { bytes } })` with an image that passes the new build's layout checks and the user confirms
- **THEN** the firmware is flashed and verified, then the settings are written and read back, and the call resolves with both results

#### Scenario: Settings rejected before the erase
- **WHEN** the layout mode is `enforce` and the settings image fails the new build's checks
- **THEN** the call rejects with `invalid-image` and the light's flash and EEPROM are unchanged

#### Scenario: Settings for an unknown build
- **WHEN** the hex mode is `skip`, the hex holds no version string, and the layout mode is `advise`
- **THEN** the settings section warns that the flasher does not know this firmware's settings, and the bytes are written after the flash

#### Scenario: One confirmation
- **WHEN** a 1-step call reaches the confirmation
- **THEN** one confirmation shows a firmware section and a settings section with the byte count, and one press of "flash" starts both

### Requirement: Settings write fails after a verified flash
When the settings stage of a 1-step call fails after the flash was verified, the call SHALL reject with `verify` or `connection` stating that the firmware is verified and the settings were not written, and the retry SHALL redo only the settings.

#### Scenario: Connection lost while writing settings
- **WHEN** the connection drops while the settings are written after a verified flash
- **THEN** the call rejects with `connection`, the message states the firmware is verified and the light runs on defaults, and after a reconnect the retry writes only the settings

### Requirement: Retry after a failed flash
After a failed or interrupted flash, the component SHALL keep the session's backup, hex and settings image in memory. After a reconnect it SHALL offer a retry when MCU and signature are the same, the serial is the same where one is readable, and the flash holds the backup's flash, or pages of the new hex and erased pages with at most two other pages (the page being written when the connection was cut, or one that failed the read-back). Otherwise it SHALL drop them and start a new session.

#### Scenario: Retry on the same UPDI light
- **WHEN** the connection drops while writing pages and the same light is reconnected
- **THEN** the component offers "retry", and one trusted press flashes the hex again without another confirmation or hex mode check

#### Scenario: Connection cut in the middle of a page
- **WHEN** the connection drops while a page is written, leaving that page neither erased nor the new hex's
- **THEN** after the reconnect the retry is offered and flashes the hex again

#### Scenario: Another attiny85 on the clip
- **WHEN** an ISP flash failed and another attiny85 with complete firmware is connected
- **THEN** no retry is offered, the earlier hex and backup are dropped, and a new session starts

#### Scenario: Flash complete but read-back failed
- **WHEN** the flash failed only in the read-back and the reconnected light's flash equals the new hex
- **THEN** the retry is offered

### Requirement: The retry can run again
A retry that fails again SHALL offer the retry again, any number of times. The retry key SHALL stay while the retry is pending: also after a reconnect that finds no adapter or no light, and after the retry's confirmation is cancelled.

#### Scenario: The retry fails again
- **WHEN** the retry's flash fails again, or its reconnect finds no light, or the user cancels the retry's confirmation
- **THEN** the component still offers the retry, and a later retry that succeeds ends with the firmware verified

### Requirement: The retry stays in the session
The retry SHALL NOT read a new backup for the host, SHALL NOT be stored in the browser, and SHALL be dropped by "start over", by removing the element and by a page reload. `retry()` SHALL let the host await the retry, resolving like `flash()`, and SHALL reject with `invalid-options` when nothing is pending.

#### Scenario: No backup of a half-flashed light
- **WHEN** the light is reconnected for a retry
- **THEN** no `backup` event is dispatched, and the backup from before the flash stays the session's backup

#### Scenario: Start over after a failed flash
- **WHEN** the user presses "start over" after a failed flash
- **THEN** the retry is dropped and the component points to restoring the backup ZIP on the flasher page

#### Scenario: Nothing to retry
- **WHEN** the host calls `retry()` with no failed flash in the session
- **THEN** the call rejects with `invalid-options`

### Requirement: Restore points to the flasher page
Every rejection of a failed flash SHALL state that a light that stays dark can be restored from the backup ZIP on the flasher page, with a link to it.

#### Scenario: Failed flash message
- **WHEN** `flash()` rejects with `connection` during the page writes
- **THEN** the message tells the user to reconnect and retry, and links the flasher page for restoring the backup ZIP

## MODIFIED Requirements

### Requirement: Example integration
The site SHALL publish an example page that uses the component as a host would, with a read button that shows the result, a write that takes an EEPROM file and the build it was made for, a write of an EEPROM file whose layout the page answers for, with a choice of the version mode and the layout mode, and a flash of the latest release or a chosen hex file, with a choice of the hex mode and of writing settings in the same call.

#### Scenario: Example works from the published site
- **WHEN** the example page is opened from the published site with a UPDI light connected
- **THEN** reading shows the light's model, build and settings layout, and writing an edited EEPROM file goes through the confirmation and verifies

#### Scenario: Host-layout write from the example
- **WHEN** the example page writes an edited EEPROM file with `writeEeprom()` to a light whose build the catalog has no layout for
- **THEN** in the default layout mode `advise` the confirmation shows the attribution, the warning that the flasher does not know the firmware's settings and the changed bytes, and the write verifies

#### Scenario: Flash from the example
- **WHEN** the example page flashes the latest release with settings read before
- **THEN** one confirmation shows firmware and settings, and after the press both are verified
