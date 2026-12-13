## ADDED Requirements

### Requirement: Writing an image the host answers for
The component SHALL offer `writeEeprom()`, taking an EEPROM image, the model and build it was made for (`madeFor`), and optionally a note, a version mode (`strict` or `warn`, default `strict`), a layout mode (`layoutMode`: `enforce`, `advise` or `skip`, default `advise`), required values and an adapter. An image that is not Intel HEX text or bytes SHALL reject with `invalid-image` before connecting.

#### Scenario: Minimal call
- **WHEN** the host calls `writeEeprom({ eeprom, madeFor: { model: '0631', build: '2024-04-20' } })`
- **THEN** the component treats the version mode as `strict` and the layout mode as `advise`, and goes on to connect

### Requirement: Options of writeEeprom()
`writeEeprom()` SHALL read its options once, at the call. A missing `madeFor`, a `madeFor` model that is not a model number (letters, digits and `=._-`, at most 16 characters) or a build that is not a date `YYYY-MM-DD`, an unknown version or layout mode, an option named `layout`, or a note that is not text of at most 500 characters SHALL reject with `invalid-options` before connecting.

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

#### Scenario: Options read once
- **WHEN** `madeFor.model` is a getter that returns another value on a second read
- **THEN** the checks and the confirmation use the value of the first read

#### Scenario: Note too long
- **WHEN** the note has more than 500 characters
- **THEN** the call rejects with `invalid-options` before connecting

#### Scenario: Browser without Web Serial or WebUSB
- **WHEN** the browser offers neither Web Serial nor WebUSB and the host calls `writeEeprom()`
- **THEN** the call rejects with `unsupported-browser`

### Requirement: The same safeguards as write()
`writeEeprom()` SHALL follow the rules of `write()` for connecting, one operation at a time, required values, the backup before a write and its handover to the host, the keep hook, an unreachable catalog (`catalog`, in layout mode `enforce`), the user's trusted confirmation, cancelling, and reading the EEPROM again after the confirmation (`light-changed`).

#### Scenario: Backup before the host-layout write
- **WHEN** the host calls `writeEeprom()` with no backup in the session
- **THEN** a full backup is read and the `backup` event dispatched, and the keep hook awaited, before the confirmation appears

#### Scenario: Required build
- **WHEN** the host calls `writeEeprom()` requiring build `2024-04-20` and the light runs `2023-12-03`
- **THEN** the call rejects with `mismatch` naming the build, whatever the version and layout modes

#### Scenario: Catalog offline
- **WHEN** the catalog cannot be read during `writeEeprom()` in layout mode `enforce`
- **THEN** the call rejects with `catalog` and nothing is written

#### Scenario: Light changed after the confirmation
- **WHEN** the EEPROM read after the user pressed "write" differs from the one the write was planned from
- **THEN** nothing is written, the session backup is dropped and the call rejects with `light-changed`

### Requirement: The light's version string is checked against the image
`writeEeprom()` SHALL compare `madeFor` with the model number and build date of the version string in the light's flash. In `strict` mode a missing version string or a differing model or build SHALL reject with `mismatch`, naming expected and found. In `warn` mode the write SHALL go on to the confirmation, which SHALL state the outcome. No mode SHALL skip the comparison.

#### Scenario: Strict, version matches
- **WHEN** `madeFor` is `0631 2024-04-20` and the light's version string is `0631.2024-04-20`
- **THEN** the write goes on and the result reports `versionCheck: 'match'`

#### Scenario: Strict, other build
- **WHEN** the mode is `strict`, `madeFor` is `0631 2024-04-20` and the light's version string is `0631.2023-12-03`
- **THEN** the call rejects with `mismatch` naming the build, `2024-04-20` expected and `2023-12-03` found, and nothing is written

#### Scenario: Strict, no version string
- **WHEN** the mode is `strict` and no version string is found in the light's flash
- **THEN** the call rejects with `mismatch` stating that the light has no version string

#### Scenario: Warn, other build
- **WHEN** the mode is `warn` and the light's version string names another build than `madeFor`
- **THEN** the confirmation states the light's and the page's model and build, and the result reports `versionCheck: 'differs'` after a confirmed write

#### Scenario: Warn, no version string
- **WHEN** the mode is `warn` and no version string is found
- **THEN** the confirmation states that the flash holds no version string, and the result reports `versionCheck: 'missing'`

