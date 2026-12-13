# appearance Specification

## Purpose

Defines how the web flasher presents itself: theme selection and persistence, what each colour means, contrast floors in both themes, and how device state and status are shown, so that the interface reads like a measuring instrument and every signal stays unambiguous.

## Requirements

### Requirement: Three-way theme selection
The page SHALL offer a theme control with exactly three options: system, light and dark. "System" SHALL follow the operating system's colour-scheme preference. The control SHALL be reachable by keyboard and SHALL show which option is active. It SHALL be present on every page of the site.

#### Scenario: Default follows the system
- **WHEN** a visitor opens the page for the first time and the operating system prefers dark
- **THEN** the page renders in the dark theme and the control shows "system" as the active option

#### Scenario: Manual choice overrides the system
- **WHEN** the operating system prefers dark and the visitor selects "light"
- **THEN** the page renders in the light theme immediately, without a reload

#### Scenario: System preference changes while the page is open
- **WHEN** "system" is selected and the operating system switches from light to dark
- **THEN** the page switches to the dark theme without a reload

#### Scenario: Keyboard operation
- **WHEN** the visitor moves focus to the theme control with the keyboard
- **THEN** they can select each of the three options without a pointer, and the active option is announced to assistive technology

### Requirement: Theme choice persists without a wrong-theme flash
The chosen theme SHALL be stored in the browser and restored on later visits and on the other pages of the site. The stored theme SHALL be applied before the first paint, so that a page never briefly renders in the other theme. If storage is unavailable, the page SHALL fall back to "system" and stay usable.

#### Scenario: Choice survives a reload
- **WHEN** the visitor selects "dark" and reloads the page
- **THEN** the page renders dark from the first paint and the control shows "dark"

#### Scenario: Choice carries to the help page
- **WHEN** the visitor selects "light" on the flasher page and opens the hardware help page
- **THEN** the help page renders light and its control shows "light"

#### Scenario: Storage blocked
- **WHEN** browser storage throws on read or write
- **THEN** the page renders according to the system preference, the control still switches the theme for the current page view, and no error is shown

### Requirement: Each colour has exactly one meaning
The interface SHALL use a fixed set of colour roles, each with a single meaning in both themes. The accent ("instrument blue") marks only the primary action and keyboard focus. Ok green marks only success or verified state. Fault red marks only errors and destructive actions. Amber marks only "active / working", an update that is waiting to be flashed, the blink-count dots, and cautions (the caution frame and its lamp). No other hues SHALL be used for meaning or decoration except LED colours.

#### Scenario: Primary action
- **WHEN** a wizard step offers its main action (for example "Read backup" or "Flash")
- **THEN** that key uses the accent colour, and no non-primary element on the page uses the accent

#### Scenario: Verified result
- **WHEN** flashing completes and verification passes
- **THEN** the result is signalled with the ok colour, and the accent is not used for the success signal

#### Scenario: Work in progress
- **WHEN** a backup or flash operation is running
- **THEN** the active indicator and progress use amber, and amber appears nowhere else except the blink-count dots, an update waiting to be flashed and caution frames

#### Scenario: Update available
- **WHEN** the identified light runs a build older than the release
- **THEN** the display's build row shows an amber up arrow (not a round lamp, which would read as a blink dot) with "<release> available", and a build that is not in the release shows an unlit lamp

#### Scenario: Caution
- **WHEN** the flash step warns that settings are reset to the firmware's defaults
- **THEN** the warning has an amber frame and an amber lamp and states "caution" in text, and its words are set in the housing ink, not in amber

### Requirement: Contrast floors in both themes
In both the light and the dark theme, body text and labels SHALL meet a contrast ratio of at least 4.5:1 against their background. Status lamps, key borders, focus indicators and other meaningful non-text marks SHALL meet at least 3:1 against what surrounds them. Each colour role SHALL have its own value per theme where a shared value would miss these floors.

#### Scenario: Lamp on dark housing
- **WHEN** the dark theme is active and the ok, active and fault lamps are shown
- **THEN** each lamp reaches at least 3:1 against its immediate surround

#### Scenario: Accent key text
- **WHEN** the primary key is rendered in either theme
- **THEN** its label reaches at least 4.5:1 against the key's fill

### Requirement: Status is never signalled by colour alone
Every status that is signalled by a lamp or colour SHALL also be stated in text (for example "verified", "fault", "working"), so that it can be read without colour vision and by screen readers.

