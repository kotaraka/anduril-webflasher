# Design

## Context

See proposal.md for the motivation.

`Session.write()` (`src/core/session.ts`) runs: validate `madeFor` and image → `ensureBackup()`
(connect, full backup, `matchBuild()`, `backup` event, keep hook) → retry the catalog if it was
unreachable → refuse `unknown-build` unless the light is `matched` with a layout → `writeCheck()`
for a defaults match → `resolveBuild(madeFor)` → `layoutsAgree()` → `checkImage()` → `diff()` →
`confirmation()` → `writeConfirmed()` (EEPROM re-read for `light-changed`, then
`writeSettingsBlock()`). Everything up to `resolveBuild` and from `confirmation` on is independent
of the layout except the write itself and the change texts.

The EEPROM holds `[eepStart] = 0xA5` followed by `struct Config`; the marker is the lowest byte of
the settings block. `planWrite()` writes the marker last on a never-saved light so an interrupted
first write leaves the firmware on its defaults.

The version string is already extracted for every backup (`extractVersion()`,
`backup.versionString`), and `parseVersionString()` yields model number and build date.

## Goals / Non-Goals

**Goals:**
- One more call that reuses every safeguard of `write()` except our layout comparison, and
  reuses our layout checks whenever we have the layout.
- The user sees in the confirmation who vouches for the bytes and how the light was identified.

**Non-Goals:**
- Interpreting host layouts or showing host-described changes by meaning beyond the free-text note.
- Changing `write()`; its behaviour and texts stay as they are.

## Decisions

### D1. One session operation with two write branches

`Session.writeEeprom(opts)` shares the front of `write()` (argument checks, `ensureBackup()`,
catalog retry) through a small private helper, then branches on `this.s.match`:

- `matched` → **known branch**: the checks of `write()` from `writeCheck()` on. `resolveBuild()`
  failing with `unknown-build` is not fatal here: the image is checked against the light's layout
  alone (the `isOwn` fallback of `write()` generalised). A `catalog` failure still rejects.
- anything else (`no-version`, `no-match`, `no-layout`, `ambiguous`) → **byte branch** (D3) in
  layout modes `advise` and `skip`; `unknown-build` in `enforce`.

The layout mode (D7) can move a `matched` light to the byte branch: always with `skip`, and with
`advise` when a check of the known branch fails. The version check (D2) runs before the branch, so
both branches see the same outcome.

*Alternative:* a flag on `write()` (`layout: 'host'`). Rejected: `write()`'s documented promise
("refuses unknown builds") would depend on a parameter, and the results differ in shape.

### D2. Version check modes

`version` is `'strict' | 'warn'`, default `'strict'`; any other value is `invalid-image` before
connecting. The outcome is `match | missing | differs`, computed from `backup.versionString` via
`parseVersionString()` against the trimmed `madeFor`. `strict` throws `mismatch` for `missing`
(field `version`, found `none`) and `differs` (field `model` or `build`, the first that differs).
`warn` carries the outcome into the confirmation and the result.

In the known branch this is stricter than `write()`, which accepts an image of another release
with an equal layout. That is intended: `writeEeprom()` is the call for "this image is for exactly
this firmware"; a host that wants cross-release writes with our layouts uses `write()`.

*Alternative considered and rejected:* an `open` mode without comparison. It would only hide the
outcome from the user, who is the one confirming.

### D3. Byte branch: image, diff, write order, verify

- **Image:** `readRawImage(input, eepromSize)` next to `checkImage()`: Intel HEX via the existing
  parser or bytes; a sparse map of offset → byte. Any byte at or beyond the EEPROM size →
  `invalid-image` with both sizes. Bytes not covered keep the light's value.
- **Diff:** offsets where the image has a byte unequal to the light's EEPROM, ascending.
- **Write:** `writeEepromBytes(prog, mcu, eeprom, changes)` in `src/core/settings-write.ts`
  groups the changed offsets into runs within EEPROM pages and writes the runs from the highest
  offset to the lowest. The marker sits at the lowest offset of an Anduril settings block, so on a
  never-saved light it is written last, as `planWrite()` does, without us knowing where the block
  starts.
- **Verify:** read the whole EEPROM, compare with the light's EEPROM overlaid with the image;
  the first differing offset goes into `verify` as `field: '0x1F'`.

*Alternative:* write the whole image. Rejected: more EEPROM wear and a larger window for a
half-written block; the host asked for changed bytes only.

### D4. Confirmation phase variant

`SessionPhase` `confirming` gains an optional `bytes` description:
`{ madeFor, identified, versionCheck, note, layoutMode, warnings, bytes: { offset, old, new }[] }`.
`changes` stays for the known branch, so `view.ts` renders one of two bodies. `identified` is
one of: a catalog build with a layout written as bytes (`known`), the catalog build without a
layout (`no-layout`, naming it), version string only (`no-match`, `ambiguous`), or no version
string (`no-version`).

