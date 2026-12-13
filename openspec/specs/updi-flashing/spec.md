# updi-flashing Specification

## Purpose

Writes a catalog hex to a connected UPDI flashlight through a guided workflow
(connect, backup, identify, offer, flash, verify) that blocks the common ways of
bricking a light.

## Requirements

### Requirement: Guided workflow order
The system SHALL guide the user through the steps Connect, Backup, Identify, Offer
update, Flash and Verify in this order, and SHALL show which step is active and which
are done.

#### Scenario: Normal update
- **WHEN** a user connects a supported, unlocked light with identifiable firmware
- **THEN** the page walks through all six steps and each step becomes available only after the previous one has succeeded

### Requirement: Serial UPDI connection in the browser
The system SHALL connect to the light through a serial UPDI adapter selected by the
user in the browser, without any locally installed software. Support SHALL be
determined by detecting the Web Serial API, not by browser name, except on Android
(see "UPDI adapter on Android"). A serial port the user
granted on an earlier visit and that is plugged in SHALL be reused without the port chooser,
as defined in `isp-flashing` ("The chosen adapter decides the protocol").

#### Scenario: Supported browser
- **WHEN** the page is opened in a browser that supports Web Serial
- **THEN** the user can choose "UPDI adapter (serial)", pick a serial port and connect

#### Scenario: Unsupported browser
- **WHEN** the page is opened in a browser without Web Serial support
- **THEN** the page states that in-browser flashing needs a browser with Web Serial (for example Chrome, Edge or a recent Firefox), and the catalog and downloads stay usable

#### Scenario: Android browser without WebUSB
- **WHEN** the page is opened on Android in a browser without WebUSB, whether or not it has Web Serial
- **THEN** the page states that flashing on Android needs a browser with WebUSB (for example Chrome), and the catalog and downloads stay usable

#### Scenario: Granted port plugged in
- **WHEN** the only previously granted adapter that is plugged in is a serial port and the user starts connecting
- **THEN** the page connects to it over UPDI without opening the port chooser

### Requirement: UPDI adapter on Android
On Android, the system SHALL reach a CH340 UPDI adapter (USB 1A86:7523) through WebUSB, because Android's Web Serial chooser does not list USB-serial adapters. Choosing "UPDI adapter (serial)" SHALL open a USB device chooser limited to the CH340. The adapter SHALL then work for every UPDI step as it does on desktop. Support on Android SHALL be determined by detecting WebUSB. Other USB-serial chips are not supported on Android.

#### Scenario: Choosing the adapter on Android
- **WHEN** on Android the user chooses "UPDI adapter (serial)"
- **THEN** a USB device chooser opens that lists only CH340 adapters, and no Bluetooth devices

#### Scenario: Flashing from Android
- **WHEN** on Android the user picks the CH340 pogo adapter and a supported UPDI light is attached
- **THEN** connect, backup, identify, flash, verify and settings writes work as on desktop

#### Scenario: Granted CH340 plugged in on Android
- **WHEN** on Android the only previously granted adapter that is plugged in is a CH340 that has stayed plugged in since it was granted, for example after a page reload, and the user starts connecting
- **THEN** the page connects to it over UPDI without opening a chooser

#### Scenario: CH340 replugged on Android
- **WHEN** on Android the CH340 was unplugged and plugged in again since it was granted, and the user starts connecting
- **THEN** the page does not reuse it without asking, and choosing "UPDI adapter (serial)" opens the USB device chooser again

#### Scenario: Adapter cannot be opened on Android
- **WHEN** on Android the CH340 cannot be opened, for example because another app or tab is using it
- **THEN** the page says that the UPDI adapter could not be opened and why, and the workflow returns to the connect step

#### Scenario: Desktop unchanged
- **WHEN** the page is opened in a desktop browser with Web Serial
- **THEN** "UPDI adapter (serial)" opens the Web Serial port chooser as before

### Requirement: Only MCU-compatible hex files can be flashed
The system SHALL refuse to flash a hex whose catalog MCU differs from the MCU detected
from the device signature.

#### Scenario: MCU mismatch
- **WHEN** the user tries to flash an attiny1616 hex onto an avr32dd20 device
- **THEN** flashing is refused and both MCU types are shown

