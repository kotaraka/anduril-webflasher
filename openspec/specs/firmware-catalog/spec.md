# firmware-catalog Specification

## Purpose

Turns an official Anduril release into a browsable catalog in which every hex file is
tied to exactly one device model, so users and the flashing workflow can tell which
file belongs to which light.

## Requirements

### Requirement: Catalog is generated from the official release
The system SHALL build its catalog from the release zip published on the
ToyKeeper/anduril GitHub releases page, using the release's `MODELS` file and `hex/`
directory as the only source of model and file data.

#### Scenario: New upstream release is ingested
- **WHEN** a new release tag `rYYYY-MM-DD` with an `anduril.rYYYY-MM-DD.zip` asset is published upstream
- **THEN** the catalog for that release is generated and published without manual editing of model data

#### Scenario: Release layout is not as expected
- **WHEN** the release zip lacks a `MODELS` file or a `hex/` directory
- **THEN** catalog generation fails with an error naming the missing part and the previously published catalog stays online

#### Scenario: No hex file matches a model
- **WHEN** the release has hex files but none of them matches a `MODELS` line
- **THEN** catalog generation fails with an error naming the hex file count and an example file name, nothing of the release is published, and the previously published catalog stays online

### Requirement: Every hex entry shows model number, MCU and name
The catalog SHALL list every hex file of a release together with the model number, MCU
type and model name taken from the matching `MODELS` line.

#### Scenario: Hex file matched to its model
- **WHEN** the release contains `anduril.r2026-10-26.fireflies-lume10.hex` and `MODELS` has the line `0453  avr32dd20  fireflies-lume10`
- **THEN** the catalog entry shows model number `0453`, MCU `avr32dd20` and name `fireflies-lume10`

#### Scenario: Hex file name carries the model number
- **WHEN** the release contains `anduril.m0441.r2026-12-11.fireflies-e01.hex` and `MODELS` has the line `0441  attiny85  fireflies-e01`
- **THEN** the catalog entry shows model number `0441`, MCU `attiny85` and name `fireflies-e01`, and the download keeps the original file name

#### Scenario: Model name with a dot in a numbered file name
- **WHEN** the release contains `anduril.m0261.r2026-12-11.hank-noctigon-k9.3.hex` and `MODELS` lists `hank-noctigon-k9.3` as `0261`
- **THEN** the hex is matched to `hank-noctigon-k9.3`

#### Scenario: Non-numeric model number suffix
- **WHEN** `MODELS` lists a model number such as `1632dd20`
- **THEN** the catalog keeps the model number exactly as written

### Requirement: Hex files are cross-checked against their embedded model number
For every hex file, the system SHALL read the embedded Anduril version string and
compare its model number with the `MODELS` entry it was matched to.

#### Scenario: Embedded model number matches
- **WHEN** the hex for `fireflies-lume10` contains the version string `0453.2026-10-26`
- **THEN** the entry is marked as verified

#### Scenario: Embedded model number differs
- **WHEN** a hex contains a model number other than the one in its `MODELS` entry
- **THEN** the entry is shown with a warning and is not offered for in-browser flashing

### Requirement: Unmatched files and models are reported
The system SHALL report hex files without a `MODELS` entry and `MODELS` entries without
a hex file instead of silently dropping them.

#### Scenario: Model listed without hex
- **WHEN** `MODELS` lists `noctigon-k9.3-tintramp-fet` but the release has no hex for it
- **THEN** the catalog shows the model as "no hex in this release"

#### Scenario: Hex without model entry
- **WHEN** a hex file name matches no `MODELS` name
- **THEN** the hex is listed as "unknown model", downloadable, and not offered for in-browser flashing

#### Scenario: Model number in the file name disagrees with MODELS
- **WHEN** the release contains `anduril.m0999.r2026-12-11.fireflies-e01.hex` and `MODELS` lists `fireflies-e01` as `0441`
- **THEN** the hex is listed as "unknown model" and `fireflies-e01` is shown as "no hex in this release"

#### Scenario: Unknown-model row shows the model name from the file name
- **WHEN** a numbered hex such as `anduril.m0999.r2026-12-11.acme-x1.hex` has no `MODELS` entry
- **THEN** its "unknown model" row shows the name `acme-x1`

