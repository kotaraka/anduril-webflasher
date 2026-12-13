# Design

## Context

See proposal.md for the motivation. Today `settings-view.ts` `control()` renders by `rangeOf(...)`:
- `choices` is a `<select data-control="set">`.
- `numeric` is a text input with a hint, which shows "= off" etc. once a special is typed.
- `packed`, `mask` and `tactical` have controls of their own.

The aux editor (aux-led-editor D2, D3) added radios inside labels (`auxChoice`), the reverse-set
segment style `.aux-seg` and the bar sketch `sketch(frames)`. Both editors (light and favourites) render
`settingsTable` and send `change` events through `settingEdit()` in `wizard-view.ts`. `settingEdit()`
turns `data-control="set"` with `value=n` into `{ set: n }` for any input element, radios included.
Typing in a text field sends `input` events; each keystroke re-renders, and the render gives the focus
back to the field.

Ranges come from `settings-model.ts`: `numeric` has `lo`, `hi` and `specials` (a special may lie inside
`lo..hi`, e.g. `autolock_time` 0 in 0–255).

## Goals / Non-Goals

**Goals:**
- One segment renderer for the aux editor, the choice segments and the special segments, with no
  second copy of the radio and focus code.
- No change to the edit protocol, the model, validation or what is written.
- Sketches keyed by field name and option key, never by raw number.

**Non-Goals:**
- No segments inside matrix cells; matrices keep their cell controls.
- No new colours: segments use housing and ink only, so the colour roles and contrast tests stay as
  they are.

## Decisions

### D1 Shared segment primitive

Extract `auxChoice` into `segment(st, r, { control, value, checked, body, cls, group })`. It renders a
`<label>` holding a visually hidden `<input type="radio">` with `data-field`, `data-element`,
`data-control` and `value`, plus the visible body. The radio group name is
`${helpPrefix}-seg-${fi}-${index}-${group}`, which keeps it unique per editor. `.aux-seg` becomes
`.seg`, with `.aux-seg` kept as an alias or renamed everywhere in one step. The aux renderer calls the
primitive, and its HTML and behaviour stay as they are. The aux tests pin this.

*Alternative:* a `role="radiogroup"` of buttons. Rejected for the same reason as aux D2: it needs
keyboard code of its own, and the handlers listen for input `change`.

### D2 Which settings become segments

- **Choice segments:** when `range.kind === 'choices'`, the field's kind is a fixed `choice` (not
  `buildChoice`), and there are at most four options. Rows render a
  `<fieldset class="segs"><legend class="visually-hidden">label</legend>…</fieldset>` instead of the
  select. An unnamed stored value is an extra chosen text segment first, as in `options()`.
- **Special segments:** when `range.kind === 'numeric'`, the range has specials, and the kind does not
  opt out. A new optional `segments?: false` on the `number` / `level` kinds opts out. Only the smooth
  ramp speed sets it.

The rule follows the kind, not a list of field names. So older or vendor builds with the same
semantics get the same controls, and a new `choice` in `SEMANTICS` gets segments without extra work.

### D3 Special segments: radios plus a field

There is one radio per special, `data-control="set" value=<special>`, labelled by the special's label
("off", "never", "always", "smooth", "middle only"). Then one radio for the number:
`data-control="set" value=<fallback>`, labelled with a template built from the unit or kind:
- "after N min" for `autolock_time`;
- "N s" for a unit;
- "level N" for level kinds;
- "above level N" for `above` levels;
- "N steps" for `tint_ramp_style`.

When the number radio is chosen, its label holds the existing `numberInput` and suffix, so typing,
validation and error text are unchanged. The fallback mirrors the tactical slot's: the light's raw
value if it is not special and in range, else the build default under the same test, else the lowest
value of `lo..hi` that is not special. It is computed at render time like `data-level`. No new
`settingEdit` case is needed.