**Who vouches.** The page is named by the document's host name (`location.hostname`), which the
browser supplies and the host cannot choose; without one (a file) the text says "this page".
Below, `{host}` is that name.

**Byte confirmation**, top to bottom (`madeFor` 0631 2024-04-20):

1. Heading: "Write 3 bytes from {host} to the light?"
2. Neutral: "{host} says this image is for firmware 0631 2024-04-20."
3. Warning, only when the version check did not match, the light's side only (the page's side is
   line 2): "The light runs 0631 2023-12-03." or "The light's flash holds no version string, so
   its firmware cannot be compared."
4. The layout line, one of:
   - `advise`, build the flasher has no layout for (warning): "The flasher does not know this
     firmware's settings and has not checked them; {host} answers for them.";
   - `advise` after failures (warning): "The flasher checked this image against 0281
     hank-lume-x1 (release r2026-10-26) and found problems; {host} answers for the bytes:" and the
     list. An unreadable catalog is one entry of that list ("the catalog could not be read
     (reason)"); the light is then identified by its version string;
   - `skip`: no layout line.

   Then, as a neutral hint, how the light was identified ("Identified as 0281 hank-lume-x1,
   release r2026-10-26.", a catalog build without a settings layout, version string only, no
   version string), except after `advise` failures against a catalog build, whose line names it.
5. The note, as text (lit-html escapes it), under "Note from {host}:".
6. Small print: "Bytes at 0x01, 0x03, 0x06" (offsets as ranges, `0x00–0x0F, 0x22`).
7. The backup line and the "write"/"cancel" keys.

Warning styling marks only lines that report a problem: 3, and line 4 in `advise` (an unknown
build or failed checks). `skip` shows no warning about the layout: the integrator chose to answer
for it, and the user sees which light it is from the hint.

**By-meaning confirmation of `writeEeprom()`** (known branch): lines 2, 3 and 5 above the change
list, so the user sees who supplied the image in either variant. `write()`'s confirmation is
unchanged.

*Revised (maintainer, 2026-12-12):* an unknown build in `advise` is a warning, and `skip` shows no
layout line ("skip is skip"); see D7.

*Why this shape (review, 2026-12-12):* the first version opened every byte write with a
warning-styled "layout not checked by the flasher", which was false after an `advise` check
failed, repeated the identification line under `skip`, repeated the page's build in the version
line, and named the host only as "the page".

### D5. Result shape

```ts
interface WriteEepromResult {
  bytes: { offset: number; old: number; new: number }[];
  changes: WriteResult['changes'];   // [] when layoutChecked is false
  layoutChecked: boolean;
  versionCheck: 'match' | 'missing' | 'differs';
  eeprom: Uint8Array;                // read-back, or the light's EEPROM when nothing changed
}
```

In the known branch `bytes` is derived from the write plan's image against the planned-from EEPROM.

### D6. One new error code: `invalid-options`

Refusals of the light or the image map to existing codes (`invalid-image`, `mismatch`, `catalog`,
`unknown-build` for a defaults match that fails `writeCheck()`, `light-changed`, `verify`,
`connection`, `cancelled`). Options the call does not support (malformed `madeFor`, unknown
modes, a bad note, the option name `layout`) reject with the new `invalid-options` (review
2026-12-13, superseding "no new error codes"): reporting them as `invalid-image` told the
integrator their image was wrong when it was fine. The v1 contract allows new codes.

### D8. Review follow-up (2026-12-13: integrator, safety, end user)

- **`layoutMode`, not `layout`.** `read()` returns `layout` as the layout object; a page passing
  `layout: r.layout` got a confusing refusal. The option is `layoutMode`; `layout` rejects with
  `invalid-options` pointing to the new name (the call has not shipped, so no alias).
- **Partial images on known builds.** The checks run on the image laid over the light's EEPROM,
  so a partial Intel HEX behaves the same in every mode: bytes it does not cover keep their
  values, no gap is filled with `0xFF`.
- **Bytes outside the settings block** fail the checks (`invalid-image` in `enforce`, a warning in
  `advise`, then written as bytes). Before, the by-meaning path dropped them silently while the
  byte path wrote them, so the catalog's reachability decided what reached the light.
- **`madeFor` is a claim, not prose**: a model number and a date, checked before connecting, since
  the user reads it in the flasher's own sentence.
- **Options read once**, so a getter cannot pass the checks with one value and show another.
- **The write key arms after 0.7 s.** A double click on the host's own button could otherwise land
  on "write" as it appears.
- **Texts for the user**: readable setting names in failures; a layout difference says what may
  come out wrong instead of listing internal names; "Write only if you trust {host}" instead of
  "{host} answers for them"; how to get back (save ZIP, factory reset gives defaults); "did not say
  what this changes" without a note; refusals end with "Nothing was written"; a cancel is a plain
  notice.
- **Threat model, stated in the docs**: the checks protect against a careless page. A page that
  means harm runs in the same document and can draw over the component; that is out of reach.
- **Recorded, not changed here**: an ISP light without a serial number swapped for another with an
  identical EEPROM passes the re-read; a write cut off on a light with saved settings leaves old and
  new values mixed (the backup restores it); the byte confirmation lists offsets, not old → new
  values.

### D7. Layout mode (`enforce | advise | skip`)

`layout` is `'enforce' | 'advise' | 'skip'`, default `'advise'`; any other value is
`invalid-image` before connecting. It is independent of `version` (D2) and runs after it.

- `enforce`: the flasher's layout must be known and the image must pass its checks. A light that
  is not `matched` rejects with `unknown-build`; a `matched` light runs the known branch (D1). In
  the front helper an unreachable catalog rejects with `catalog`, as in `write()`.
- `advise` (default): a light that is not `matched` takes the byte branch with the warning "the
  flasher has no settings layout for this firmware". The front helper does not reject when the catalog stays unreachable; the light is then
  not `matched` and takes the byte branch, with "the catalog could not be read ({reason})" as a
  warning. A `matched` light runs the known branch's checks (`writeCheck()`, `resolveBuild()`
  with its fallback, `layoutsAgree()`, `checkImage()`), collecting each failure's message instead
  of throwing (a `catalog` failure of `resolveBuild()` too). No failure → known branch as in
  `enforce`. Any failure → byte branch with the messages as `warnings`.
