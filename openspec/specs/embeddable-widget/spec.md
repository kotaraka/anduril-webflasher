# embeddable-widget Specification

## Purpose

Lets other web pages read an Anduril light and write its settings through one embeddable
component, with the same safety rules as this page's own settings write.

## Requirements

### Requirement: Loading the component
The system SHALL publish the component as one ES module at a versioned path of the site. A host page SHALL need only a module script tag and the `<anduril-light>` element. By default the component SHALL load catalog data from the site it was loaded from; a `catalog` attribute SHALL override that base URL.

#### Scenario: Minimal integration
- **WHEN** a page on another origin includes the module from `widget/v1/` and an `<anduril-light>` element
- **THEN** the element shows the panel display with "no device" and a connect key, without further setup by the host

#### Scenario: Catalog from a mirror
- **WHEN** the element has a `catalog` attribute naming another base URL
- **THEN** releases, manifests, hex files and layouts are fetched from that base URL

#### Scenario: Browser without Web Serial or WebUSB
- **WHEN** the browser offers neither Web Serial nor WebUSB
- **THEN** the element says which browsers are needed, and `read()` and `write()` reject with `unsupported-browser`

### Requirement: Versioned contract
Within one version path the component SHALL change only additively: new optional parameters, result fields, events and error codes. The catalog paths and layout format it reads SHALL be kept compatible for as long as that version is published. A breaking change SHALL get a new version path, and earlier paths SHALL stay published.

#### Scenario: Host on v1 after a later release
- **WHEN** a v2 of the component is published
- **THEN** a host loading `widget/v1/` keeps working with the same API and results

### Requirement: Connecting a light
The component SHALL connect over a serial UPDI adapter or a USBasp, using an adapter already granted as this page does, and SHALL open the browser's device chooser only on a user gesture. `read()` and `write()` SHALL accept an optional adapter (`updi` or `usbasp`). A call with a gesture SHALL open the chooser of the given adapter, or of the only one the browser supports; when the browser supports both and none is given, the component SHALL show its connect keys. A call without a gesture SHALL wait for the user to press the component's connect key.

#### Scenario: Call from the host's click handler
- **WHEN** the host calls `read({ adapter: 'usbasp' })` inside its own button's click handler and no adapter is granted yet
- **THEN** the browser's USB device chooser opens without a second click

#### Scenario: Both adapters possible, none named
- **WHEN** the browser has Web Serial and WebUSB, no adapter is granted, and the host calls `read()` inside its click handler without an adapter
- **THEN** the component shows its connect keys and the call completes after the user presses one

#### Scenario: Call without a gesture
- **WHEN** the host calls `read()` outside a user gesture and no adapter is granted yet
- **THEN** the component shows the connect key and the call completes after the user presses it

#### Scenario: Chooser closed
- **WHEN** the user closes the device chooser without choosing
- **THEN** the call rejects with `no-adapter`

#### Scenario: No light on the adapter
- **WHEN** the adapter opens but no light answers
- **THEN** the call rejects with `no-light` and the component shows the same advice as this page

### Requirement: One operation at a time
The component SHALL run one operation at a time. A call made while another runs SHALL reject with `busy` and SHALL NOT affect the running one.

#### Scenario: Second call
- **WHEN** the host calls `write()` while a `read()` is still reading
- **THEN** the `write()` rejects with `busy` and the `read()` completes normally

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

### Requirement: Host requirements narrow the accepted lights
`read()` and `write()` SHALL accept optional required values for model number, MCU, build and serial number. When a given value differs from the light's, the call SHALL reject with `mismatch` naming the field, the expected and the found value. Required values SHALL NOT relax any other check.

#### Scenario: Wrong model on read
- **WHEN** the host calls `read()` requiring model `0461` and the light is a `0281`
- **THEN** the call rejects with `mismatch` naming the model, and the EEPROM is not handed to the host

#### Scenario: Required build on write
- **WHEN** the host calls `write()` requiring build `2026-10-26` and the light runs `2026-09-12`, even with an identical layout
- **THEN** the call rejects with `mismatch` naming the build, and nothing is written

### Requirement: Backup before a write
`write()` SHALL write only after a full backup of the connected light has been read in the current session and handed to the host. A backup from an earlier `read()` SHALL be reused only while the same connection is open and MCU, signature and serial number are unchanged.

#### Scenario: Write after read
- **WHEN** the host calls `read()` and then `write()` without the light being disconnected
- **THEN** no second backup is read

#### Scenario: Write without read
- **WHEN** the host calls `write()` with no backup in the session
- **THEN** the component reads and hands over a backup before it checks the image

#### Scenario: Another light connected
- **WHEN** the light was disconnected after `read()` and a light is connected for `write()`
- **THEN** a new backup is read before anything is written