### Requirement: Flashing a different model needs explicit confirmation
The system SHALL offer the hex of the identified model by default and SHALL require an
explicit confirmation that names both model numbers before flashing a hex of another
model with the same MCU.

#### Scenario: Other model selected
- **WHEN** the identified model is `0451` and the user selects the hex for `0452`
- **THEN** the page warns that the models differ, names both, and flashes only after the user confirms

### Requirement: Flash is verified after writing
After writing, the system SHALL read back the flash and compare it with the hex
content, and SHALL report success only if they are identical.

#### Scenario: Verify passes
- **WHEN** the read-back flash equals the written hex content
- **THEN** the page reports a successful update and the flashed model and release

#### Scenario: Verify fails
- **WHEN** the read-back flash differs from the hex content
- **THEN** the page reports the failure, keeps the backup available, and offers to retry the write or restore the backup

### Requirement: Fuses are not changed
The system SHALL NOT write fuses as part of an update or restore.

#### Scenario: Update leaves fuses untouched
- **WHEN** an update completes
- **THEN** the fuse values read afterwards equal the fuse values in the backup

### Requirement: Locked devices need an explicit erase path
For a locked device, the system SHALL allow flashing only after the user explicitly
confirms a chip erase without backup and selects the model manually.

#### Scenario: User accepts erase without backup
- **WHEN** a locked device is detected and the user confirms that flash and EEPROM will be erased without backup
- **THEN** the device is unlocked by chip erase, manual model selection limited to the detected MCU is shown, and the normal flash and verify steps follow

#### Scenario: User declines
- **WHEN** the user does not confirm the erase
- **THEN** nothing is written to the device

### Requirement: Interrupted flashing is recoverable
The system SHALL keep the backup and the selected hex available after a failed or
interrupted write so the user can reconnect and retry, but only while the reconnected
device is the same chip (same MCU and serial number).

#### Scenario: Connection lost during write
- **WHEN** the connection drops while flashing
- **THEN** the page reports the interruption and, after reconnecting, offers to flash the selected hex again or restore the backup

#### Scenario: Another chip of the same type after reconnect
- **WHEN** after an interruption the user reconnects to a device with the same MCU but a different serial number
- **THEN** the session backup and selection are discarded, the page states that a different light is connected, and a new backup of that light is read before flashing is enabled

#### Scenario: Chip identity unknown after reconnect
- **WHEN** the serial number of the reconnected device cannot be read
- **THEN** the session is treated as belonging to a different chip and a new backup is required

### Requirement: Adapter and wiring guidance
The page SHALL describe which adapter each light needs: UPDI lights a serial UPDI adapter
(including a plain USB-serial adapter with a series resistor and the thefreeman UPDI pogo
adapter), ISP lights (attiny85, attiny1634) a USBasp such as the classic Hank/Emisar kit.
It SHALL state that a USBasp cannot flash UPDI lights and a serial UPDI adapter cannot flash ISP lights.

#### Scenario: User checks hardware requirements
- **WHEN** the user opens the hardware help
- **THEN** the supported adapter types are shown per light type, the USBasp is listed for ISP lights with a link to its driver guidance, and it is marked as not usable for UPDI lights

### Requirement: Link state is shown on the workflow frame
While a light is connected, the workflow frame SHALL show a status line directly under the device readout. It states the link ("UPDI connected" or "USBasp connected") with a lamp and the backup state of this session. The line SHALL stay in the same place across all steps.

#### Scenario: Connected light, backup kept
- **WHEN** a light is connected and its backup has been read and kept in this browser
- **THEN** the status line shows "UPDI connected" and "kept in this browser" with lamps and words, directly under the readout

#### Scenario: ISP light connected
- **WHEN** an ISP light is connected through a USBasp and its backup has been read
- **THEN** the status line shows "USBasp connected" and that the backup is kept in this browser by model (or, without a model number, that it is not kept), with the ZIP save state

#### Scenario: Step change
- **WHEN** the workflow moves from the firmware choice to flashing
- **THEN** the status line stays in the same position and keeps its content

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