The radio inside the label is focusable and the text field is too, so Tab reaches the field after the
group. Arrow keys move between the radios only.

**Typing a special.** `input` re-renders on every keystroke. So while the field holds the focus, the
view keeps the number segment chosen even if the text is a special value, such as "0". It reads which
element has the focus from the focus-restoring render it already does. On `focusout` of such a field
the editor re-renders once, and the special segment is then chosen. This matches the spec scenario
"Special typed into the field".

*Alternative:* hide the field as soon as the value is special. Rejected: the field would vanish while
someone is typing "0" on the way to "05" or correcting a digit.

### D4 Sketches: `src/lib/setting-look.ts`

`SEGMENT_LOOK: Record<field, Record<optionKey, Shape>>`, where `Shape` is a small polyline description
in a 48×12 box. It reuses the aux sketch's viewBox height, its currentColor fill/stroke and
`aria-hidden`. The shapes:
- `ramp_style`: smooth is a diagonal line; stepped is a 5-step staircase.
- `smooth_steps_style`: off is a vertical jump from a third to the full height; on is the same levels
  joined by a short slope.
- `dont_ramp_after_moon`: ramp_up is a short flat part at the floor, then rising; stay_at_moon is flat
  at the floor.
- `ramp_2c_style` and `ramp_2c_style_simple`: a dot at mid height, then a bar to the ceiling (~80 %),
  to the top, or to the ceiling and then the top.
- `tint_ramp_style` specials: smooth is the smooth ramp line; the number segment is the staircase;
  middle only is a flat line at half height.

A key with no shape gets a text-only segment. `settings-view.ts` turns a shape into SVG with a
`shapeSvg()` next to `sketch()`.

*Alternative:* bitmap or emoji pictograms. Rejected: they do not invert with the chosen segment and
clash with the instrument look.

### D5 Dimming settings without effect

`SEMANTICS` gains an optional `inactiveWhen?: { field: string; values: number[]; reason: string }`
on a field meaning:
- `manual_memory_timer` when `manual_memory` is `[0]`;
- `aux_low_ramp_level` / `aux_high_ramp_level` and their older names when `aux_while_on` is `[0]`.

The view reads the other field's edited-or-light value and adds `class="inert-setting"`
(`opacity: .55`, like `.unmarked`). It also adds a sentence to the `[?]`: "No effect while
<label> is <value>." The controls stay enabled.

In the favourites editor, the dependency is read from that editor's own values. A field the build
lacks never dims anything.

### D6 Layout

`.segs` is a flex row that wraps, with gaps like `.aux-choices`. Segments with a sketch have the aux
segment's minimum width. Text-only segments shrink to their text, with a minimum height of 2.25rem to
match the select they replace. The "single-value row is one line tall" scenario still holds: a sketch
segment is about 2.75rem, which is close to today's select row, and it is not a second line of text.
On narrow screens the row wraps under the label, as the aux blocks do under 40rem.

## Risks / Trade-offs

- [Four long labels, such as "ceiling, turbo from ceiling (Anduril 2 style)", make wide segments] →
  The segment label uses a short form, and the full option label goes into `title` and the
  visually hidden text. The short forms live in `setting-look.ts`; the stored keys and the
  confirmation text do not change.
- [Focus is lost when the special field hides on blur] → The re-render happens on `focusout`, when
  the focus has already moved on; the render only restores focus to an element that still exists.
- [Tests assert `<select>` for choice rows] → Update them to query radios by `data-control="set"`.
  `settingEdit` is unchanged, so the event tests stay valid.
- [Favourites editor with unmarked rows] → Segments carry `disabled` like the select (`off(r)`), and
  `.unmarked` dims them as it does today.

## Migration Plan

UI only. Stored values, favourites and written bytes do not change. Rollback is a revert.

## Open Questions

- The exact short segment labels for turbo style ("ceiling", "turbo", "ceiling → turbo") can be
  settled when the screenshots are reviewed.
