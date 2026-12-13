# Spec Delta

## ADDED Requirements

### Requirement: A match with a fork layout names its source
When a build is matched with a layout from a fork source, the page and the widget SHALL name the
fork and the commit wherever they name the release of a match. Such a match SHALL otherwise be
handled as any match of its evidence, including the experimental notice for a match by defaults.

#### Scenario: loneoceans Lume X1 on a light
- **WHEN** a Stellar X4 reports `0461.0.7b19a51`, its flash equals no catalog hex, and the defaults of the `fireflies-lume-x1-40w` layout of loneoceans' commit `7b19a51` occur once in its flash
- **THEN** the build is matched by defaults with that layout, the page names `fireflies-lume-x1-40w` and "loneoceans/anduril, commit 7b19a51" and states that the match is by default values, and the settings section is marked experimental

#### Scenario: Panel names the fork entry
- **WHEN** a light is matched by defaults with a fork layout and the selected release has an entry of the same model number under another name
- **THEN** the panel's model row shows the fork entry's name (`fireflies-lume-x1-40w`), not the release entry's (`fireflies-lume-x1-attiny1616`)

#### Scenario: Upstream build of the same model
- **WHEN** a light runs the upstream hex `0461.2026-12-11` of `fireflies-lume-x1-attiny1616`
- **THEN** it is matched with the upstream layout of `r2026-12-11`, and the fork layout of model `0461` is not used, because its defaults do not occur in that flash

#### Scenario: Fork build not in the source
- **WHEN** a light reports a commit-form version string of a fork commit whose hex files were not ingested, and no layout's defaults occur once in its flash
- **THEN** the build counts as unknown, as before