### Requirement: The light is checked again before writing
After the user confirms a write and before any byte is written, the component SHALL read the light's EEPROM again and compare it with the EEPROM the write was planned from. When they differ, it SHALL write nothing, drop the session backup and reject with `light-changed`.

#### Scenario: Another ISP light on the clip
- **WHEN** the host called `read()` on an attiny85 through a USBasp, the clip is moved to another attiny85 with other settings, and the host calls `write()`
- **THEN** after the user presses "write" the call rejects with `light-changed`, nothing is written, and the next call reads a new backup

#### Scenario: Light unchanged
- **WHEN** the EEPROM read again equals the one the write was planned from
- **THEN** the write proceeds

### Requirement: Catalog not reachable
When the catalog cannot be read, `write()` SHALL reject with `catalog`, and `read()` SHALL resolve with the backup, a null layout and the reason.

#### Scenario: Catalog offline on read
- **WHEN** the catalog base answers with an error while a light is read
- **THEN** `read()` resolves with the EEPROM, the backup, a null layout and a non-null `catalogError`

#### Scenario: Catalog offline on write
- **WHEN** the catalog cannot be read during `write()`
- **THEN** the call rejects with `catalog` and nothing is written

### Requirement: The backup is handed to the host
The component SHALL dispatch a `backup` event when a backup completes, before any write, carrying the backup, its ZIP file name and a way to get the ZIP bytes. The component SHALL itself store nothing in the browser and send nothing to any server.

#### Scenario: Host listens
- **WHEN** a backup completes
- **THEN** a `backup` event is dispatched whose ZIP has the same contents as a ZIP saved by this page

#### Scenario: Nothing stored
- **WHEN** a session of `read()` and `write()` ends
- **THEN** the component has written nothing to IndexedDB, localStorage or any other browser storage, and has made no request except catalog fetches

### Requirement: Host keeping a backup
When the host provides a keep hook, the component SHALL call it with each new backup and wait for it before asking the user to confirm a write. A result SHALL show as the keep lamp's word; a failure SHALL show as a fault with its message. Neither SHALL block the write.

#### Scenario: Hook succeeds
- **WHEN** the host's keep hook resolves with "kept on server"
- **THEN** the keep lamp shows "kept on server" before the confirmation appears

#### Scenario: Hook fails
- **WHEN** the host's keep hook throws
- **THEN** the keep lamp shows a fault with the message, and the user can still confirm the write

### Requirement: Saving the backup in the component
The component SHALL always offer a "save ZIP" key for the session backup and SHALL show whether it was saved in this session.

#### Scenario: Host keeps nothing
- **WHEN** the host has no keep hook and no `backup` listener
- **THEN** the user can save the backup as a ZIP from the component, and the ZIP lamp shows "ZIP not saved" until they do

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

### Requirement: Image and light must agree in meaning
`write()` SHALL write only when the light's build is a catalog build with a layout and that layout and its build facts equal those of the build the image was made for: EEPROM start, settings size, every field's name, offset, size and type, ramp size, channel modes, strobe modes and aux patterns and colours. Defaults SHALL NOT be compared.

#### Scenario: Same layout, other release
- **WHEN** the image was made for 0461 r2026-09-12 and the light runs 0461 r2026-10-26 with an equal layout and equal facts
- **THEN** the write proceeds to the confirmation

#### Scenario: Different layout
- **WHEN** the light's layout differs from the image's build layout
- **THEN** the call rejects with `mismatch` stating the first differing field, and nothing is written

#### Scenario: Same layout, different channel modes
- **WHEN** the layouts are equal but the light's build has other channel modes
- **THEN** the call rejects with `mismatch` naming the channel modes

#### Scenario: Layout without build facts
- **WHEN** the image's build layout or the light's has no build facts
- **THEN** the call rejects with `mismatch`, and nothing is written

#### Scenario: Unknown build on the light
- **WHEN** the light's flash equals no catalog hex with a layout
- **THEN** the call rejects with `unknown-build`, and the backup has still been handed to the host

### Requirement: Image format and content
`write()` SHALL accept the image as Intel HEX text or bytes starting at EEPROM address 0, covering at least the settings block. The marker byte SHALL be present and every value SHALL lie in its field's range. Otherwise the call SHALL reject with `invalid-image` listing the problems, before the user is asked to confirm.

#### Scenario: Image from an EEPROM editor
- **WHEN** the image is an Intel HEX file of the whole EEPROM with the marker and valid values
- **THEN** it is accepted

#### Scenario: Missing marker
- **WHEN** the image has no `0xA5` at the build's EEPROM start
- **THEN** the call rejects with `invalid-image` stating the missing marker