#### Scenario: Catalog row status
- **WHEN** a catalog row is shown
- **THEN** its status is written as a word, and a fault status (such as "Not verified") is additionally set in the fault colour

#### Scenario: Wizard step state
- **WHEN** a step in the workflow is done, active, failed or pending
- **THEN** its state is available as text to assistive technology, not only through its visual treatment

### Requirement: Device readout is shown on a display panel
The identified device data SHALL be presented together on one display panel that is the darkest surface on the page in both themes. The data is the model number with its blink-count dots, the MCU, the signature and the build date. Values that carry a unit SHALL show it. Characters that can be confused (0/O, 1/l/I) SHALL be unambiguous in the panel.

#### Scenario: Identified light
- **WHEN** a light has been backed up and identified
- **THEN** the display panel shows its model number as blink digits with dots, plus the MCU, signature and build date

#### Scenario: Display in dark theme
- **WHEN** the dark theme is active
- **THEN** the display panel is still visibly distinct from, and darker than, the housing around it

#### Scenario: Nothing connected
- **WHEN** no light is connected
- **THEN** the display panel is shown empty or with a neutral "no device" reading, not hidden

### Requirement: Generated-page tells are absent
The interface SHALL NOT use the following decorative patterns:
- callouts with a coloured left border;
- glow or blur shadows on indicators;
- a pill-shaped progress bar;
- arrow glyphs (`→`) inside text or button labels;
- all-caps eyebrow labels above headings;
- motion that the visitor did not trigger.
Motion that answers a visitor's action SHALL respect a reduced-motion preference.

#### Scenario: Update offer wording
- **WHEN** an update is available
- **THEN** the old and new versions are written as words (for example "build 2025-01-01, release r2026-10-26 available"), without an arrow glyph

#### Scenario: Reduced motion
- **WHEN** the operating system requests reduced motion
- **THEN** no transitions or animations run on the page

### Requirement: Faults are shown as faults
A refusal or an error SHALL be shown in a fault frame with a fault lamp and a status word ("refused" or "error"), in the fault colour. Informational notices SHALL NOT use the fault frame, lamp or colour. This applies in the wizard and in the overview.

#### Scenario: Restore of a backup for another MCU
- **WHEN** the user restores an attiny1616 backup ZIP while an avr32dd20 light is connected
- **THEN** the refusal naming both MCUs is shown in a fault frame with a fault lamp and the word "refused"

#### Scenario: Informational notice
- **WHEN** a different light is connected and the previous session is discarded
- **THEN** the notice about it is shown without the fault frame, lamp or colour

#### Scenario: Import refused in the overview
- **WHEN** an imported file cannot be read
- **THEN** the overview shows the refusal in a fault frame with a fault lamp and the word "refused"

### Requirement: New faults are brought into view
When a refusal or error appears, the page SHALL scroll it into view if it is not fully visible, no matter where on the page the action was started. Assistive technology SHALL announce it. The scroll SHALL respect a reduced-motion preference.

#### Scenario: Refusal while scrolled down
- **WHEN** the user picks a restore file and the refusal appears above the visible part of the page
- **THEN** the page scrolls so that the refusal is visible

#### Scenario: Fault already visible
- **WHEN** a refusal appears that is already fully visible
- **THEN** the page does not scroll

### Requirement: The view follows the active step
When the workflow moves to another phase, the page SHALL bring the content of the active step into view if it is out of view. The page SHALL NOT scroll on the first render or when the content is already visible. When an action started outside the "Update a light" frame begins writing to the light, the page SHALL bring the frame's progress into view.

#### Scenario: Backup finishes
- **WHEN** the backup completes and the page shows the firmware choice
- **THEN** the firmware choice is in view, also if the user had scrolled away during the backup

#### Scenario: Restore started in the overview
- **WHEN** the user starts "restore flash" for a state in the overview
- **THEN** the page brings the flashing progress in the "Update a light" frame into view