- `skip`: the front helper skips the catalog retry and never rejects with `catalog`; every light
  takes the byte branch without warnings. The match from the backup (catalog permitting) is shown
  as the identification only.

The byte confirmation (D4) carries `layoutMode` and `warnings: string[]`; `Identified` has
`{ kind: 'known', model, name, release }` for a `matched` light written as bytes. The result (D5)
has `layoutWarnings: string[]` (empty outside `advise`).

*Why:* kortrak keeps EEPROM maps for every TK release since r2023-12-03 and the LO builds; our
catalog lagging behind theirs would refuse writes their maps describe correctly. `skip` makes our
catalog advisory only for naming the light; `advise` keeps our findings visible without letting
them block.

*Why these semantics (maintainer, 2026-12-12):* the first names were `strict | warn | off`; the
maintainer and an independent reviewer both took `strict` to mean "refuse builds the flasher has
no layout for". After the rename to `enforce | advise | skip` the maintainer read them as:
enforce = the layout has to be known and match; advise = warn when it is unknown or does not
match; skip = just flash. Twice the reading was the same, so the modes now do what they are read
as.

*Superseded: no `require` mode.* The first design refused to offer a mode that rejects builds
the flasher has no layout for, because it would turn `writeEeprom()` back into `write()` for the
builds that motivated it. That held only while the refusing mode was the default. With `advise`
as the default, a plain call still writes those builds; `enforce` is the integrator's explicit
choice. It differs from `write()` in insisting on the exact version and in naming the host.

*Alternative (the first draft):* no override, our checks always reject where we know the layout.
Rejected after kortrak's answer: the user is the one confirming, and the confirmation states what
was skipped or what failed. What no mode relaxes: the version comparison and its display, the
backup before the write, the trusted press, the re-read, changed bytes only and the read-back.

## Risks / Trade-offs

- [`advise` is the default and writes builds the flasher has no layout for, unchecked] → That is
  the purpose of the call; the confirmation states it as a warning, the backup restores the
  previous EEPROM, and integrators who need the flasher's checks pass `enforce`.
- [`skip` or `advise` writes values our layout says are out of range on a light we know] → `advise`
  lists the failures as warnings; `skip` is the integrator's explicit choice and names the light;
  the backup restores the previous EEPROM.

- [The host's layout is wrong for the light, e.g. a vendor build with the same version string but
  other `#define`s] → The confirmation says the flasher did not check the layout and how the light
  was identified; the backup taken before the write restores the previous EEPROM; Anduril's
  factory reset recovers a light whose settings misbehave.
- [`warn` lets a mismatching image through] → Only after the user saw both versions stated in the
  confirmation; the result reports `differs` for the host's log.
- [Byte write interrupted on a never-saved light] → Highest offset first leaves the marker for
  last when the image follows Anduril's layout; otherwise the backup restores it.
- [A catalog outage blocks `enforce`] → Without the catalog we cannot tell whether we know the
  layout, so `enforce` rejects with `catalog` and the reason. `advise` (the default) states the
  outage as a warning; `skip` does not need the catalog.
- [A defaults-matched light whose saved EEPROM does not fit our layout is refused, though the
  host's map might be right] → In `enforce` our layout guess and the light disagree, so we refuse;
  `advise` and `skip` let the host's map win after the user saw the finding.
- [The host name says little on a page the user does not know, or on `localhost`] → It is still
  the one name the host cannot choose; the note and the backup remain the user's means to judge
  and undo.

## Open Questions

- None (the example page offers both modes as selects).
