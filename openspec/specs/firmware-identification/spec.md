# firmware-identification Specification

## Purpose

Determines what hardware and which Anduril build a connected flashlight has, so the
page can say "this is the hex for your device" instead of leaving the choice to the user.

## Requirements

### Requirement: MCU type from device signature
The system SHALL identify the MCU type of a connected device from its signature bytes before any
memory is read or written: from the UPDI signature for a serial UPDI adapter, and from the ISP
signature (`1E 93 0B` attiny85, `1E 94 12` attiny1634) for a USBasp.

#### Scenario: Supported MCU
- **WHEN** a device with an attiny1616 or avr32dd20 signature is connected
- **THEN** the page shows the MCU type and continues to the backup step

#### Scenario: Supported ISP MCU
- **WHEN** a device with an attiny85 or attiny1634 signature is connected through a USBasp
- **THEN** the page shows the MCU type and continues to the backup step

#### Scenario: Unsupported or unknown MCU
- **WHEN** the signature does not belong to an MCU used by any catalog entry
- **THEN** the page shows the raw signature, states that the device is not supported, and offers no flashing

#### Scenario: No response
- **WHEN** the device does not answer on UPDI
- **THEN** the page reports that no device was found and lists likely causes (wiring, adapter, power, pogo contact)

#### Scenario: No response over ISP
- **WHEN** the USBasp reports that the target does not answer
- **THEN** the page reports it as defined in `isp-flashing` ("Target not answering is reported as a contact problem")

### Requirement: Model number and build date from the backup
The system SHALL search the flash backup for an Anduril version string: `<model>.<YYYY-MM-DD>`
with an optional development suffix `+N`, `#N` or `+N#N`; `<model>.0.<hash>` (no release tag,
7 to 40 lowercase hex characters); or legacy `<YYYYMMDD><model>`. It SHALL report the model
number and build. A legacy string SHALL count only with a valid date and a model number listed
in the selected release.

#### Scenario: Release build
- **WHEN** the flash backup contains `0453.2026-10-26`
- **THEN** the page reports model number `0453` and build date `2026-10-26`

#### Scenario: Development build
- **WHEN** the flash backup contains `0452.2025-07-07+158#1`
- **THEN** the page reports model `0452`, build date `2025-07-07` and marks the firmware as a development build

#### Scenario: Development build without dirty flag
- **WHEN** the flash backup contains `0461.2023-12-03+158` followed by a byte that is not a digit
- **THEN** the page reports model `0461`, build date `2023-12-03`, marks the firmware as a development build with suffix `+158`, and the reported version string is `0461.2023-12-03+158`

#### Scenario: Build from a checkout without release tags
- **WHEN** the flash backup contains `0461.0.7b19a51` (as loneoceans' Lume X1 hex files do)
- **THEN** the page reports model number `0461`, build `0.7b19a51` and commit `7b19a51`, and no build date

#### Scenario: Commit form with too short a hash
- **WHEN** the flash backup contains `0461.0.7b19a` and no other version string
- **THEN** no version string is reported

#### Scenario: Legacy version string
- **WHEN** the flash backup contains `202112130113` and model `0113` is listed in the selected release
- **THEN** the page reports model number `0113` and build date `2021-12-13`

#### Scenario: Twelve digits that are not a version
- **WHEN** the flash backup contains twelve digits whose date is invalid or whose last four digits are not a model of the selected release
- **THEN** they are not reported as a version string

#### Scenario: Several candidate strings
- **WHEN** more than one distinct version string is found
- **THEN** no model is chosen automatically and the candidates are shown to the user

#### Scenario: No version string found
- **WHEN** no version string is found (for example older Anduril versions or non-Anduril firmware)
- **THEN** the page states that the firmware could not be identified and falls back to manual model selection

#### Scenario: Empty flash
- **WHEN** every byte of the flash backup is `0xFF` (for example after an interrupted update)
- **THEN** the page states that the flash is empty and no firmware is installed, does not report the firmware as unidentified, and falls back to manual model selection limited to the detected MCU; instead of the Version Check hint (an empty light cannot blink its model number) it points to the model number in the file name of an earlier backup

### Requirement: Identification is cross-checked with the MCU
The system SHALL accept an identified model only if the catalog's MCU for that model
matches the MCU detected from the signature.

#### Scenario: Model and MCU agree
- **WHEN** the backup identifies model `0453` and the signature is avr32dd20
- **THEN** the model is accepted as identified

#### Scenario: Model and MCU disagree
- **WHEN** the backup identifies a model whose catalog MCU differs from the detected MCU
- **THEN** the identification is rejected with a warning and the page falls back to manual model selection

### Requirement: Matching catalog entry is offered
For an identified model, the system SHALL show the catalog entry with the same model
number from the selected release and compare the installed build date with the
release date. A build without a date SHALL be reported as of unknown age, never as up to date.

#### Scenario: Newer release available
- **WHEN** the installed build date is older than the selected release
- **THEN** the page shows "update available" with both dates and the matching hex

#### Scenario: Already up to date
- **WHEN** the installed build date equals or is newer than the selected release
- **THEN** the page states that the light is up to date and still allows reflashing the matching hex

#### Scenario: Build without a date
- **WHEN** the installed build is `0.14be873` (commit form) and the selected release has a hex for its model
- **THEN** the page states that the build's age cannot be compared with the release, names commit `14be873` and the release, and offers the matching hex; it does not state that the light is up to date

#### Scenario: Model not in the selected release
- **WHEN** the identified model number has no hex in the selected release
- **THEN** the page states this and offers no automatic update

### Requirement: Manual model selection is limited to the detected MCU
When manual selection is needed, the system SHALL offer only catalog entries whose MCU
matches the detected MCU and SHALL point the user to the Version Check function of the
light (15+ clicks from Off) to read the model number.

#### Scenario: Manual selection
- **WHEN** identification fails on an attiny1616 device
- **THEN** only attiny1616 catalog entries can be selected and the Version Check hint is shown

### Requirement: Chip identity from the factory serial number
The system SHALL read the factory serial number from the signature row of an unlocked
UPDI device at connect (avr32dd20: 16 bytes at `0x1110`; attiny1616: 10 bytes at `0x1103`)
and SHALL identify the chip by MCU type plus serial number. ISP MCUs (attiny85, attiny1634)
have no factory serial number; none is read for them.

#### Scenario: Unlocked device connects
- **WHEN** an unlocked attiny1616 or avr32dd20 connects
- **THEN** its serial number is read before the backup starts and is shown in the device readout

#### Scenario: Locked device
- **WHEN** a locked device connects
- **THEN** no serial number is read and the device readout shows none

#### Scenario: Serial number unreadable
- **WHEN** the serial number read fails or returns only `0xFF` bytes
- **THEN** the page reports that the chip cannot be identified, the backup is still read and offered for download, and it is not stored in the library

#### Scenario: ISP light connects
- **WHEN** an attiny85 or attiny1634 light connects through a USBasp
- **THEN** no serial number is read, the device readout shows none, the page states that this MCU has no serial number (not that reading it failed), and the backup is read, offered for download and stored in the library under its model number (see backup-library)

#### Scenario: Same chip after a driver swap
- **WHEN** the driver of a light is moved into another flashlight body and connected
- **THEN** it is identified as the same chip, because the serial number belongs to the MCU