### Requirement: Marker tags have their own look
Tags that mark the current item ("connected" for the connected light, "this backup" for the session's stored state) SHALL be set in reverse (housing colour on ink), like the active step, and SHALL NOT use the accent, ok, amber or fault colour. Other tags (for example "empty", "experimental") SHALL keep the outlined look.

#### Scenario: Connected light in the overview
- **WHEN** the connected light is listed in the overview
- **THEN** its row carries a reverse-set "connected" tag that is distinct from the outlined tags

### Requirement: Checksums are collapsed and short ones carry a fingerprint
Full SHA-256 values SHALL be hidden until the user opens a "checksums" disclosure. Where a short checksum is shown to tell stored states apart, a monochrome fingerprint mark derived from the same hash SHALL accompany it. The mark SHALL use no colour beyond ink and housing.

#### Scenario: Comparing two states
- **WHEN** two stored states of a light differ only in EEPROM
- **THEN** their EEPROM fingerprint marks look different and their flash fingerprint marks look the same

#### Scenario: Full checksum on request
- **WHEN** the user opens "checksums" for a backup
- **THEN** the full SHA-256 of flash, EEPROM, fuses and user row are shown

### Requirement: The display states model and build once
The display SHALL show the model number (large) and the build date (small) as Version Check readouts, and its readout grid SHALL NOT repeat the model number. Its build row SHALL show how the installed build compares with the release. Before flashing, the identified model and build SHALL NOT be restated outside the display, and the flash key SHALL name the release, adding the model only when it was chosen by hand.

#### Scenario: Up-to-date light
- **WHEN** an identified light runs the release's build
- **THEN** the build row shows an ok lamp with "latest" and the flash key reads "flash <release> again"

#### Scenario: Different model chosen
- **WHEN** the user chooses a model other than the identified one
- **THEN** the flash key names that model and says "(different model)"

### Requirement: Version Check dots are countable
Each digit's flashes SHALL be drawn as dots in rows of at most five, in a cell of the same width for every digit, and 0 SHALL be drawn as a short bar.

#### Scenario: Digit with more than five flashes
- **WHEN** a digit is 8
- **THEN** its dots form a row of five above a row of three, in the same cell width as every other digit

### Requirement: The caution frame meets the contrast floors
The caution frame's line SHALL reach at least 3:1 against the housing around it, and its text at least 4.5:1, in both themes. Where the shared amber value misses this floor, the caution frame SHALL use a darker or lighter amber of its own for that theme.

#### Scenario: Caution frame in the light theme
- **WHEN** the light theme is active and a caution frame is shown
- **THEN** its frame line reaches at least 3:1 against the housing

### Requirement: Explanation keys are quiet
A `[?]` key SHALL be drawn in ink and housing only, smaller than the page's action keys, and SHALL NOT use the accent, ok, amber or fault colour. It SHALL have the same keyboard focus indicator as other keys.

#### Scenario: Key next to a setting
- **WHEN** a settings row shows its `[?]`
- **THEN** the key is outlined in ink, smaller than "review changes", and uses no colour role

### Requirement: LED colours are content, not roles
Colours that depict the colour of the light's own LEDs SHALL appear only in the aux LED editor. Each SHALL be drawn inside a lamp bezel with its name beside it, and SHALL NOT signal any status of the page. Which colour is chosen SHALL be marked without relying on colour (a ring and a bold name).

#### Scenario: Red aux colour is not a fault
- **WHEN** the aux LED editor shows the colour "red"
- **THEN** it is a lamp in its bezel named "red", and nothing outside the aux LED editor uses that red

#### Scenario: Chosen colour without colour vision
- **WHEN** the colour "green" is chosen for the aux LEDs while off
- **THEN** its lamp has a ring and its name is bold, so the choice reads the same in greyscale

#### Scenario: Black lamp stays visible
- **WHEN** a build names the colour "black" and the dark theme is active
- **THEN** its lamp's bezel reaches at least 3:1 against the housing, so the lamp can be seen and chosen

### Requirement: A build without a date reads as the light blinks it
For a build in the commit form (`0.<hash>`), the display's build readout SHALL show the characters the light's Version Check gives: `0` and the digits of the hash as countable dots, and each letter `a`–`f` as a buzz mark. The readout SHALL name the commit as text for assistive technology. The build row SHALL show that the build's age is unknown, with an unlit lamp, not "latest".

#### Scenario: Lume X1 from loneoceans
- **WHEN** an identified light reports build `0.7b19a51`
- **THEN** the build readout shows `0`, then 7, a buzz mark, 1, 9, a buzz mark, 5 and 1, and its accessible name contains "commit 7b19a51"

#### Scenario: Release available for a commit build
- **WHEN** a light with build `0.7b19a51` is identified and the selected release has a hex for its model
- **THEN** the build row shows an unlit lamp with "commit 7b19a51, age unknown" and names the release, and the flash key names the release
