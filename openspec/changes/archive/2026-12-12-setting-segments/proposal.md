# Proposal

## Why

The aux LED editor showed that a setting reads much faster when every choice is visible at once and
carries a small picture of what it does. The rest of the editor still hides small choices in
dropdowns ("Ramp style: smooth ▾"), and the "off" of settings such as auto lock or voltage after off
is a magic number typed into a text field ("0 = off"). Those settings get the same treatment:
segments for small choices, a sketch where the behaviour has a shape, and an "off" segment next to
the number.

## What Changes

- **Small choices become segments.** A `choice` setting with at most four options is shown as a row
  of segments (a slicer) in the aux pattern style instead of a dropdown, with the chosen one in
  reverse. That covers:
  - Ramp style (smooth | stepped)
  - Smooth steps (off | on)
  - Hold from off (ramps up after floor | stays at floor)
  - Turbo style and Turbo style in Simple UI (ceiling only | turbo | ceiling, then turbo)
  - Interface (full UI | Simple UI)
  - Aux LEDs while on (off | single-colour | RGB | all)
- **Segments show a sketch where the behaviour has a shape.** These are drawn in the aux sketch
  style (currentColor, so they invert with the chosen segment):
  - Ramp style: a straight rising line or a staircase.
  - Smooth steps: a jump or a short fade between two levels.
  - Hold from off: a line that keeps rising after the floor, or one that stays flat at the floor.
  - Turbo style: where 2C lands from a mid level (ceiling bar, top bar, or ceiling then top).

  Interface and Aux LEDs while on are text only.
- **"Off" values become a segment beside the number.** A number or level setting whose special
  values switch it off, or into another mode, is shown as segments for each special plus one segment
  holding the number field. The field is shown only while that segment is chosen. That covers:
  - Auto lock (off | after N min)
  - Voltage after off (off | N s)
  - Manual memory (off, last level | level N)
  - Manual memory timer (always | N min)
  - Jump start level (off | level N)
  - Aux low and aux high while on (never | above level N)
  - Tint ramp (smooth | middle only | N steps), whose smooth and stepped sketches are the same as
    the ramp style's

  Choosing the number segment brings back the light's own value, or the build's default, or the
  lowest allowed value.
- **Settings without effect are dimmed.** They stay editable, like the aux colours under an "off"
  pattern. This covers the manual memory timer while manual memory is off, and aux low and high while
  on while "Aux LEDs while on" is off. Their `[?]` names the setting they depend on.
- Values, validation, packing, change marks, favourites and the confirmation stay as they are; only
  the controls change. A stored value the build or page does not name still gets its
  "N (not named by this build)" choice.

Out of scope:
- Tactical slots: their strobe list is long, so they stay a dropdown.
- Strobe and channel choices that come from build facts: these lists are long.
- The smooth ramp speed's "full speed": it is the fastest value of a range, not a mode.
- Matrix cells: they keep their controls.
- Temperature and voltage pictures.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `eeprom-editing`: small fixed choices are edited as segments, some with a behaviour sketch;
  number and level settings with special values get a segment per special next to the number;
  settings without effect are dimmed.

## Impact

- `src/ui/settings-view.ts`: segment renderer for `choices` ranges with up to four options, and a
  special-plus-number renderer for `numeric` ranges with segment specials. It shares the radio
  label and sketch code with the aux editor.
- `src/lib/semantics.ts`: the smooth ramp speed opts out of special segments; `inactiveWhen` marks
  dependent settings.
- New `src/lib/setting-look.ts`: sketches keyed by field name and option key.
- `src/ui/wizard-view.ts`, `src/ui/favourites-view.ts`: no new edit kind (radios use
  `data-control="set"`); one re-render on `focusout` of a number field that holds a special value.
- `src/ui/styles.css`: generalise `.aux-seg` into a shared segment style. Both themes.
- Tests: `tests/settings*.test.ts`, `tests/favourites-view.test.ts`, a new
  `tests/setting-look.test.ts`.
- The embeddable widget does not render the settings editor and is not affected.
