# Spec Delta

## MODIFIED Requirements

### Requirement: Builds are matched by their default values
When no identical catalog hex with a layout matches, the system SHALL look for the default values
of every layout with the light's model number and MCU, from all full and layout-only releases, in
the light's flash. A layout counts when its default bytes occur exactly once in the flash. The
model number SHALL come from the version string; without one, no match by defaults is tried.

#### Scenario: Vendor firmware with a known struct
- **WHEN** a light reports version string `0113.2025-11-02`, its flash equals no catalog hex, and the default bytes of the `hank-emisar-d4v2` layout of `r2025-07-07` occur once in its flash
- **THEN** the build is matched by defaults with that layout, and the page names the layout's entry and release and states that the match is by default values

#### Scenario: Release hex whose layout is a defaults match
- **WHEN** the flash equals the hex of an entry whose layout has evidence "defaults match"
- **THEN** the build is matched with that layout as a match by defaults

#### Scenario: Other model number
- **WHEN** the default bytes of a layout occur in the flash but the layout's entry has another model number or MCU than the light
- **THEN** that layout is not used

#### Scenario: Defaults found twice
- **WHEN** a layout's default bytes occur more than once in the flash
- **THEN** that layout is not used

#### Scenario: Several layouts agree
- **WHEN** the defaults of several layouts occur once each and they have the same start, size and fields
- **THEN** the layout from the release whose date is nearest to the light's build date is used

#### Scenario: Several layouts agree, build without a date
- **WHEN** the light reports build `0.7b19a51` and the defaults of several layouts with the same start, size and fields occur once each
- **THEN** the layout from the newest of those releases is used

#### Scenario: Several layouts disagree
- **WHEN** the defaults of several layouts occur once each and they differ in start, size or fields
- **THEN** the build counts as unknown
