# Tasks

## 1. Shared segment primitive

- [x] 1.1 Extract `auxChoice` in `src/ui/settings-view.ts` into a generic `segment()` (radio inside label, per-editor group name `${helpPrefix}-seg-…`) and rename `.aux-seg` to a shared `.seg` style in `src/ui/styles.css`, keeping the aux renderer's output and behaviour (design D1); verify the existing aux cases in `tests/wizard-view.test.ts` and `tests/favourites-view.test.ts` pass unchanged apart from class names

## 2. Looks

- [x] 2.1 Create `src/lib/setting-look.ts` with `SEGMENT_LOOK` shapes for `ramp_style`, `smooth_steps_style`, `dont_ramp_after_moon`, `ramp_2c_style`, `ramp_2c_style_simple` and the `tint_ramp_style` specials, plus short segment labels where an option label is long (design D4, risk "long labels"); verify `tests/setting-look.test.ts` checks that every key in the table is an option key (or special) of that field in `SEMANTICS`, and that unknown keys return nothing
- [x] 2.2 Add `shapeSvg()` next to `sketch()` (48×12 viewBox, currentColor, `aria-hidden`, `focusable="false"`); verify a unit test that the smooth ramp shape renders a single rising line and the stepped one a staircase with 5 risers

## 3. Choice segments

- [x] 3.1 In `control()`, render `choices` ranges of fixed `choice` kinds with at most four options as a `fieldset.segs` of segments with `data-control="set"`, an unnamed stored value as an extra chosen text segment first, and keep `<select>` for `buildChoice` and longer lists (design D2); verify `tests/wizard-view.test.ts` cases for "Ramp style" (two radios, smooth checked, no select), `aux_while_on` (four segments), `strobe_type` (still a select) and `ramp_style` = 7 (extra "7 (not named by this build)" segment, byte kept after an unrelated edit)
- [x] 3.2 Show the sketches from 2.1 in the segments that have one; verify a test that "smooth" and "stepped" carry an `svg[aria-hidden]` and "full UI" does not
- [x] 3.3 Verify a choice change from a radio produces the same `{ set }` edit and the same confirmation line as the select did (spec "Choose by keyboard" covers the arrow keys natively; check it by hand in 6.2)

## 4. Special segments

- [x] 4.1 Add `segments?: false` to the `number` / `level` kinds in `src/lib/semantics.ts` and set it on the smooth ramp speed element (design D2); verify `tests/semantics.test.ts` asserts it is the only opt-out
- [x] 4.2 Render `numeric` ranges with specials as one segment per special plus a number segment whose label holds the existing number input and suffix, with the label templates from design D3 and the fallback value (light's non-special value, else default's, else lowest non-special); verify cases for `autolock_time` 0 (off chosen, no text input), choosing the number segment on a light with 0 and default 0 (field shows 1, row changed), `manual_memory` 65 → off → level (field 65, row not changed), `tint_ramp_style` 5 (three segments, steps chosen, field 5) and the smooth ramp speed 1 (plain field, "= full speed")
- [x] 4.3 Keep the number segment chosen while its field has the focus even if the text is a special value, and re-render once on `focusout` in both `wizard-view.ts` and `favourites-view.ts` (design D3); verify a test that typing "0" in "Voltage after off" keeps the input in the DOM and focused, and after `focusout` the "off" radio is checked and the confirmation shows "off"
- [x] 4.4 Check that the ramp axis markers (manual memory, jump start, aux low/high) still follow edits made through the segments; verify the existing `tests/ramp-view.test.ts` and a wizard test that choosing "off (last level)" removes the manual memory marker

## 5. Settings without effect

- [x] 5.1 Add `inactiveWhen` to `FieldMeaning` and set it on `manual_memory_timer` (manual_memory `[0]`) and on `aux_low_ramp_level`, `aux_high_ramp_level`, `button_led_low_ramp_level`, `button_led_high_ramp_level` (aux_while_on `[0]`) (design D5); verify `tests/semantics.test.ts` that every `inactiveWhen.field` names a field in `SEMANTICS`
- [x] 5.2 In the view, dim such rows with `.inert-setting` from the other field's edited-or-light value (the editor's own values in the favourites editor; never when the build lacks that field), keep controls enabled, and add "No effect while <label> is <value>." to the `[?]`; verify tests for "Timer without manual memory" and "Dimming follows the edit" from the delta spec

## 6. Look and checks

- [x] 6.1 Style `.segs`, text-only segments (min height 2.25rem), sketch segments and `.inert-setting` in both themes, wrapping under the label on narrow screens (design D6); verify `tests/build-css.test.ts` that the segment styles use no `--accent`, `--lamp-*` or `--led-*` property
- [x] 6.2 Check both themes, a phone-width viewport, keyboard-only operation (arrow keys inside a group, Tab to the number field) and the favourites editor with unmarked rows by eye in the dev server (`src/dev-fake.ts`); verify by screenshots attached to the change's PR
- [x] 6.3 Update `docs/guide.md` where it describes ramp style, auto lock, manual memory and the other covered settings as dropdowns or typed specials; verify it matches the delta spec, and run `npm test` and `npm run build` green

## Workflow follow-up

- Sync the delta specs and archive the change once the PR is merged.