### Requirement: Entries state whether they can be flashed in the browser
Each catalog entry SHALL be classified by MCU as browser-flashable over a serial UPDI adapter (UPDI
MCUs: attiny1616, avr32dd20), browser-flashable over a USBasp (ISP MCUs: attiny85, attiny1634) or
download-only (all other MCUs).

#### Scenario: UPDI model
- **WHEN** an entry's MCU is `attiny1616` or `avr32dd20`
- **THEN** the entry offers in-browser flashing in addition to download

#### Scenario: ISP model
- **WHEN** an entry's MCU is `attiny85` or `attiny1634`
- **THEN** the entry offers in-browser flashing in addition to download and states that the light needs a USBasp

#### Scenario: Other MCU
- **WHEN** an entry's MCU is neither a UPDI nor an ISP MCU of this page
- **THEN** the entry offers download only

### Requirement: Hex files are downloadable from the page
Every hex file in the catalog SHALL be downloadable directly from the page, served from
the same origin as the page.

#### Scenario: User downloads a hex
- **WHEN** the user clicks download on a catalog entry
- **THEN** the browser saves the unmodified hex file with its original release file name

### Requirement: Catalog is searchable
The catalog SHALL let the user filter entries by model number, name, vendor and MCU.

#### Scenario: Search by model number
- **WHEN** the user enters `0453`
- **THEN** only entries with model number `0453` are shown

### Requirement: Release selection
The page SHALL show the newest ingested release by default and SHALL let the user
switch to any earlier ingested release.

#### Scenario: Default release
- **WHEN** the user opens the page
- **THEN** the catalog of the newest ingested release is shown and its tag is displayed

#### Scenario: Older release selected
- **WHEN** the user selects an earlier release
- **THEN** the catalog and all update offers use that release's hex files

### Requirement: Entries carry the EEPROM layout of their build
The catalog SHALL give an entry an EEPROM layout when building the upstream source at the release
tag reproduces the entry's hex byte for byte (evidence "identical build"), or else when the build's
default bytes occur exactly once in the entry's published hex (evidence "defaults match"). The
layout SHALL state its evidence level, where the settings start in EEPROM, their size, each field's
name, offset, type and element count, and the build's default values.

#### Scenario: Reproducible build
- **WHEN** the release `r2026-10-26` is ingested and building `hank-lume-x1` at that tag yields a hex identical to the published one
- **THEN** the entry gets a layout with evidence "identical build", start 0, size 65, fields such as `ramp_ceils` (`uint8_t`, 3 elements, offset 5) and the build's 65 default bytes

#### Scenario: Build differs, defaults found once
- **WHEN** the build of `hank-lume-x1` at tag `r2026-09-12` differs from the published hex (built from the unpublished commit `r2026-09-12-1-g66a469d`) and the build's 65 default bytes occur exactly once in the published hex
- **THEN** the entry gets the build's layout with evidence "defaults match", and the ingest output lists it under that evidence

#### Scenario: Build differs from the published hex
- **WHEN** the build of an entry differs from its published hex and its default bytes do not occur in the published hex
- **THEN** the entry gets no layout, stays flashable as before, and the ingest output lists it as "no layout: build differs, defaults not found"

#### Scenario: Defaults found more than once
- **WHEN** the build's default bytes occur more than once in the published hex
- **THEN** the entry gets no layout and the ingest output lists it as "no layout: defaults ambiguous"

#### Scenario: Build fails
- **WHEN** an entry cannot be built at the release tag
- **THEN** the entry gets no layout, the ingest output names it with the build error, and the rest of the release is ingested as usual

### Requirement: Layouts cover already ingested releases
Every release in the catalog SHALL be processed for layouts, including releases ingested before
layouts existed, so a light running an older ingested release can be matched.

#### Scenario: Re-ingest of an older release
- **WHEN** release `r2026-09-12` is re-ingested after this change
- **THEN** its entries gain layouts under the same rule, and its hex files and other entry data are unchanged

