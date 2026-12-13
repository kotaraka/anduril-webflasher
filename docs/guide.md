# anduril-webflasher guide

The detailed behaviour of the [flasher](https://zeroflow.github.io/anduril-webflasher/).
For a short overview and the quick start, see the [README](../README.md); for adapters,
wiring and power, see the [hardware help](https://zeroflow.github.io/anduril-webflasher/hardware.html).

- [The update wizard](#the-update-wizard)
- [Identifying the firmware](#identifying-the-firmware)
- [Change a light's settings](#change-a-lights-settings)
- [Favourite settings](#favourite-settings)
- [Backups in this browser](#backups-in-this-browser)
- [Backup ZIP format](#backup-zip-format)
- [Export and import](#export-and-import)
- [Privacy](#privacy)
- [ISP lights and the USBasp](#isp-lights-and-the-usbasp)
- [Flashing from an Android phone](#flashing-from-an-android-phone)
- [The look](#the-look)

## The update wizard

The whole update happens in the **Update a light** frame, in six steps: connect, back up,
identify, choose firmware, flash, verify.

1. **Connect** to the light through a serial UPDI adapter (Web Serial; WebUSB on Android) or a
   USBasp (WebUSB).
2. **Back up** the whole memory: flash, EEPROM, fuses and user row.
3. **Identify** the installed firmware from the backup (see below).
4. **Choose firmware:** the page offers the matching hex from the official release and says
   whether it is newer.
5. **Flash** it: chip erase, then write. The light's settings (EEPROM) are reset to the
   firmware defaults. Right after the verify you can set them again, for example with
   "apply favourites", without reconnecting; see
   [Change a light's settings](#change-a-lights-settings).
6. **Verify** by reading the flash back and comparing.

Safety rules: flashing a different model needs an explicit confirmation, a hex for another
MCU is refused, and fuses are never written. A saved flash backup can be restored with the
same page.

A status line under the readout shows the link ("UPDI connected"), whether this backup is
kept in the browser and whether it was saved as a ZIP, with two keys:

- **save ZIP:** any time until you start over; optional.
- **start over:** back to step 1 for the next light. Stored backups stay; it asks first only
  if the backup would otherwise be lost.

Refusals and errors are framed in red with a lamp and are scrolled into view; after each
step the page brings the next one into view. The full checksums of the backup are folded
away under "checksums of this backup".

## Identifying the firmware

The Anduril version string in the flash (`MMMM.YYYY-MM-DD`, e.g. `0453.2026-10-26`) gives
the model number and the build date. These are cross-checked against the chip's signature.
The catalog lists every hex of each ingested release with model number, MCU and name from
the release's `MODELS` file.

## Change a light's settings

Anduril keeps a light's settings (ramp floors and ceilings, thermal limit, aux LED modes,
channel modes, …) in EEPROM. After the backup, **Settings of this light**, folded away
below the flash step, shows them and lets you change them without the button UI. Only the
settings are written: the firmware stays as it is.

**What is shown.** The page compares the flash from the backup byte for byte with every
release hex it knows. If one matches and its settings layout is known, the section names
that firmware and release and lists its settings in groups (ramp, Simple UI, thermal,
voltage, aux LEDs, channels, strobes and blinkies, lockout, tactical mode). Each row is one
line: a readable label (for example "Ceiling, smooth ramp") with a small **?** key, the value
on the light by what it means ("level 130 of 150", "50 °C", "low, red") and a control for the
new value. The **?** opens, below the label, what the setting does and, where it helps, how to
set it on the light; pointing at the label shows the firmware's own name for it
(`ramp_ceils[0]`). A setting whose label says it all has no **?**. In the tables of related
settings (the ramps, the channel modes, …) a column header has its own **?** when there is
something to explain. A setting the page has no meaning for is labelled with
the firmware's name. If the light never saved its settings, it runs on its firmware's
defaults: the page says so in a caution and shows those.

**Which lights can be edited.** The page ties a light's firmware to a settings layout in one of
two ways:

- **Identical build.** The flash equals a release hex the page knows, and that release was
  rebuilt byte for byte. This is the normal case for lights flashed with a current release.
- **Matched by default values.** The flash is no release hex the page knows (for example the
  manufacturer's firmware, or an older release), but the default settings of a known build of
  the same model number and MCU occur exactly once in it. Then that build's settings struct is
  in the firmware, and the page uses its layout. The section names the build and release it
  matched and is marked **experimental**: the bytes should land in the right place, but names of
  strobes or channel modes can differ from the firmware's. Keep the backup.

For a light matched by default values the page writes only when the EEPROM fits the layout:
the Anduril marker is at the layout's start and every saved value is within what its setting
allows, or the EEPROM is still blank (never saved). Otherwise the settings are **read-only**,
with the reason: either *the settings are not where this layout puts them* (the EEPROM holds
data, but not the marker at the layout's start, as in firmware that moves its settings), or
the out-of-range settings are named (shown by name, with the EEPROM bytes and the issue link).

**Related settings as tables.** Settings that belong to the same things are shown as one
table instead of many rows. Pointing at a column header shows the firmware's name, with the row
as the index (`ramp_ceils[…]`: the smooth ramp's ceiling is `ramp_ceils[0]`); pointing at a cell
shows its full name:

- **Ramps**: the smooth, stepped and Simple UI ramp by floor, ceiling and steps (for the
  smooth ramp, "steps" is its ramp speed: 1 is full speed).
- **Channel modes**: on lights with more than one set of LEDs (two tints, or the aux LEDs as a
  light source), each channel mode is one way to drive them: one set, both, or a blend. While
  the light is on, 3C goes to the next mode in rotation and 9H chooses the rotation. The table
  has one row per channel mode of the build, with the mode the light uses now
  and the manual memory mode as one choice per column, "in rotation" as a checkbox, and the
  tint and manual memory tint per mode (on builds that have them).
- **Strobe modes**: one row per strobe mode, with the one 3H from off goes to, its
  channel mode and, for the party and tactical strobe, its speed.

A cell checks its value like a row and is marked when changed, with "was …" naming the
value on the light. Everything else stays a row in its group.

**Aux LEDs.** **RGB aux LEDs** and **Single-colour aux LED** each have a heading, with a
block for "while off" and one for "in lockout"; pointing at a block's name shows the
firmware's name (`auxrgb_off_mode`). Some lights have, besides the RGB aux LEDs, a
single-colour aux LED (for example in the button); it has patterns only. The pattern is a row
of segments, one per pattern of the build, the chosen one set in reverse. Each segment shows a
small sketch of its timing: a flat line at no, low or high brightness for off, low and high,
and the firmware's animation, one bar per frame, for the blinking patterns (the single-colour
LED has its own blink). AW2016 breathing patterns and patterns the page does not know show
their name only. The RGB colour is a row of lamps filled with the LED's colour, disco, rainbow
and voltage as gradients, the chosen one with a ring and its name in bold; a colour the page
does not know is a text choice. While the pattern is "off", the lamps are dimmed but can still
be chosen. "Voltage (again)", the firmware's second copy of "voltage", is not offered: a light
that has it stored shows the voltage lamp as chosen and keeps its byte until you choose a
colour. Segments and lamps are radio buttons, so the arrow keys move between them.

**Small choices as segments.** A setting with a few fixed choices shows them all at once as a
row of segments, the chosen one set in reverse, in the style of the aux patterns: ramp style
(smooth or stepped), smooth steps, hold from off, turbo style (also in the Simple UI), the
interface (full UI or Simple UI) and the aux LEDs while on. Where a choice has a shape, its
segment shows a small sketch: a rising line or a staircase for the ramp style, a jump or a short
fade for smooth steps, a line that keeps rising after the floor or stays there for hold from off,
and where 2C goes from a middle level (the ceiling, the top, or the ceiling and then the top) for
turbo style. A long choice has a short name in its segment; pointing at it shows the full one.
A stored value the build does not name is an extra chosen segment "7 (not named by this build)"
before the others, kept until you choose another. Segments are radio buttons: the arrow keys move
between them.

**Off is a segment beside the number.** A number or level whose special values turn it off or
switch its mode shows a segment for each of them and one segment for the number: auto lock
(off, or after N minutes), voltage after off (off, or N s), manual memory (off, last level, or a
level), the manual memory timer (always, or N min), jump start (off, or a level), aux low and
high while on (never, or above a level), and the tint ramp (smooth, middle only, or N steps, with
the ramp style's sketches). The number field shows only while its segment is chosen; Tab reaches
it after the segments. Choosing that segment brings back the light's own number, else the
build's default, else the lowest allowed number; typing a special value such as 0 into the field
is accepted too and shows as that segment once you leave the field. The smooth ramp speed's
"full speed" is the fastest speed, not a mode, so it stays a plain number.

**Settings without effect are dimmed.** The manual memory timer does nothing while manual memory
is off, and aux low and high while on do nothing while "Aux LEDs while on" is off. These rows
are dimmed but stay editable, and their `[?]` says which setting they depend on. They follow the
edit: choosing "RGB aux on" undims aux low and high at once.

**The ramp axis.** Above the ramp table, a drawing shows the levels 1 to the ramp size
(150 on most lights) with a lane per ramp from its floor to its ceiling. It shows levels,
not brightness: the output rises slowly at the bottom of the ramp and steeply at the top, so
level 75 of 150 gives far less than half the light, and how bright a level is depends on the
light's LEDs and driver. The ramp the
light uses now is drawn darker and marked "(in use)": the Simple UI ramp when Simple UI is
on, else the smooth or stepped ramp by the ramp style. A stepped ramp shows the levels it
stops at, computed as Anduril does (floor 20, ceiling 120 and 5 steps stop at 20, 45, 70, 95
and 120; one step is the middle). The Simple UI ramp steps only when the ramp style is
stepped, as on the light. Below the lanes, markers show the other settings that are a level:
manual memory, jump start, aux low and high ("above" a level), tactical slots that hold a
level, and the bike flasher. A setting that is off, "never" or a strobe has no marker, and a
ramp or marker with an invalid value is not drawn until it is corrected. The drawing follows
every edit at once.

**Dragging.** The floor and ceiling of each ramp can be dragged on the axis to a whole level.
A floor cannot go above its ceiling, a ceiling not below its floor, and neither beyond the
ramp. A drag changes the same value as the number in the table and is listed like a typed
change; the table stays the way to enter an exact value and to edit by keyboard.

**Names come from the build.** Strobe modes, channel modes and aux patterns and colours are
named and numbered as the matched firmware build has them, because they differ between
builds: `strobe_type` 2 is lightning storm on one light and police colour strobe on another.
They are offered as dropdowns (these lists are long) or as the rows of their table; the aux LED settings, which pack
pattern and colour into one byte, as pattern segments and colour lamps; the channel modes in rotation as one
checkbox per mode; a tactical slot as a level or a strobe mode. Levels are entered as a number "of 150", durations and
temperatures with their unit.

**Values are checked against their range.** A level must lie within the ramp, a temperature
limit between 30 and 70 °C, a choice must be one the build offers; a value outside is marked
with the allowed range and must be corrected. A value the build does not name, such as aux
colour 15, is shown as "15 (not named by this build)" and is kept as it is unless you pick
another one. A setting the page has no meaning for yet (from a newer release) is shown by its
name with its raw number, checked only against its type (0 to 255, −128 to 127 or 0 to 65535).

**Writing.** "review changes" lists every change by label, name and meaning (for example
"Aux LEDs while off `auxrgb_off_mode`: low, red → off"); "write settings" writes only after
that confirmation, and "cancel" keeps the edits. Only the changed bytes
are written. On a light that never saved its settings, the page writes all of them, with
the defaults for the rest, and the marker that tells Anduril they are saved last. Then
it reads the EEPROM back and compares it. If that succeeds, the page shows the new values
as the light's settings; the light starts with them once it is disconnected. Reconnecting
the light discards edits that were not written.

**The keys are at both ends.** "review changes", "apply favourites" and "undo edits" are
shown above and below the settings, so you do not have to scroll through the list. What
"apply favourites" did and the list to confirm appear above the settings; the page scrolls
to the confirmation when you open it from the bottom.

**After flashing.** Once a flash is verified, the page reads the EEPROM again and opens the
settings of the firmware it just wrote below the result. They are usually the new firmware's
defaults, because flashing erases the settings: apply your favourites or change values, review
and write, all without reconnecting. After the write the flash result stays on the page. If
the written image is not a release build the page knows (a restored backup of your own build),
no settings are shown; reconnect to see them read-only.

**The backup keeps the old settings.** Writing needs the backup read in this session (after a
flash, the one read before it, which holds the settings from before both writes), and
that backup stays as it was: in this browser, or as a ZIP you save. If the read-back
differs or the connection is lost, the page names the first differing setting and asks you
to reconnect; the backup from before the write still holds the old settings. If it is not
kept in this browser, save it as a ZIP before reconnecting.

**Read-only lights.** When the flash is not a release hex the page knows and no known build's
default values are found in it (vendor firmware with its own settings, your own builds), or
the default values of several builds with different layouts are found, the page cannot know
where each setting sits in EEPROM, and a value could land on the wrong byte. It then shows the
raw EEPROM read-only, says why, and offers **Report
this build on GitHub**. If the flash is byte for byte the hex of an older upstream Anduril
release whose settings layout the page does not have, the page names that release and build.
The link opens GitHub's issue form with the MCU, model number, version string, the flash
checksum, that release (or "none") and the EEPROM bytes filled in, and asks you to attach the
backup ZIP; nothing is sent until you submit it there. Locked and empty lights show no settings.

ISP lights (attiny85, attiny1634, through a USBasp) can be edited like UPDI lights. Writing
their settings is marked **experimental**: it has been checked on few lights so far, so keep
the backup.

## Favourite settings

The section **Favourite settings**, below the update frame, keeps one set of settings you want
on every light: a ramp ceiling, aux LEDs off, a strobe mode, auto lock. The set stays in this
browser and is never sent anywhere.

Favourites are stored **by meaning**, not as bytes: a strobe mode by its name (lightning storm
is 2 on one build and 3 on another), a level relative to the ramp size ("level 120 of 150"), a
tint by its channel mode ("Tint, blend"), aux LEDs by pattern and colour names. That is why one
set fits lights with different builds.

**Edit without a light.** **edit** opens all settings of the builds of the newest release, with
the same tables and ramp axis as the settings of a light. Mark a setting to include it; an
unmarked setting shows the most common default and cannot be changed. Options that only some
builds have, such as some strobe or channel modes, are offered too. **save** stores the
marked settings, **cancel** leaves the stored set as it was, **remove all** asks first. This
works without a connected light and in browsers without Web Serial.

**Mark on a light.** In **Settings of this light**, ☆ next to a setting stores its value, the
edited one if you changed it, as a favourite; ★ removes it again. Nothing is written to the
light. A value the build does not name cannot be a favourite; the editor says why. The channel
modes in rotation can only be marked here, not in the editor without a light.

**Calibration is excluded.** Temperature calibration, voltage correction, jump start level and
the aux driver current rows belong to one light's hardware and are never favourites.

**Apply.** With favourites stored, **apply favourites** fills in those that fit the connected
light's build as ordinary edits, then lists what changed, what was already set, and what is not
available on this build with the reason (a mode the build lacks, a setting it does not have, a
level outside its range). A favourite is never mapped to another value. Nothing is written
until you review the changes and confirm them, exactly as for any other edit; the light's
backup, the write and the read-back are the same.

**Export.** **Export all** in the backup overview also includes the favourites; importing such
a file replaces the stored favourites (see below).

## Backups in this browser

Each light is recognised by its chip's factory serial number, read from the signature row
(the readout shows it). Every backup of an identified chip is kept in this browser
(IndexedDB) under that chip, and the same content is stored only once: reconnecting an
unchanged light only updates "last seen", while changed settings give a new state.

When a known light connects, its entry in **Backups in this browser** opens with its stored
states, newest first. Each can be downloaded, or its flash restored onto the connected light
(the progress shows in the wizard frame). You can name each light there. States and lights
are deleted only when you delete them. A reconnect during recovery keeps the session's
backup only for the same chip; another light gets its own fresh backup first.

**Backups in this browser**, below the wizard, lists every stored light with its name (or
MCU) as heading and MCU, serial number, number of states and last seen in aligned columns.
It works without a connected light and in browsers without Web Serial. Open a light to see
its states in a table: date, model, version and content (flash and EEPROM each as a small
fingerprint mark plus the first checksum digits, with the full SHA-256 values folded away).
There you can download a state as backup ZIP, rename the light, and delete a state or the
whole light, each after a confirmation. Restoring is offered for the connected light only.
The wizard and the overview show the same data: a change in one shows in the other at once.

The page asks the browser for persistent storage, and the overview shows whether it was
granted. Without it the browser may clear the backups, so export a copy.

## Backup ZIP format

A backup ZIP is named `<name or model>_<mcu>_<date-time>.zip` and holds:

- `flash.hex`, `eeprom.hex`, `fuses.hex` and `userrow.hex` as Intel HEX from offset 0, as
  `avrdude -U <mem>:r:<file>:i` writes them;
- `backup.json` with MCU, signature, serial number, chip name, model, version and the
  SHA-256 of each section.

Restore accepts this ZIP and checks the flash checksum before writing anything. Flash `.hex`
files from older backups (`…_<mcu>_<date-time>_flash.hex`) are still accepted.

## Export and import

**Export all** and **import** are in the backup overview. Export all downloads the whole
library as one ZIP (`library.json` plus one folder per state). Import takes such an export
or a single backup ZIP, verifies every checksum and merges without duplicates.

When favourite settings are stored, the export also holds `favourites.json`. Importing an export
with favourites replaces the stored favourites and the import message says so; an export without
them, or a single backup ZIP, leaves them unchanged. Favourites saved by a newer version of the
page are not imported, and the message says so; the backups in the file are imported anyway.

## Privacy

Serial numbers, chip names and backup data stay in your browser. The page never sends them
anywhere; they only leave the browser in files you download.

## ISP lights and the USBasp

Lights with ISP MCUs (attiny85, attiny1634) are flashed over a USBasp (experimental, WebUSB),
such as the classic Hank/Emisar kit, with the same backup, flash, verify and restore steps as
UPDI lights. avrdude remains an alternative. A USBasp cannot flash UPDI lights.

ISP chips have no serial number, so their backups are kept by model instead: one entry per
MCU and model number found in the flash, named after the model as in the readout (e.g.
"hank noctigon-dm11-boost"). Such an entry can hold backups of several lights and has no name
of its own. A backup without a model number is only offered as ZIP. Restoring a stored state
or a file onto an ISP light always asks first, since the page cannot tell which light it came
from. Every reconnect of an ISP light starts a new session with a new backup.

Browser access to the USBasp needs WebUSB (Chrome, Edge) and, depending on the system:

- **Windows:** the WinUSB driver, installed with Zadig. avrdude 7+ keeps working with it,
  avrdude 6 does not.
- **Linux:** the udev rule
  `SUBSYSTEM=="usb", ATTR{idVendor}=="16c0", ATTR{idProduct}=="05dc", MODE="0660", TAG+="uaccess"`.
- **macOS:** nothing.

See the [hardware help](https://zeroflow.github.io/anduril-webflasher/hardware.html#usbasp)
for details.

## Flashing from an Android phone

UPDI lights can be flashed from an Android phone in Chrome with the CH340-based USB UPDI pogo
adapter (thefreeman's, for example), plugged into the phone over USB OTG: a USB-C to USB-C
cable or an OTG adapter. "UPDI adapter (serial)" then opens Chrome's USB device list, which
shows only CH340 adapters. Backup, flashing, verify and settings work as on a computer.

- Only the CH340 works on Android. Adapters with other USB-serial chips (CP2102, FT232,
  CH9102) are not supported there.
- Chrome's serial port chooser (Web Serial) on Android lists only Bluetooth devices, never a
  USB adapter, so the page reaches the adapter over WebUSB instead.
- An adapter chosen before is reused without the device list, for example after a reload, as
  long as it stays plugged in. After unplugging it, choose it in the list again: the CH340 has
  no USB serial number, so Chrome forgets it when it is unplugged.
- Turn Chrome's "Desktop site" off. With it on, the page does not see Android and offers only
  Bluetooth devices.

See the [hardware help](https://zeroflow.github.io/anduril-webflasher/hardware.html#android).

## The look

The page is laid out like an instrument front panel. The device readout sits on one dark
display: the model number and, smaller, the build date as Version Check blinks them (dots in
rows of five, 0 as a short bar); next to them the model name, the MCU, the signature, the
serial, the flash size and whether the build is the latest release. The flash key names the
release it writes. The current step is set in reverse, and results are announced with a lamp.

Each colour has one meaning:

| Colour | Meaning |
|--------|---------|
| blue   | the primary key and keyboard focus |
| green  | verified |
| amber  | working, an update waiting to be flashed, or caution |
| red    | fault |

The colours of the light's own LEDs appear only in the aux LED editor, each as a lamp in its
bezel with its name: they are content, not a meaning. A red aux lamp is not a fault.

Text that must be read before acting is a **caution**: an amber frame with a lamp and the word
"caution" (for example "Settings are reset to the firmware's defaults" above the flash key, or
an experimental MCU). Errors and refusals have a red frame. Explanations of why something
happens or how it works sit behind a small **?** key next to what they explain; activating it
opens the text below, without covering anything. A short one also shows as a tooltip when the
pointer rests on the key.

At the top right, the **explanations** switch (**off** / **on**) opens or closes every **?** on
the page at once; it starts off. The theme switch next to it offers **system**, **light** and
**dark**. Both choices are stored in the browser and applied before the page first renders.

| Light | Dark |
|-------|------|
| ![Wizard after backup and identification, light theme](screenshots/wizard-light.png) | ![Wizard after a verified flash, dark theme](screenshots/wizard-dark.png) |