### Requirement: Layout mode enforce
In layout mode `enforce`, the flasher's layout SHALL be known and the image SHALL pass its checks. A build not in the catalog with a layout SHALL reject with `unknown-build` after the version check. A known build SHALL get the checks of `write()` and the outside-block check; each failure SHALL reject in either version mode, and otherwise the confirmation SHALL list the changes by meaning.

#### Scenario: Enforce, unknown build
- **WHEN** the layout mode is `enforce` and the light's build is not in the catalog with a layout
- **THEN** the call rejects with `unknown-build` naming how the light was identified, and nothing is written

#### Scenario: Known light, image out of range
- **WHEN** the layout mode is `enforce`, the light runs a catalog build with a layout and the image holds a value outside its field's range
- **THEN** the call rejects with `invalid-image` naming the field and value, even in version mode `warn`

#### Scenario: Known light, madeFor unknown to the catalog
- **WHEN** the layout mode is `enforce`, the light runs a catalog build with a layout and `madeFor` names a build the catalog does not have
- **THEN** the image is checked against the light's layout and the confirmation lists the changes by meaning

#### Scenario: Known light, layouts disagree
- **WHEN** the light's layout and the layout of the `madeFor` build differ
- **THEN** the call rejects with `mismatch` stating the first difference, and nothing is written

#### Scenario: Known light, result
- **WHEN** a write to a light with a known layout is verified
- **THEN** the result reports `layoutChecked: true`, the changes by meaning and the changed bytes

### Requirement: Attribution in the confirmation by meaning
When `writeEeprom()` writes by meaning, the confirmation SHALL state above the changes that the page's host name says the image is for its `madeFor` model and build, the version line when the version check did not match, and the host's note.

#### Scenario: Known light, attribution and note
- **WHEN** a write by meaning is confirmed for a page served from `example.org` with `madeFor` `0281 2026-10-26` and a note
- **THEN** the confirmation is headed "Write 1 setting from example.org to the light?", states "example.org says these settings are for firmware 0281 2026-10-26" and shows the note under "Note from example.org:" above the changes

### Requirement: Layout mode advise
In layout mode `advise`, the default, `writeEeprom()` SHALL run the checks of `enforce` without rejecting. When all pass, it SHALL proceed as in `enforce`. When one fails, the catalog cannot be read, or the build is not in the catalog with a layout, it SHALL write the image without the flasher's layout, show each such finding in the confirmation as a warning, and list them in the result's `layoutWarnings`.

#### Scenario: Known light, value out of range
- **WHEN** the layout mode is `advise`, the light runs a catalog build with a layout and the image holds a value outside its field's range
- **THEN** the confirmation lists the out-of-range value as a warning above the changed bytes, and after a confirmed write the result reports `layoutChecked: false` and the warning in `layoutWarnings`

#### Scenario: Known light, checks pass
- **WHEN** the layout mode is `advise` and the image passes every check against the light's layout
- **THEN** the confirmation lists the changes by meaning, as in `enforce`

#### Scenario: Known light, layouts disagree
- **WHEN** the layout mode is `advise` and the layout of the `madeFor` build differs from the light's in the aux colours
- **THEN** the confirmation warns that these settings were made for firmware {madeFor}, which stores the aux colours differently from the light's firmware, so they may come out wrong, without listing the layouts' internal names

#### Scenario: Catalog offline
- **WHEN** the layout mode is `advise` and the catalog cannot be read
- **THEN** the confirmation states that the flasher's firmware list could not be loaded and offers the changed bytes

#### Scenario: Advise, unknown build
- **WHEN** the layout mode is `advise` and the light's build is not in the catalog with a layout
- **THEN** the confirmation states, styled as a warning, "The flasher does not know where this firmware keeps its settings, so it cannot check what {host} changes. Write only if you trust {host}.", with how the light was identified, and after a confirmed write the result lists "the flasher has no settings layout for this firmware" in `layoutWarnings`

### Requirement: Layout mode skip
In layout mode `skip`, `writeEeprom()` SHALL write every light without the flasher's layout, whether or not its build is in the catalog with a layout, and SHALL NOT reject because the catalog cannot be read. The version check, the backup, the trusted confirmation, the re-read, writing changed bytes only and the read-back SHALL apply as in the other modes.