### Requirement: Layouts carry the facts of their build
An entry's EEPROM layout SHALL also state the facts of its build that give settings their
meaning: the ramp size, the channel modes, the strobe modes and the aux patterns and colours, each
with its name and number in that build. A fact the build does not have SHALL be absent, not empty
or guessed. Facts SHALL be read from older Anduril sources too, where the channel modes are not
declared as `enum channel_modes_e`.

#### Scenario: Two-channel build
- **WHEN** `hank-emisar-2ch-fet` from `r2026-10-26` is ingested
- **THEN** its layout states ramp size 150, channel modes from channel 1 (0) to aux white (11), strobe modes with police colour strobe as 2 and lightning storm as 3, and the aux patterns and colours

#### Scenario: Single-channel build without aux LEDs
- **WHEN** a build without channel modes or aux LEDs is ingested
- **THEN** its layout states the ramp size and strobe modes and has no channel modes and no aux patterns or colours

#### Scenario: Older source
- **WHEN** `hank-emisar-d4v2` from `r2025-07-07` is ingested, whose source has a `channel_mode` field but no `enum channel_modes_e`
- **THEN** its layout states the channel modes of that build with their names and numbers

#### Scenario: Facts cannot be read
- **WHEN** the ramp size or a fact for a field present in the layout cannot be read from the build
- **THEN** the entry gets no layout, and the ingest output names it with the reason

### Requirement: Ingest reports fields without meaning
The ingest SHALL list every layout field name for which the page has no meaning, with the entries
that contain it. Such fields SHALL NOT keep an entry from getting a layout.

#### Scenario: New field in a release
- **WHEN** a newly ingested release adds a config field the page has no meaning for
- **THEN** the ingest output names the field and its entries, and the entries still get layouts

#### Scenario: Every field has a meaning
- **WHEN** every field name in the ingested layouts has a meaning
- **THEN** the ingest output reports no fields without meaning

### Requirement: Build facts cover already ingested releases
Releases ingested before build facts existed SHALL be processed again, so that every layout in the
catalog carries its build's facts.

#### Scenario: Re-ingest after this change
- **WHEN** `r2026-10-26` and `r2026-09-12` are processed again for layouts
- **THEN** their layouts gain build facts, and their hex files, default values and field offsets are unchanged

### Requirement: Releases carry a combined settings layout
Ingest SHALL write, for each release with at least one layout, a combined settings layout derived
from all of the release's layouts: every field name with its largest element count, every name of
the channel modes, strobe modes and aux patterns and colours with the number of builds that have
it, the largest ramp size, and the most common default per setting element by meaning.

#### Scenario: Combined layout of a release
- **WHEN** `r2026-10-26` is ingested with 89 layouts
- **THEN** the release has a combined layout that contains `tint_ramp_style`, which only some builds have, the strobe mode police colour strobe with the number of builds that have it, and ramp size 150

#### Scenario: Release without layouts
- **WHEN** a release has no entry with a layout
- **THEN** it has no combined layout

#### Scenario: Derived from existing layouts
- **WHEN** an already ingested release is processed again for its combined layout
- **THEN** the combined layout is derived from its layout files without building the firmware, and its hex files and layouts are unchanged

### Requirement: The combined layout is never written to a light
The combined settings layout SHALL NOT be used to match a light, to encode a write or to show the
settings of a connected light. It SHALL be marked so that it cannot be mistaken for a build's
layout.

#### Scenario: Matching ignores it
- **WHEN** a connected light's flash is matched against the catalog
- **THEN** only entry layouts are considered, never the combined layout

### Requirement: Layout-only releases
The catalog SHALL hold older releases for their layouts only, ingested one release at a time when
there is a reason, not all at once. A layout-only release SHALL keep, per entry, the name, model
number, MCU, version string and layout, and SHALL NOT keep hex files or readmes. Its layouts SHALL
have evidence "defaults match" or "identical build" under the same rule as any release.

#### Scenario: Older release ingested for layouts
- **WHEN** `r2025-07-07` is ingested as a layout-only release
- **THEN** its entries get layouts where the build's defaults occur exactly once in the published hex, and no hex file of the release is stored in the catalog

#### Scenario: Not a flash target
- **WHEN** the user opens the release selection or the catalog
- **THEN** layout-only releases are not listed and none of their entries is offered for flashing or download

