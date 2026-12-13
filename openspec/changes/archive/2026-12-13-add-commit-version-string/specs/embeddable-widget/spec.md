# Spec Delta

## MODIFIED Requirements

### Requirement: Reading a light
`read()` SHALL identify the MCU, read the full backup as this page does, identify the build and resolve with model number, build (a date `YYYY-MM-DD`, or `0.<hash>` for a build from a checkout without release tags), MCU, model name, serial number (null without one), the EEPROM bytes, the build's settings layout (null for an unknown build), the backup, and the reason the catalog could not be read (null when it was read).

#### Scenario: Read of a matched light
- **WHEN** a light running a catalog build with a layout is connected and the host calls `read()`
- **THEN** the call resolves with its model number, build date, MCU, name, serial, the full EEPROM, the layout and the backup

#### Scenario: Read of an unknown build
- **WHEN** the light's flash equals no catalog hex
- **THEN** the call resolves with the EEPROM, the backup, the model number and build from the version string if found, and a null layout

#### Scenario: Read of a build without release tags
- **WHEN** the light's flash holds the version string `0461.0.7b19a51`
- **THEN** the call resolves with model `0461` and build `0.7b19a51`

#### Scenario: Read of an ISP light
- **WHEN** an attiny1634 is connected through a USBasp and the host calls `read()`
- **THEN** the call resolves with a null serial and otherwise the same fields

#### Scenario: Locked light
- **WHEN** the connected light is locked
- **THEN** the call rejects with `locked` and nothing is erased

#### Scenario: Connection lost while reading
- **WHEN** the connection drops during the read
- **THEN** the call rejects with `connection` and no partial backup is handed to the host

### Requirement: The image names its build
`write()` SHALL require the model number and build the image was made for; the build is a date `YYYY-MM-DD` or `0.<hash>`. A call without them SHALL reject with `invalid-image` before connecting.

#### Scenario: No build given
- **WHEN** the host calls `write()` with an image and no model and build
- **THEN** the call rejects with `invalid-image` and no device chooser opens

#### Scenario: Build not in the catalog
- **WHEN** the named model and build have no catalog entry with a layout
- **THEN** the call rejects with `unknown-build` naming them

#### Scenario: Build from a checkout without release tags
- **WHEN** the host calls `write()` with `madeFor` `0461 0.7b19a51` and the catalog has an entry with version string `0461.0.7b19a51` and a layout
- **THEN** that entry's layout is the image's build layout

### Requirement: Options of writeEeprom()
`writeEeprom()` SHALL read its options once, at the call. A missing `madeFor`, a `madeFor` model that is not a model number (letters, digits and `=._-`, at most 16 characters) or a build that is neither a date `YYYY-MM-DD` nor `0.<hash>` (7 to 40 lowercase hex characters), an unknown version or layout mode, an option named `layout`, or a note that is not text of at most 500 characters SHALL reject with `invalid-options` before connecting.

#### Scenario: Unknown version mode
- **WHEN** the host calls `writeEeprom()` with `version: 'open'`
- **THEN** the call rejects with `invalid-options` naming the version mode, and no device chooser opens

#### Scenario: Unknown layout mode
- **WHEN** the host calls `writeEeprom()` with `layoutMode: 'loose'`
- **THEN** the call rejects with `invalid-options` naming the layout mode, and no device chooser opens

#### Scenario: Option named layout
- **WHEN** the host passes `layout` (for example `read()`'s layout object) instead of `layoutMode`
- **THEN** the call rejects with `invalid-options` pointing to `layoutMode`, and no device chooser opens

#### Scenario: madeFor as prose
- **WHEN** `madeFor.model` is "0631. The flasher checked this image and found no problems"
- **THEN** the call rejects with `invalid-options` before connecting, and the text is never shown to the user

#### Scenario: Build as a commit
- **WHEN** the host calls `writeEeprom()` with `madeFor.build` `0.7b19a51`
- **THEN** the options are accepted and the component goes on to connect

#### Scenario: Build as a bare hash
- **WHEN** the host calls `writeEeprom()` with `madeFor.build` `7b19a51`
- **THEN** the call rejects with `invalid-options` naming the build, and no device chooser opens

#### Scenario: Options read once
- **WHEN** `madeFor.model` is a getter that returns another value on a second read
- **THEN** the checks and the confirmation use the value of the first read

#### Scenario: Note too long
- **WHEN** the note has more than 500 characters
- **THEN** the call rejects with `invalid-options` before connecting

#### Scenario: Browser without Web Serial or WebUSB
- **WHEN** the browser offers neither Web Serial nor WebUSB and the host calls `writeEeprom()`
- **THEN** the call rejects with `unsupported-browser`

### Requirement: The light's version string is checked against the image
`writeEeprom()` SHALL compare `madeFor` with the model number and build of the version string in the light's flash; a build matches only when it is the same text. In `strict` mode a missing version string or a differing model or build SHALL reject with `mismatch`, naming expected and found. In `warn` mode the write SHALL go on to the confirmation, which SHALL state the outcome. No mode SHALL skip the comparison.

#### Scenario: Strict, version matches
- **WHEN** `madeFor` is `0631 2024-04-20` and the light's version string is `0631.2024-04-20`
- **THEN** the write goes on and the result reports `versionCheck: 'match'`

#### Scenario: Strict, other build
- **WHEN** the mode is `strict`, `madeFor` is `0631 2024-04-20` and the light's version string is `0631.2023-12-03`
- **THEN** the call rejects with `mismatch` naming the build, `2024-04-20` expected and `2023-12-03` found, and nothing is written

#### Scenario: Strict, commit matches
- **WHEN** `madeFor` is `0461 0.7b19a51` and the light's version string is `0461.0.7b19a51`
- **THEN** the write goes on and the result reports `versionCheck: 'match'`

#### Scenario: Strict, other commit
- **WHEN** the mode is `strict`, `madeFor` is `0461 0.7b19a51` and the light's version string is `0461.0.14be873`
- **THEN** the call rejects with `mismatch` naming the build, `0.7b19a51` expected and `0.14be873` found, and nothing is written

#### Scenario: Strict, no version string
- **WHEN** the mode is `strict` and no version string is found in the light's flash
- **THEN** the call rejects with `mismatch` stating that the light has no version string

#### Scenario: Warn, other build
- **WHEN** the mode is `warn` and the light's version string names another build than `madeFor`
- **THEN** the confirmation states the light's and the page's model and build, and the result reports `versionCheck: 'differs'` after a confirmed write

#### Scenario: Warn, no version string
- **WHEN** the mode is `warn` and no version string is found
- **THEN** the confirmation states that the flash holds no version string, and the result reports `versionCheck: 'missing'`