#### Scenario: Known light
- **WHEN** the layout mode is `skip` and the light runs a catalog build with a layout
- **THEN** the confirmation offers the changed bytes with no line about the flasher's layout or checks, only a neutral hint how the light was identified ("Identified as 0281 hank-lume-x1, release r2026-10-26.")

#### Scenario: Catalog offline
- **WHEN** the layout mode is `skip` and the catalog cannot be read
- **THEN** the call goes on to the confirmation, identifying the light by its version string

#### Scenario: Version still checked
- **WHEN** the layout mode is `skip`, the version mode `strict` and the light's version string names another build than `madeFor`
- **THEN** the call rejects with `mismatch` naming the build

### Requirement: Writing without a layout of the flasher
When the light's build is not in the catalog with a layout (in layout modes `advise` and `skip`), or the layout mode sends it there, `writeEeprom()` SHALL take the image as bytes from EEPROM address 0 without interpreting them. Bytes the image does not cover SHALL be kept. An image larger than the light's EEPROM SHALL reject with `invalid-image`. When no byte differs, the call SHALL resolve without asking and without writing.

#### Scenario: Older release unknown to the catalog
- **WHEN** the light runs 0631 r2024-04-20, which the catalog has no layout for, and the image changes three bytes
- **THEN** the confirmation offers to write three bytes

#### Scenario: Image shorter than the EEPROM
- **WHEN** the image is an Intel HEX file covering only the first 64 bytes
- **THEN** bytes beyond them keep their values on the light

#### Scenario: Image too large
- **WHEN** the image has more bytes than the light's EEPROM
- **THEN** the call rejects with `invalid-image` stating the sizes, before the user is asked

#### Scenario: Nothing differs
- **WHEN** the image equals the light's EEPROM where it has bytes
- **THEN** the call resolves with no changed bytes, without asking and without writing

### Requirement: Partial images and bytes outside the settings block
In every layout mode, bytes the image does not cover SHALL keep the light's values. On a known build, the checks SHALL run on the image laid over the light's EEPROM, and an image that changes bytes outside the build's settings block SHALL fail them (`invalid-image` in `enforce`, a warning in `advise`).

#### Scenario: Partial image on a known build
- **WHEN** the light runs a catalog build with a layout and the image is one Intel HEX record changing one setting
- **THEN** in layout modes `enforce` and `advise` the confirmation lists that one change by meaning, with no warning

#### Scenario: Bytes outside the settings block
- **WHEN** the light runs a catalog build with a layout and the image also changes a byte after the settings block
- **THEN** in `enforce` the call rejects with `invalid-image` naming the offset; in `advise` the confirmation states it as a warning and offers every changed byte, including that one

### Requirement: Confirmation of a write without the flasher's layout
Before writing without its own layout, the component SHALL show, in this order: byte count and host name; the host's claim of `madeFor`; the light's version when it did not match; in `advise` one layout line, in `skip` none; how the light was identified; the note as plain text, or that there is none; the changed offsets; how to get back to the current settings. It SHALL write only after a trusted press of "write".

#### Scenario: Attribution and layout line for an unknown build
- **WHEN** the page is served from `example.org`, the layout mode is `advise`, `madeFor` is `0631 2024-04-20` and the flasher has no layout for the light's build
- **THEN** the confirmation states "example.org says these settings are for firmware 0631 2024-04-20", not styled as a warning, and "The flasher does not know where this firmware keeps its settings, so it cannot check what example.org changes. Write only if you trust example.org.", styled as a warning, before the bytes

#### Scenario: Layout mode skip on a known build
- **WHEN** the layout mode is `skip` and the light runs 0281 hank-lume-x1 from release r2026-10-26, which has a layout in the catalog
- **THEN** the confirmation has no layout line and states only "Identified as 0281 hank-lume-x1, release r2026-10-26.", not styled as a warning

#### Scenario: Layout mode advise after failed checks
- **WHEN** the layout mode is `advise` and a check against the light's layout failed
- **THEN** the confirmation states that the flasher found problems with these settings for that catalog build, lists each failure by the setting's readable name (e.g. "Ramp style = 7 is out of range (one of 0, 1)"), says "Write only if {host} told you to expect this.", and styles them as a warning