#### Scenario: Layout-only release is ingested as a full release later
- **WHEN** a release that is layout-only is later ingested as a full release
- **THEN** it is no longer layout-only, and its layouts are kept unchanged

### Requirement: Fingerprints of all upstream releases
The catalog SHALL hold a fingerprint for every hex of every upstream release: release tag, entry
name, model number, MCU, embedded version string, the length of the image the hex defines and the
SHA-256 of that image (gaps filled with `0xFF`). Fingerprints SHALL need no build. New upstream
releases SHALL be added on ingest.

#### Scenario: All releases fingerprinted
- **WHEN** the fingerprint index is generated
- **THEN** it holds one fingerprint per hex of each of the 43 upstream releases, including releases that are neither full nor layout-only releases of the catalog

#### Scenario: New release
- **WHEN** a new upstream release is ingested
- **THEN** its hex files are added to the fingerprint index

### Requirement: Layouts from a fork source
The catalog SHALL hold layouts built from a fork of Anduril, ingested per source when there is a
reason. A fork source names its repository and pins its published hex files by SHA-256. For each
hex, the commit and model number SHALL come from its commit-form version string and the build
target and MCU from the fork's `MODELS` at that commit. The fork SHALL be built at that commit, or
at a build commit the source pins for that hex with a reason. Layouts SHALL follow the evidence rule of
any release, checked against that hex.

#### Scenario: loneoceans builds ingested
- **WHEN** the loneoceans source with its 15 hex files from loneoceans.com/labs/lume is ingested
- **THEN** each hex is built at the commit of its version string or at its pinned build commit, and each entry whose build's defaults occur exactly once in its hex gets a layout with its evidence

#### Scenario: Lume X1 layout
- **WHEN** the hex with version string `0281.0.7b19a51` is ingested from the loneoceans source
- **THEN** entry `hank-lume-x1` (`0281`, avr32dd20) of commit `7b19a51`, built at the pinned commit `e1917f5`, gets a layout whose default bytes occur exactly once in that hex

#### Scenario: Version string without a commit
- **WHEN** a hex in a fork source has no version string in commit form
- **THEN** the hex is skipped, the ingest output names it with the reason, and the other hex files are ingested

#### Scenario: Checksum differs
- **WHEN** a downloaded hex does not match the SHA-256 in the fork source
- **THEN** the ingest stops without writing anything for that source and names the file

#### Scenario: Model not in the fork's MODELS
- **WHEN** a hex's model number is not listed in the fork's `MODELS` at its commit
- **THEN** that hex gets no layout and the ingest output names it with the reason

#### Scenario: Build at the commit
- **WHEN** a fork commit is built
- **THEN** the build's version string has the commit form of the commit built, because the build uses the fork's history without upstream's tags

#### Scenario: Hex built from an uncommitted tree
- **WHEN** the source pins build commit `e1917f5` for the hex with version string `0461.0.7b19a51`
- **THEN** the fork is built at `e1917f5`, the entry is listed under commit `7b19a51`, and its layout records `e1917f5` as the commit built

#### Scenario: Pinned build commit does not match
- **WHEN** the defaults of a build at a pinned build commit do not occur exactly once in its hex
- **THEN** that hex gets no layout and the ingest output names it with the reason

### Requirement: Fork layouts are layout-only
Each fork commit SHALL be kept as a layout-only set: per entry the fork's name, model number, MCU,
version string and layout, with the fork's name and the commit, no release date and no hex files.
It SHALL NOT be offered for flashing or download.

#### Scenario: Fork names kept
- **WHEN** the hex with version string `0461.0.7b19a51` is ingested from the loneoceans source
- **THEN** its entry is named `fireflies-lume-x1-40w` as in the fork's `MODELS`, not upstream's `fireflies-lume-x1-attiny1616`

#### Scenario: Not a flash target
- **WHEN** the user opens the release selection or the catalog
- **THEN** no fork commit is listed and none of its entries is offered for flashing or download

#### Scenario: No release date
- **WHEN** a fork commit is listed among the layout-only sets
- **THEN** it has no release date and names the fork and commit
