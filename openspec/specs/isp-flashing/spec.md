# isp-flashing Specification

## Purpose

Connects to ISP flashlights (attiny85, attiny1634) through a USBasp in the browser and runs the
full guided workflow for them (connect, backup, identify, flash, verify, restore), marked
experimental, with guidance for the USBasp driver setup on each platform.

## Requirements

### Requirement: USBasp connection in the browser
The system SHALL connect to an ISP light through a USBasp (USB ID `16c0:05dc`) selected by the user
in the browser, without any locally installed programming software. Support SHALL be determined by
detecting the WebUSB API, not by browser name.

#### Scenario: Supported browser
- **WHEN** the page is opened in a browser that supports WebUSB
- **THEN** the user can choose "USBasp (ISP)", pick the USBasp in the browser's device chooser and connect

#### Scenario: Browser without WebUSB
- **WHEN** the page is opened in a browser without WebUSB but with Web Serial
- **THEN** the UPDI adapter can still be used, and the USBasp choice states that ISP lights need a browser with WebUSB

### Requirement: The chosen adapter decides the protocol
The system SHALL speak UPDI to a device picked as a serial port and ISP to a device picked as a
USBasp, and SHALL NOT probe or open a device the user has not picked or granted before.

#### Scenario: Two adapter choices
- **WHEN** no previously granted adapter is plugged in and the user starts connecting
- **THEN** the page offers "UPDI adapter (serial)" and "USBasp (ISP)", each opening its own device chooser

#### Scenario: Previously granted adapter plugged in
- **WHEN** exactly one adapter that the user granted on an earlier visit is plugged in and the user starts connecting
- **THEN** the page connects to it without a device chooser, using the protocol of that adapter

#### Scenario: Several granted adapters plugged in
- **WHEN** more than one previously granted adapter is plugged in and none of them is the adapter this page last opened
- **THEN** the page offers both adapter choices instead of picking one

#### Scenario: Several granted adapters, one of them used before
- **WHEN** more than one previously granted adapter is plugged in and one of them is the adapter this page last opened
- **THEN** the page offers that adapter as the first key, connecting without a device chooser, and still offers both adapter choices for another adapter

### Requirement: A reconnect reopens the adapter of the session
Within one visit, "reconnect" and "try again" SHALL reopen the adapter the page last opened, without a
device chooser, while that adapter is still granted and plugged in. This SHALL hold no matter which key
opened it, and also after the adapter was unplugged and plugged in again. When the page cannot tell which
granted, plugged-in adapter it used, it SHALL offer the adapter choices and SHALL NOT open a chooser by itself.

#### Scenario: Reconnect after the first pick
- **WHEN** the user connected by picking a serial port in the chooser, the connection is lost, and the user presses "reconnect"
- **THEN** the page connects to the same port without opening the chooser

#### Scenario: Try again after no light was found
- **WHEN** no light was found on the adapter the user picked and the user presses "try again"
- **THEN** the page connects to the same adapter again without opening a chooser

#### Scenario: Adapter plugged in again
- **WHEN** the adapter was unplugged and plugged in again after the connection was lost, and the user presses "reconnect"
- **THEN** the page connects to it without a chooser, as long as exactly one granted, plugged-in adapter of that kind has the same USB vendor and product id

#### Scenario: Adapter cannot be told apart
- **WHEN** the adapter was unplugged and two granted adapters of the same kind with the same USB vendor and product id are plugged in when the user presses "reconnect"
- **THEN** the page does not pick one and offers the adapter choices; a chooser opens only when the user presses one of them

#### Scenario: Adapter gone
- **WHEN** the adapter the page last opened is no longer plugged in and no adapter of its kind matches, and the user presses "reconnect"
- **THEN** the page connects to the one granted, plugged-in adapter if there is exactly one, else it offers the adapter choices

### Requirement: USBasp driver guidance
The page SHALL explain, before the USBasp device chooser opens, what each platform needs for the
browser to reach a USBasp: the WinUSB driver (installed for example with Zadig) on Windows, a udev
rule for `16c0:05dc` on Linux, nothing on macOS.