#### Scenario: Host note with markup
- **WHEN** the note is `<b>ramp</b> ceiling 150 → 120`
- **THEN** the confirmation shows the note as that literal text under "Note from {host name}:"

#### Scenario: How the light was identified
- **WHEN** the layout mode is `skip` and the light's flash equals a catalog hex that has no layout
- **THEN** the confirmation states only "Identified as {model} {name}, release {tag}.", not styled as a warning

#### Scenario: No note
- **WHEN** the host gives no note
- **THEN** the confirmation states "{host} did not say what this changes."

#### Scenario: Getting back
- **WHEN** the backup was neither saved as a ZIP nor kept by the page
- **THEN** the confirmation asks the user to press "save ZIP" first, says the backup is kept only while the page is open, and that a factory reset restores the firmware's defaults, not the user's settings

#### Scenario: Script presses the key
- **WHEN** a script dispatches a click on the "write" key of this confirmation
- **THEN** nothing is written

### Requirement: Arming the write key
The "write" key of a confirmation of `writeEeprom()` SHALL NOT be pressable until a moment (0.7 s) after the confirmation appeared.

#### Scenario: Double click on the host's button
- **WHEN** the user's second click of a double click lands on the "write" key right after the confirmation appeared
- **THEN** nothing is written, and the key works after the moment has passed

### Requirement: Naming the page and marking problems
The confirmations of `writeEeprom()` SHALL name the page by the document's host name (`location.hostname`), or "this page" when it has none. Only lines that report a problem, a version that did not match, failed checks and (layout mode `advise`) a build the flasher has no layout for, SHALL be styled as warnings.

#### Scenario: Version differs
- **WHEN** the version mode is `warn` and the light runs 0631 2023-12-03 while `madeFor` is 0631 2024-04-20
- **THEN** a warning line states "Your light runs different firmware: 0631 2023-12-03." and the page's build is stated once, in the attribution line

#### Scenario: Cancel is not a fault
- **WHEN** the user presses cancel in a confirmation
- **THEN** the call rejects with `cancelled` and the component shows it as a plain notice, not as an error

#### Scenario: Page without a host name
- **WHEN** the document has no host name (e.g. opened from a file)
- **THEN** the confirmation says "this page" where it would name the host

### Requirement: Writing and verifying bytes without a layout
After the confirmation, the component SHALL write only the bytes that differ, the lowest offset last, then read the whole EEPROM back and compare it with the light's EEPROM changed by the image. It SHALL resolve with the changed bytes, `layoutChecked: false`, the version check outcome and the read-back, or reject with `verify` naming the first differing offset.

#### Scenario: Successful byte write
- **WHEN** a confirmed write of three bytes completes and the read-back matches
- **THEN** the call resolves with the three offsets with old and new values, `layoutChecked: false` and the read-back, and the component shows the bytes written and verified

#### Scenario: Never-saved light
- **WHEN** the light's EEPROM is blank and the image holds a settings block with its marker at its lowest offset
- **THEN** every differing byte is written, the marker last, and the whole EEPROM is verified

#### Scenario: Read-back differs
- **WHEN** the read-back differs from the intended EEPROM
- **THEN** the call rejects with `verify` naming the first differing offset, and the component points to the backup taken before the write

#### Scenario: Connection lost while writing
- **WHEN** the connection drops during the byte write
- **THEN** the call rejects with `connection`, and the component tells the user to reconnect and that the backup holds the previous EEPROM

## MODIFIED Requirements

### Requirement: Example integration
The site SHALL publish an example page that uses the component as a host would, with a read button that shows the result, a write that takes an EEPROM file and the build it was made for, and a write of an EEPROM file whose layout the page answers for, with a choice of the version mode and the layout mode.

#### Scenario: Example works from the published site
- **WHEN** the example page is opened from the published site with a UPDI light connected
- **THEN** reading shows the light's model, build and settings layout, and writing an edited EEPROM file goes through the confirmation and verifies

#### Scenario: Host-layout write from the example
- **WHEN** the example page writes an edited EEPROM file with `writeEeprom()` to a light whose build the catalog has no layout for
- **THEN** in the default layout mode `advise` the confirmation shows the attribution, the warning that the flasher does not know the firmware's settings and the changed bytes, and the write verifies