#### Scenario: Value out of range
- **WHEN** a field in the image holds a value outside its range
- **THEN** the call rejects with `invalid-image` naming the field and the value

#### Scenario: Bytes beyond the settings block
- **WHEN** the image has bytes after the settings block that differ from the light's EEPROM
- **THEN** those bytes are not written

### Requirement: The user confirms every write in the component
Before writing, the component SHALL list every changed setting with its label and old and new value by meaning and SHALL write only after the user presses its "write" key. A press generated by a script SHALL NOT start the write. "Cancel" SHALL reject the call with `cancelled`.

#### Scenario: Confirmed write
- **WHEN** the image changes the ramp ceiling and the user presses "write"
- **THEN** the component lists "ramp ceiling 150 → 120" before the press and writes after it

#### Scenario: Script presses the key
- **WHEN** a script dispatches a click on the component's "write" key
- **THEN** nothing is written

#### Scenario: Cancelled
- **WHEN** the user presses "cancel" in the confirmation
- **THEN** the call rejects with `cancelled` and nothing is written

#### Scenario: Nothing changes
- **WHEN** the image equals the light's settings
- **THEN** the call resolves with no changes, without asking and without writing

### Requirement: Writing and verifying settings
The component SHALL write only the bytes of changed fields, or the whole settings block with the marker when the light never saved settings, then read the EEPROM back and compare the whole settings block. It SHALL resolve with the changes and the read-back, or reject with `verify` naming the first differing field.

#### Scenario: Successful write
- **WHEN** a confirmed write completes and the read-back matches
- **THEN** the call resolves with the changes and the read-back EEPROM, and the component shows the settings written and verified

#### Scenario: Never-saved light
- **WHEN** the light's EEPROM has no marker
- **THEN** the whole settings block with the marker is written and verified

#### Scenario: Read-back differs
- **WHEN** the read-back differs from the intended settings
- **THEN** the call rejects with `verify` naming the first differing field, and the component points to the backup taken before the write

#### Scenario: Connection lost while writing
- **WHEN** the connection drops during the write
- **THEN** the call rejects with `connection`, and the component tells the user to reconnect and that the backup holds the previous settings

### Requirement: What the component shows
The component SHALL show the panel display as this page does (model, MCU, signature, serial, flash size, build), a status line with lamps for the adapter, the host's keeping of the backup and the ZIP, the keys "save ZIP" and "start over", and the current step, progress, confirmation and result.

#### Scenario: After a verified write
- **WHEN** a write has been verified
- **THEN** the component shows the light's model and build on the display, "settings written and verified" with the number of changes, and the "save ZIP" and "start over" keys

#### Scenario: Start over
- **WHEN** the user presses "start over"
- **THEN** the component disconnects, discards the session backup and shows "no device"

### Requirement: Progress and errors reach the host
The component SHALL dispatch a `state` event on each change of step with the step and progress counts. Every rejection SHALL carry one of the codes `cancelled`, `busy`, `unsupported-browser`, `no-adapter`, `no-light`, `locked`, `unknown-build`, `mismatch`, `invalid-image`, `connection`, `verify`, `light-changed`, `catalog`, and the message the component shows.

#### Scenario: Host shows progress
- **WHEN** a backup is being read
- **THEN** `state` events report the reading step with done and total bytes

#### Scenario: Error message
- **WHEN** a call rejects
- **THEN** the error's code is one of the listed codes and its message equals the text shown in the component

### Requirement: Removing the component
When the element is removed from the page, the component SHALL close the connection and drop the session backup. A call waiting for the connect key SHALL reject with `no-adapter`, a call waiting for confirmation with `cancelled`. Moving the element within the page SHALL keep the session.

#### Scenario: Removed after a read
- **WHEN** the host removes the element after `read()` and adds a new `<anduril-light>`
- **THEN** the new element can open the same adapter

#### Scenario: Moved within the page
- **WHEN** the host moves the element to another place in the page
- **THEN** the connection and the session backup are kept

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

### Requirement: Writing an image the host answers for
The component SHALL offer `writeEeprom()`, taking an EEPROM image, the model and build it was made for (`madeFor`), and optionally a note, a version mode (`strict` or `warn`, default `strict`), a layout mode (`layoutMode`: `enforce`, `advise` or `skip`, default `advise`), required values and an adapter. An image that is not Intel HEX text or bytes SHALL reject with `invalid-image` before connecting.

#### Scenario: Minimal call
- **WHEN** the host calls `writeEeprom({ eeprom, madeFor: { model: '0631', build: '2024-04-20' } })`
- **THEN** the component treats the version mode as `strict` and the layout mode as `advise`, and goes on to connect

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