#### Scenario: Windows without WinUSB
- **WHEN** a user on Windows opens the USBasp chooser, it lists no device, and the user closes it
- **THEN** the page explains that the USBasp needs the WinUSB driver, how to install it with Zadig, and that avrdude 7 or newer keeps working with WinUSB while avrdude 6 does not

#### Scenario: Linux without udev rule
- **WHEN** a user on Linux picks the USBasp and the browser is denied access to it
- **THEN** the page shows the udev rule for `16c0:05dc` and says to replug the USBasp after adding it

#### Scenario: Device in use by another program
- **WHEN** the USBasp cannot be opened because another program holds it
- **THEN** the page says to close avrdude or other programs using the USBasp, or another tab of this page, and try again

### Requirement: Target not answering is reported as a contact problem
When the USBasp is connected but the light does not enter programming mode, the system SHALL report
that the light does not answer and SHALL name pogo contact, battery and adapter seating as likely
causes, with "press the adapter on and try again".

#### Scenario: Pogo adapter not pressed on
- **WHEN** the user connects through a USBasp while the pogo adapter does not touch the driver's pads
- **THEN** the page reports that the light does not answer, suggests pressing the adapter on and retrying, and no backup is started

### Requirement: ISP lights are flashed and restored like UPDI lights
The system SHALL flash an ISP light through the USBasp with the guided workflow of UPDI lights:
backup first, chip erase, flash write, read-back verify of the whole image, and a check that the
fuses still match the backup. Flashing and restoring SHALL write only flash, never fuses, lock
bits or EEPROM; EEPROM is written only by a confirmed settings write (`eeprom-editing`). Restore
SHALL offer the session backup, a stored state of the light's model group, and a backup ZIP or
flash hex file.

#### Scenario: Update an identified ISP light
- **WHEN** an attiny1634 light with firmware `0273.2024-04-20` is backed up and the user flashes the matching hex of the selected release
- **THEN** the page erases, writes and verifies the flash, reports success, and states whether the fuses are unchanged

#### Scenario: Verify fails
- **WHEN** the read-back after writing an ISP light differs from the image
- **THEN** the page reports the first differing offset and offers to restore the session backup

#### Scenario: Restore a stored or file backup on an ISP light
- **WHEN** the user restores a stored state of the model group or a backup file onto a connected ISP light
- **THEN** the page asks for confirmation first, because it cannot tell whether the backup was taken from this light, and writes only after the user confirms

#### Scenario: Restore the session backup
- **WHEN** the user restores the backup read from the connected ISP light in this session
- **THEN** the page writes it without asking whether it belongs to this light

#### Scenario: Recover after a failed write and a reconnect
- **WHEN** a write to an ISP light fails because the pogo adapter slipped and the user reconnects the light
- **THEN** a new session starts with a new backup, and the backup taken before the failed write is still listed in the light's model group and can be restored

### Requirement: Locked ISP lights are reported
The system SHALL read the lock bits of an ISP light at connect. When they prevent reading memory, it
SHALL report the light as locked and SHALL NOT read a backup. After the user confirms that flash and
EEPROM will be lost without a backup, it SHALL unlock the light with a chip erase. It SHALL then
continue as with an erased light, with no backup.

#### Scenario: Read-protected ISP light
- **WHEN** an attiny85 whose lock bits prevent reading is connected through a USBasp
- **THEN** the page states that the light is locked, that no backup can be made, and offers to erase it after confirmation

#### Scenario: User confirms the erase
- **WHEN** the user confirms erasing a locked ISP light
- **THEN** the page erases it, reads the lock bits as unlocked, and offers flashing without a backup

#### Scenario: User declines
- **WHEN** the user declines erasing a locked ISP light
- **THEN** nothing is written and the light is unchanged

### Requirement: ISP support is marked experimental
The system SHALL mark the USBasp choice, ISP lights and their catalog entries as experimental until
reading and flashing have been confirmed on real hardware for that MCU.

#### Scenario: Unconfirmed MCU
- **WHEN** an attiny1634 light is connected and reading attiny1634 over a USBasp has not been confirmed on hardware
- **THEN** the device readout marks it as experimental

#### Scenario: Catalog entry of an experimental ISP MCU
- **WHEN** the catalog lists an attiny85 entry while attiny85 is experimental
- **THEN** the entry reads "Flash in browser (experimental)"
