# Spec Delta

## MODIFIED Requirements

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
