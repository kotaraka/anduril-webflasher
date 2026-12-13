# Spec Delta

## ADDED Requirements

### Requirement: A build without a date reads as the light blinks it
For a build in the commit form (`0.<hash>`), the display's build readout SHALL show the characters the light's Version Check gives: `0` and the digits of the hash as countable dots, and each letter `a`–`f` as a buzz mark. The readout SHALL name the commit as text for assistive technology. The build row SHALL show that the build's age is unknown, with an unlit lamp, not "latest".

#### Scenario: Lume X1 from loneoceans
- **WHEN** an identified light reports build `0.7b19a51`
- **THEN** the build readout shows `0`, then 7, a buzz mark, 1, 9, a buzz mark, 5 and 1, and its accessible name contains "commit 7b19a51"

#### Scenario: Release available for a commit build
- **WHEN** a light with build `0.7b19a51` is identified and the selected release has a hex for its model
- **THEN** the build row shows an unlit lamp with "commit 7b19a51, age unknown" and names the release, and the flash key names the release
