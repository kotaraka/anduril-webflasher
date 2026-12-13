# Spec Delta

## ADDED Requirements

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
