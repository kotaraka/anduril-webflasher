# Spec Delta

## ADDED Requirements

### Requirement: Small fixed choices are segments
A setting with a fixed choice of at most four options SHALL be shown as a row of segments, one per
option and all visible at once, with the chosen one marked by more than colour. Each segment SHALL be
reachable and selectable by keyboard. Choices named by the matched build, and fixed choices with more
than four options, SHALL keep their dropdown.

#### Scenario: Ramp style
- **WHEN** the settings editor shows `ramp_style` with value 0
- **THEN** "Ramp style" shows the segments "smooth" and "stepped" side by side, with "smooth" chosen, and no dropdown

#### Scenario: Choose by keyboard
- **WHEN** the focus is on the chosen "smooth" segment and the user presses the right arrow key
- **THEN** "stepped" becomes the chosen segment and the row is marked changed

#### Scenario: Four options
- **WHEN** the editor shows `aux_while_on`
- **THEN** it shows the four segments "off", "single-colour aux on", "RGB aux on" and "all aux on"

#### Scenario: Build-named choice keeps its dropdown
- **WHEN** the editor shows `strobe_type`
- **THEN** it is shown as a dropdown of the build's strobe modes, not as segments

#### Scenario: Unnamed stored choice
- **WHEN** `ramp_style` holds 7, which no option names
- **THEN** an extra chosen segment "7 (not named by this build)" is shown before "smooth" and "stepped", and writing other changes leaves the byte as it was

### Requirement: Segments sketch behaviour that has a shape
A segment SHALL show a small sketch of the behaviour it selects for: ramp style, smooth steps, hold
from off, turbo style (also in the Simple UI) and the smooth and stepped tint ramp. A sketch SHALL be
decorative, hidden from assistive technology, and drawn in the segment's text colour so it inverts with
the chosen segment. The other segments SHALL show their name only.

#### Scenario: Ramp style sketches
- **WHEN** the ramp style segments are shown
- **THEN** "smooth" shows a straight rising line and "stepped" shows a rising staircase

#### Scenario: Smooth steps sketches
- **WHEN** the smooth steps segments are shown
- **THEN** "off" shows a jump between two levels and "on" shows a short fade between the same two levels

#### Scenario: Turbo style sketches
- **WHEN** the turbo style segments are shown
- **THEN** each segment shows where 2C goes from a middle level: to the ceiling, to the top, or to the ceiling and then to the top

#### Scenario: Text-only segments
- **WHEN** the interface segments "full UI" and "Simple UI" are shown
- **THEN** they show their names and no sketch

### Requirement: Special values are segments beside the number
A number or level setting whose special values turn it off or switch its mode SHALL show one segment
per special value and one segment that holds the number field. The field SHALL be shown only while its
segment is chosen. Choosing that segment SHALL set the light's value if it is not special, else the
build's default if it is not special, else the lowest allowed value that is not special. The smooth ramp speed's "full
speed" SHALL stay a plain number.

#### Scenario: Auto lock off
- **WHEN** `autolock_time` is 0
- **THEN** "Auto lock" shows the segments "off" (chosen) and "after … min" with no number field visible

#### Scenario: Turn auto lock on
- **WHEN** the light's `autolock_time` is 0, the build's default is 0, and the user chooses the number segment
- **THEN** the number field appears with 1, the lowest allowed value that is not special, the row is marked changed, and the field can be edited and checked like any number

#### Scenario: Manual memory back on
- **WHEN** the light's `manual_memory` is 65, the user chooses "off (last level)" and then the level segment again
- **THEN** the level field shows 65 and the row is no longer marked changed

#### Scenario: Tint ramp
- **WHEN** `tint_ramp_style` is 5
- **THEN** "Tint ramp" shows the segments "smooth", "middle only" and the steps segment, with the steps segment chosen and its field showing 5

#### Scenario: Special typed into the field
- **WHEN** the number segment of "Voltage after off" is chosen and the user enters 0
- **THEN** the value is accepted as "off", and after the change the "off" segment is shown as chosen

#### Scenario: Smooth ramp speed
- **WHEN** the editor shows the smooth ramp speed with value 1
- **THEN** it is shown as a number field with "= full speed", not as segments

### Requirement: Settings without effect are dimmed
A setting that has no effect because of another setting SHALL be dimmed. It SHALL stay editable, and its
`[?]` SHALL say which setting it depends on. This applies to the manual memory timer while manual
memory is off. It also applies to aux low and aux high while on while "Aux LEDs while on" is off.

#### Scenario: Timer without manual memory
- **WHEN** `manual_memory` is 0
- **THEN** the "Manual memory timer" row is dimmed, its segments and field can still be changed, and a change is listed like any other

#### Scenario: Dimming follows the edit
- **WHEN** `aux_while_on` is "off" and the user chooses "RGB aux on"
- **THEN** the "Aux low while on" and "Aux high while on" rows are no longer dimmed
