# `<anduril-light>`: read and write a light from your own page

`<anduril-light>` is a web component that lets another web page read an Anduril light,
write its settings and flash its firmware, with the same safety rules as the
[flasher](https://zeroflow.github.io/anduril-webflasher/)'s own settings editor: a full
backup before every write, a build match over every flash byte, a layout check, the user's
confirmation inside the component, only changed bytes written, and a read-back compare.

A working example is published with the site:
[examples/widget.html](https://zeroflow.github.io/anduril-webflasher/examples/widget.html)
([source](../examples/widget.html)).

- [Loading it](#loading-it)
- [read()](#read)
- [write()](#write)
- [writeEeprom()](#writeeeprom)
- [flash()](#flash)
- [Host requirements](#host-requirements)
- [The backup](#the-backup)
- [Events](#events)
- [Errors](#errors)
- [What the user sees](#what-the-user-sees)
- [Theming](#theming)
- [What your page receives](#what-your-page-receives)
- [Content Security Policy](#content-security-policy)
- [The v1 promise](#the-v1-promise)

## Loading it

One module script and one element:

```html
<script type="module" src="https://zeroflow.github.io/anduril-webflasher/widget/v1/anduril-light.js"></script>

<anduril-light id="light"></anduril-light>
```

The element shows the light's display ("no device"), status lamps and a connect key. Nothing
else needs to be set up.

Subresource Integrity (`integrity="sha384-..."`) does not fit this URL: v1 is updated in place
with additive changes, so its hash changes with every release. A page that wants a fixed file
can copy `anduril-light.js` to its own server and pass the `catalog` attribute (below).

**Attributes**

| Attribute | Meaning |
|-----------|---------|
| `catalog` | Base URL of the firmware catalog (`releases.json`, manifests, hex files, layouts). Default: the site the module was loaded from. Set it to use a mirror or a local copy. |
| `select-only` | The adapter keys only open the browser's chooser and keep the adapter picked (shown in the adapter box); they don't read the light. For a host that reads and writes with its own keys, through `read()` and the other methods. Without it, a key connects and reads the light. The element's `adapterSelected` says whether an adapter is chosen, and its `adapter` event (`detail.selected`) when that changes. |
| `host-retry` | The page shows its own Retry button for a failed flash and calls `retry()`; the element leaves its retry key out. Set it only while that button is there. The press that confirms the retry stays in the element. |
| `flasher` | Address of the flasher page that the element links to for restoring a backup ZIP. Default: the `catalog` address, for a site that has both. |

**Browsers:** UPDI lights need Web Serial (Chrome, Edge, recent Firefox), ISP lights over a
USBasp need WebUSB (Chrome, Edge). In a browser with neither, the element says so and every
call rejects with `unsupported-browser`.

**Connecting** needs a user gesture, because the browser's device chooser does. An adapter
already granted to your origin is used without asking. Otherwise:

- Called from your own click handler with `adapter: 'updi'` or `adapter: 'usbasp'`, the
  chooser for that adapter opens directly.
- Called from your click handler without `adapter`, the chooser opens directly when the
  browser has only one of Web Serial and WebUSB (Firefox: Web Serial). Chrome and Edge have
  both, so the element shows its connect keys ("UPDI adapter (serial)", "USBasp (ISP)") and
  the call waits until the user presses one.
- Called at any other time, the element shows its connect keys and the call waits.

`adapter: 'usbasp'` in a browser without WebUSB (or `'updi'` without Web Serial) rejects with
`unsupported-browser`. The element itself also reads a light when the user presses its connect
key without a pending call.

Only one operation runs at a time: a call made while another runs rejects with `busy` and
does not affect the running one.

## read()

```js
const light = document.getElementById('light');

document.getElementById('read').addEventListener('click', async () => {
  const r = await light.read();
  console.log(r.model, r.build, r.mcu, r.serial, r.layout?.fields.length);
});
```

`read(options?)` connects if needed, identifies the MCU, reads the full backup (flash, EEPROM,
fuses, user row or lock byte), matches the flash against the catalog, and resolves with:

| Field | Type | Meaning |
|-------|------|---------|
| `model` | `string \| null` | Model number, e.g. `"0461"`; from the version string when the build is not in the catalog; null without one. |
| `build` | `string \| null` | The build from the version string, the text after the model number's dot: a build date `YYYY-MM-DD`, or `0.<commit>` for firmware built from a checkout without release tags (loneoceans' builds for the Lume X1 report `0461.0.7b19a51`, so `build` is `"0.7b19a51"`). Such a build has no date. Firmware from before 2023-05-30 stores the date and the model without a dot (`202112130113`): `build` is `"2021-12-13"` and `model` `"0113"`, when the catalog has that model. Null without a version string. |
| `mcu` | `string` | `attiny1616`, `avr32dd20`, `attiny1634` or `attiny85`. |
| `name` | `string \| null` | Catalog name of the build, e.g. `hank-lume-x1`; for a build matched with a fork's layout the fork's own name (loneoceans' Lume X1 build `0461.0.7b19a51` is `fireflies-lume-x1-40w`, not upstream's `fireflies-lume-x1-attiny1616`); null for an unknown build. |
| `serial` | `string \| null` | Factory serial number as uppercase hex; null on ISP MCUs, which have none. |
| `eeprom` | `Uint8Array` | The whole EEPROM. |
| `layout` | `object \| null` | The build's settings layout (format below); null for an unknown build (the flash equals no catalog hex with a layout and no layout's default values are found in it), or when the catalog could not be read. |
| `evidence` | `string \| null` | How the build was matched: `"identical"` (the flash is a catalog hex whose build was reproduced byte for byte) or `"defaults"` (the build's default values were found once in the flash: vendor firmware, older releases, builds of a fork such as loneoceans' Lume firmware; treat writes as experimental). Null for an unknown build. |
| `backup` | `object` | The full backup (see [The backup](#the-backup)). |
| `catalogError` | `string \| null` | Why the catalog could not be read (offline, mirror down, your CSP); null when it was read. The light is still read and its backup handed over. |

`read()` takes the options `require` (see [Host requirements](#host-requirements)) and
`adapter` (see [Loading it](#loading-it)).

The connection and the backup stay open after `read()`. A later `write()` reuses the backup as
long as the same light (same MCU, signature and serial number) answers on the same connection.
ISP MCUs have no serial number, so on a USBasp only the signature is compared; the check right
before writing (step 8 below) catches another chip on the clip.

**The settings layout** is the JSON file the catalog publishes per build
(`releases/<tag>/layouts/...`; a fork's layouts are under `releases/<fork>-<commit>/layouts/...`, e.g.
`releases/loneoceans-7b19a51/`): `eepStart` (EEPROM address of the marker byte), `marker`
(`0xA5`), `size` (bytes of the settings struct after the marker), `fields` (each with `name`,
`offset`, `type` and `count`), `defaults` (hex), `build` (the commit built and the toolchain), `schema`
(format version) and `facts` (ramp size, channel modes, strobe modes, aux patterns and colours).
A field's EEPROM address is `eepStart + 1 + offset`; a field with `count` above 1 is an array,
its elements named `name[0]`, `name[1]`, ...

## write()

```js
document.getElementById('write').addEventListener('click', async () => {
  const file = document.getElementById('file').files[0];
  const bytes = new Uint8Array(await file.arrayBuffer());
  const eeprom = bytes[0] === 0x3a ? new TextDecoder().decode(bytes) : bytes; // ':' starts Intel HEX
  const r = await light.write({ eeprom, madeFor: { model: '0461', build: '2026-10-26' } });
  for (const c of r.changes) console.log(`${c.label}: ${c.from} → ${c.to}`);
});
```

`write(options)` takes:

| Option | Required | Meaning |
|--------|----------|---------|
| `eeprom` | yes | The image: Intel HEX text, or a `Uint8Array` starting at EEPROM address 0. |
| `madeFor` | yes | `{ model, build }`: the model number and build the image was made for, as `read()` reports them: a date `YYYY-MM-DD` or `0.<commit>`. |
| `require` | no | See [Host requirements](#host-requirements). |
| `adapter` | no | `'updi'` or `'usbasp'`, see [Loading it](#loading-it). |

In this order, the component:

1. refuses a call without `madeFor` (or with values that are not text) with `invalid-image`,
   before any device chooser opens;
2. reads a backup of the connected light, unless the one from `read()` still applies, and hands
   it to your page (`backup` event, `keepBackup`);
3. refuses a light whose build is not in the catalog with a layout (`unknown-build`) and a
   `madeFor` with no catalog entry with a layout (`unknown-build`). When the catalog cannot
   be read, it refuses with `catalog` instead (a backup read while the catalog was down is
   matched again first);
4. compares the layout of `madeFor` with the light's: EEPROM start, settings size, every
   field's name, offset, size and type, and the build facts (ramp size, channel modes, strobe
   modes, aux patterns and colours). Defaults are not compared. Any difference, or a layout
   without facts, refuses the write (`mismatch`, naming the first difference). An image made
   for another release with the same layout and facts is accepted;
5. checks the image: long enough to cover the settings block, the marker `0xA5` at the start
   of the block, every value in its field's range (`invalid-image`, listing the problems).
   Bytes outside the settings block are ignored and never written;
6. when nothing changes, resolves with `{ changes: [] }` without asking;
7. otherwise lists every changed setting by name with its old and new value and waits for the
   user to press **write** in the component. Only the user's own press counts: a click
   dispatched by a script does nothing. **cancel** rejects with `cancelled`;
8. after the press, reads the light's EEPROM again. If it differs from the one the write was
   planned from (another chip on the clip, or a change during the confirmation), it writes
   nothing, drops the backup and rejects with `light-changed`; the next call reads a new
   backup;
9. writes only the bytes of the changed fields, or the whole settings block with the marker
   when the light never saved settings, then reads the EEPROM back and compares the whole
   block (`verify` on a difference).

It resolves with:

| Field | Meaning |
|-------|---------|
| `changes` | One entry per changed setting (array fields per element): `label` (readable, as shown, e.g. "Ceiling, smooth ramp"), `name` and `field` (the Anduril name with its index, e.g. `ramp_ceils[0]`), `from` and `to` (by meaning, e.g. "level 130"), `old` and `new` (raw values). |
| `eeprom` | The EEPROM read back after the write. |

The light starts with the new settings after it is disconnected from the adapter.

## writeEeprom()

`write()` writes only to lights whose build is in the flasher's catalog with a settings layout.
Lights in the field run many older or unofficial firmwares the catalog does not have.
`writeEeprom()` writes an image made for **one exact firmware version**, for pages that have
their own settings maps. `layoutMode` decides how much the flasher's own layouts count:

- `enforce`: the flasher's layout has to be known, and the image has to pass its checks;
- `advise` (default): the flasher checks where it can and warns about everything it could not
  check or found wrong, then writes;
- `skip`: just write; the flasher only says which light it is.

| The light | `layoutMode: 'enforce'` | `layoutMode: 'advise'` (default) | `layoutMode: 'skip'` |
|---|---|---|---|
| Build with a layout in the catalog, the image passes its checks | written by meaning | written by meaning | written as bytes |
| Build with a layout in the catalog, a check fails (including bytes outside the settings block) | rejects (`invalid-image`, `mismatch` or `unknown-build`) | written as bytes, the failures as warnings | written as bytes |
| Build not in the catalog, or in it without a layout | rejects (`unknown-build`) | written as bytes, with a warning | written as bytes |
| Catalog unreachable | rejects (`catalog`) | written as bytes, the outage as a warning | written as bytes |

"Written by meaning": the confirmation lists the changes as settings ("Ceiling, smooth ramp
level 130 → level 120") and the result's `changes` holds them. "Written as bytes": your page
answers for what the bytes mean, and the confirmation lists the changed byte offsets with your
note (see [the confirmation](#the-confirmation-of-writeeeprom)). Either way the user confirms
with their own press, and the version check, backup, re-read and read-back apply.

With the default `version: 'strict'`, `writeEeprom()` insists on the exact version, whatever the
layout mode (`write()` also accepts an image made for another release with the same layout). It
also names your page in the confirmation.

**Which layout mode?** `read()` tells you before you write: when `r.layout` is not null, the flasher
knows the light's settings, and `layoutMode: 'enforce'` lets it refuse anything that does not fit.
For a build the flasher does not know (`r.layout === null`), `advise` writes with a warning to the
user; `skip` writes without one. With `advise` on a known build, a failed check reaches your page
only in the result (`layoutWarnings`), after the user has decided.

The usual flow of a page with its own maps: read the light, pick your map for its version,
compute the image, write it for exactly that version:

```js
const r = await light.read();
const map = myMaps[`${r.model}.${r.build}`];          // your own settings map, if you have one
if (!map) throw new Error('no settings map for this firmware');
const eeprom = map.encode(r.eeprom, wantedSettings);   // your code: Intel HEX or bytes
await light.writeEeprom({
  eeprom,
  madeFor: { model: r.model, build: r.build },         // compared with the light's version string
  note: 'ramp ceiling 150 → 120',
  layoutMode: r.layout ? 'enforce' : 'advise',
});
```

The write reuses the backup `read()` took. `r.backup.versionString` holds the version string
`madeFor` is compared with.

A file input, as on the example page:

```js
document.getElementById('write-raw').addEventListener('click', async () => {
  const file = document.getElementById('raw-file').files[0];
  const bytes = new Uint8Array(await file.arrayBuffer());
  const eeprom = bytes[0] === 0x3a ? new TextDecoder().decode(bytes) : bytes; // ':' starts Intel HEX
  const r = await light.writeEeprom({
    eeprom,
    madeFor: { model: '0631', build: '2024-04-20' },
    note: 'ramp ceiling 150 → 120',
    version: 'strict',
    layoutMode: 'advise',
  });
  console.log(`${r.bytes.length} bytes, layout checked by the flasher: ${r.layoutChecked}, version ${r.versionCheck}`);
  for (const w of r.layoutWarnings) console.warn(w);
});
```

`writeEeprom(options)` takes the options of `write()` and three more:

| Option | Required | Meaning |
|--------|----------|---------|
| `eeprom` | yes | The image: Intel HEX text, or a `Uint8Array` starting at EEPROM address 0. Intel HEX may cover only part of the EEPROM: the bytes it does not cover keep the light's values, in every layout mode. |
| `madeFor` | yes | `{ model, build }`: the model number (letters, digits and `=._-`, at most 16 characters, e.g. `0631`) and build of the firmware your layout describes: a date `YYYY-MM-DD`, or `0.<commit>` with 7 to 40 lowercase hex digits (e.g. `0.7b19a51`) for a build without release tags. A bare commit such as `7b19a51` is refused: pass the build as `read()` reports it. The user sees them as your page's claim, so they cannot be prose. |
| `note` | no | Text of at most 500 characters, shown to the user under "Note from {host}:" (as plain text; markup is shown literally). Say what the image changes. |
| `version` | no | `'strict'` (default) or `'warn'`; see below. |
| `layoutMode` | no | `'advise'` (default), `'enforce'` or `'skip'`: how much the flasher's own layouts count; see below. Not to be confused with `read()`'s `layout`, which is the layout itself. |
| `require` | no | See [Host requirements](#host-requirements). |
| `adapter` | no | `'updi'` or `'usbasp'`, see [Loading it](#loading-it). |

Options the component does not support reject with `invalid-options` before any device chooser
opens: a missing or malformed `madeFor` (including a build that is a bare commit without its `0.`), a `version` other than `strict` or `warn`, a `layoutMode`
other than `enforce`, `advise` or `skip`, a `layout` option (the name is `layoutMode`), or a note
that is not text of at most 500 characters. An image that is neither Intel HEX text nor bytes
rejects with `invalid-image`. The options are read once, at the call. Then the
component reads (or reuses) the backup and hands it to your page, as `write()` does, and (except
in layout mode `skip`) tries the catalog again if it could not be read. In layout mode `enforce`
it rejects with `catalog` when it still cannot: without it the component cannot tell whether it
knows the layout.

**The version check.** The component compares `madeFor` with the model number and build of
the version string in the light's flash. The build matches only as the same text: `0.7b19a51`
matches `0461.0.7b19a51` and nothing else, not a longer or shorter commit.

- `version: 'strict'` rejects with `mismatch` when they differ (`detail.field` `model` or
  `build`, with `expected` and `found`) or when the flash holds no version string
  (`detail.field` `version`, `found` `none`);
- `version: 'warn'` goes on to the confirmation, which states the version your page named and,
  as a warning, the one the light runs (or that the flash holds no version string) for the user
  to decide.

There is no mode without the check: it would only hide the outcome from the user, who is the
one confirming. The result's `versionCheck` is `match`, `differs` or `missing` either way.

**The layout mode.** The flasher's catalog has settings layouts for a few releases; your page may
have maps for many more, and the two can be out of step. `layoutMode` says how much the flasher's
layouts count:

- `layoutMode: 'enforce'`: **the flasher's layout has to be known.** A build not in the catalog with
  a layout rejects with `unknown-build` (after the version check), and an unreachable catalog
  with `catalog`. A known build is checked as by `write()`, steps 3 to 9: a build matched by its
  default values must have settings that fit its layout (`unknown-build` otherwise); when
  `madeFor` is in the catalog with a layout, its layout must agree with the light's
  (`mismatch`), otherwise the image is checked against the light's layout alone; the image laid
  over the light's EEPROM must change nothing outside the settings block, and must have the
  marker and every value in range (`invalid-image`); the confirmation lists the changes by
  meaning. A failed check rejects, in either version mode.
- `layoutMode: 'advise'` (default): the same checks run where the flasher knows the layout, but none
  rejects. When all pass, the write goes on as in `enforce`, with the changes by meaning.
  Otherwise the image is written as bytes (below), and the confirmation shows as a warning each
  failed check, that the catalog could not be read (with the reason), or that the flasher does
  not know this firmware's settings. The result lists them in `layoutWarnings`.
- `layoutMode: 'skip'` ("I know what I'm doing"): the flasher's catalog decides nothing. Every light,
  known or not, gets the byte write without warnings about the layout, and the catalog is not
  needed: the confirmation only says how the light was identified.

**What no mode relaxes**: the version check and its display, the backup before the write and its
handover, the user's own press of **write**, the EEPROM read again after it, writing only changed
bytes, and the read-back. The layout mode and the version mode are independent: `layoutMode: 'skip'`
with `version: 'strict'` still rejects an image for another build.

**Without the flasher's layout** (layout mode `skip`, or `advise` for a build the flasher has no
layout for or after a failed check), the image is taken as bytes from EEPROM address 0 and not
interpreted:

1. an image larger than the light's EEPROM rejects with `invalid-image`, stating both sizes;
   bytes the image does not cover keep their values;
2. when no byte differs from the light's EEPROM, it resolves without asking and writes nothing;
3. otherwise the component asks the user ([below](#the-confirmation-of-writeeeprom)). Only the
   user's own press of **write** counts; **cancel** rejects with `cancelled`;
4. after the press, the EEPROM is read again (`light-changed` if it differs);
5. only the changed bytes are written, from the highest offset to the lowest, the lowest changed
   byte last and alone: on a light that never saved settings, an Anduril image's marker `0xA5`
   at the start of the settings block is written last, so an interrupted write leaves the
   firmware on its defaults;
6. the whole EEPROM is read back and compared with the light's EEPROM changed by the image
   (`verify`, with `detail.field` the first differing offset, e.g. `0x1F`).

### The confirmation of writeEeprom()

The confirmation names your page by its **host name** (`location.hostname`, here
`example.org`), which the browser supplies and your page cannot choose; a page without one (opened
from a file) is "this page". For a write as bytes in the default `advise`, top to bottom:

```
Write 3 bytes of settings from example.org to the light?
example.org says these settings are for firmware 0631 2024-04-20.
⚠ Your light runs different firmware: 0631 2023-12-03.  (version: 'warn', only when it differs)
⚠ The flasher does not know where this firmware keeps its settings, so it cannot check
  what example.org changes. Write only if you trust example.org.
   Identified only by its version string 0631.2023-12-03.
Note from example.org:                                 (without a note: "example.org did not
   ramp ceiling 150 → 120                               say what this changes.")
Bytes at 0x01, 0x03, 0x06
Press "save ZIP" first to keep your current settings: the backup read before this write is
kept only while this page is open. Without it, the only way back is a factory reset, which
restores the firmware's defaults, not your settings.
[write] [cancel]
```

The backup line says instead that the settings are in the saved ZIP once the user saved it, or
that your page kept a backup when your keep hook did. The **write** key can be pressed only a
moment (0.7 s) after the confirmation appears, so a double click on your own button cannot
confirm it.

The layout line (⚠ marks warning styling) is one of:

- `advise`, a build the flasher has no layout for: as above;
- `advise` after failed checks: "The flasher found problems with these settings for 0281
  hank-lume-x1 (release r2026-10-26):", the list (e.g. "Ramp style = 7 is out of range (one of
  0, 1)"), and "Write only if example.org told you to expect this.";
- `skip`: none. Only the identification stays, e.g. "Identified as 0281 hank-lume-x1, release
  r2026-10-26."

Only the version line and the `advise` findings are styled as warnings. When the image is written
by meaning, the attribution line, the version line and your note stand above the list of
changes. `write()`'s confirmation has none of them.

It resolves with:

| Field | Meaning |
|-------|---------|
| `bytes` | The changed bytes, ascending: `{ offset, old, new }`. |
| `changes` | As for `write()` when the layout was checked; `[]` otherwise. |
| `layoutChecked` | `true` when the image passed the flasher's checks against its own layout and was written by meaning; `false` when it was written as bytes, including in `advise` after a failed check (see `layoutWarnings`). |
| `versionCheck` | `match`, `differs` or `missing`. |
| `layoutWarnings` | Layout mode `advise`: the flasher's checks that failed, the unreadable catalog, or that the flasher has no settings layout for this firmware, as shown to the user; `[]` otherwise. Display text, not a format to parse. |
| `eeprom` | The EEPROM read back after the write (the light's EEPROM when nothing changed). |

`writeEeprom()` adds the error code `invalid-options`, and uses `invalid-image`, `mismatch`,
`catalog`, `unknown-build`, `cancelled`, `busy`, `light-changed`, `connection` and `verify` as
described above, plus the connection codes of `read()`.

**What the checks protect against.** The version check, the layout modes, the confirmation and
the delayed write key protect the user from a *careless* page: a wrong file, a wrong version,
a double click. They cannot protect against a page that means harm: it runs in the same
document as the component, so it can draw over the confirmation or change it. The user trusts
the page they run it on, as with any site they let reach their light.

If your layout is wrong for the light (for example a vendor build with the same version string
but other options), the user's settings can end up wrong. The backup taken before the write
holds the previous EEPROM, and Anduril's factory reset restores the build's defaults.

## flash()

`flash()` writes firmware to the connected light: the latest catalog release for its model, a
named catalog build, or your page's own Intel HEX. A chip erase clears the settings too, so a
flashed light starts on the new firmware's defaults unless you hand `flash()` the settings to
write right after it.

```js
const r = await light.flash({ source: 'latest' });
// r: { source: 'catalog', model: '0631', build: '2026-12-11', name: 'sofirn-sp10-pro',
//      layout: {...}, evidence: 'identical', hexWarnings: [], flashVerified: true }
```

| Option | Type | |
|---|---|---|
| `source` | `'latest'`, `{ build, model? }` or `{ hex }` | required, see below |
| `hexMode` | `'enforce'`, `'advise'` or `'skip'` | default `'advise'` |
| `eeprom` | `{ bytes, layoutMode? }` | settings written after the flash (1-step), see below |
| `require` | object | [host requirements](#host-requirements) |
| `adapter` | `'updi'` or `'usbasp'` | as for `read()` |

The options are read once, when you call. Unknown or malformed options reject with
`invalid-options`, and a hex that is not Intel HEX, is empty, or has data beyond the flash of
every light the flasher knows rejects with `invalid-image`. In both cases nothing is
connected.

### Sources

- `'latest'`: the newest catalog release for the light's model number, taken from the version
  string in the backup. A light whose flash holds no version string has no model to look up:
  `unknown-build`. Name the model with `{ build, model }` instead.
- `{ build: '2026-10-26', model: '0631' }`: that catalog build. `model` defaults to the light's.
  A combination the catalog does not have rejects with `unknown-build`.
- `{ hex }`: your firmware, as Intel HEX text or the bytes of the `.hex` file.

A catalog source that cannot be fetched rejects with `catalog`. Your own hex works without the
catalog, except in `hexMode: 'enforce'`, which needs it to know the model.

### hexMode

`hexMode` decides how much the version string in the firmware has to agree with the light (the
model in the light's backup and its detected MCU):

| The firmware's version string | `enforce` | `advise` (default) | `skip` |
|---|---|---|---|
| names the light's own model | flashed | flashed | flashed |
| missing (or more than one) | rejects (`unknown-build`) | warning, flashed | flashed |
| names a model the catalog does not know | rejects (`unknown-build`) | warning, flashed | flashed |
| names another model, or the light reports none | rejects (`mismatch`, `field: 'model'`) | warning with both models, flashed | flashed |
| names a model whose catalog MCU is not the light's | rejects (`mismatch`, `field: 'mcu'`) | warning, flashed | flashed |
| The confirmation names | the light and the firmware | the light, the firmware and the warnings | the light only (for every source) |

`'latest'` always passes. A named catalog build of another model is checked like your own hex.
The warnings the user confirmed come back in `hexWarnings`.

**Never relaxed by any mode:** the full backup, handed to your page before anything is erased;
the trusted press on an armed key; the firmware has to fit the detected chip's flash
(`invalid-image`); fuses are never written; the flash is read back and compared; a locked light
is refused (`locked`); the confirmation names your page by its host name; and after the press
the EEPROM is read again (`light-changed` when it changed).

### Settings: 1-step or 2-step

**1-step:** pass `eeprom: { bytes, layoutMode? }` and the settings are written right after the
verified flash:

```js
const r = await light.read();
const result = await light.flash({ source: 'latest', eeprom: { bytes: r.eeprom } });
// result.settings: { bytes: [...], layoutChecked: true, layoutWarnings: [], eeprom: Uint8Array }
```

The image is taken to be made for the build being flashed, so there is no `madeFor`. It is
laid over an erased EEPROM (`0xFF`), and `layoutMode` works as in
[`writeEeprom()`](#writeeeprom), against the layout of the **new** build: a catalog source gives
it directly, your own hex is matched against the catalog the way `read()` matches a flash.
Every check of the firmware and of the settings runs before the chip is erased: an image that
`layoutMode: 'enforce'` refuses rejects the whole call with nothing erased. Without a layout
for the new firmware, `enforce` rejects (`unknown-build`), `advise` warns and writes, `skip`
writes. One confirmation covers firmware and settings.

Carrying settings from one build to another is your page's job: the bytes are written as you
give them. `r.eeprom` from `read()` fits the new build only when its layout is the same; when
it is not, `layoutMode: 'enforce'` refuses it, and `advise` writes it after a warning.

**2-step:** call `flash()` without `eeprom`; the light starts on the firmware's defaults. Then
call `writeEeprom()` with `madeFor` naming the flashed build. It reads a new backup first (the
backup of the old firmware no longer describes the light). Let your users choose either way if
you like.

### Updating many lights from your own settings database

A page that keeps each light's settings itself (for example by serial number, with the
release they belong to) can update a light's firmware and put its settings back in one
call per light:

```js
const r = await light.read();                        // backup handed to your page
const entry = myDb.find(r.serial);                   // your record for this light
const target = myNewestBuild(r.model);               // e.g. '2026-12-11', chosen by your page
const bytes = myConvert(entry, r.model, target);     // your settings, encoded for that build
const result = await light.flash({
  source: { build: target, model: r.model },
  eeprom: { bytes, layoutMode: 'enforce' },
  require: { serial: r.serial },
});
myDb.store(r.serial, target, result.settings.eeprom); // the light now runs `target`
```

- **Name the build** in `source` instead of `'latest'`. Your bytes are encoded for one build,
  and the newest build in your own data may not be the newest in the catalog. With the build
  named, `layoutMode: 'enforce'` checks your bytes against that build's layout before
  anything is erased.
- **Converting the settings is your page's job** (fields move, appear and disappear between
  releases). Keep per-light calibration (`voltage_correction`, `therm_cal_offset`): the
  record belongs to one driver.
- **A light already on the target build** needs no flash: call `writeEeprom()` with
  `madeFor: { model, build: target }`. It writes nothing when the light already holds the
  bytes.
- **`require: { serial }`** refuses another light put on the adapter between `read()` and
  the flash. ISP lights have no serial: your page has to know which record it is.
- **One press per light** stays: the user confirms each flash in the component. A failed
  flash keeps its retry (see [below](#when-a-flash-fails-retry-and-restore)); store the
  record only after `flash()` resolves.

### The confirmation

One confirmation, its **flash** key pressable 0.7 s after it appears and only by the user's own
press. It names your page by host name and has up to two sections:

- **Firmware:** the light (model, name, build) and the firmware: the catalog build, or for your
  hex "example.org gives firmware 0631 2024-04-20 for the connected light" (or that it has no
  version string), then the `hexMode` warnings. In `skip`, only the light.
- **Settings** (1-step): the number of bytes, the catalog build they were checked against or
  the `layoutMode` warnings, and that the light's current settings are erased and the backup
  holds them. Without `eeprom`: that the settings are reset to the new firmware's defaults.

### The result

| Field | |
|---|---|
| `source` | `'catalog'` or `'host'` |
| `model`, `build`, `name`, `layout`, `evidence` | the new firmware, as `read()` reports a light (`name`, `layout`, `evidence` are null for firmware the catalog does not have) |
| `hexWarnings` | the warnings the user confirmed (`[]` without any) |
| `flashVerified` | always `true` (a failed read-back rejects) |
| `settings` | 1-step only: `bytes` (the bytes written over the erased EEPROM), `layoutChecked`, `layoutWarnings`, `eeprom` (read back) |

### When a flash fails: retry and restore

A lost connection or a read-back that differs rejects with `connection` or `verify`, with
`detail: { stage: 'flash' | 'settings', retry: true }`. The message tells the user to reconnect
and retry, and, when the firmware stage failed, to restore the backup ZIP on the flasher page if
the light stays dark. When only the settings stage failed, the firmware is verified and the
light runs on its defaults.

The component keeps the failed flash **in memory only**: the firmware, the settings and the
backup from before. It shows a **reconnect and retry** key (just **retry** after a failed
read-back on an open connection). After the reconnect it checks that the light is the one whose
flash failed: the same MCU and signature, the same serial number where the chip has one, and a
flash that holds either the backup's firmware or pages of the new firmware and erased pages,
with at most two other pages (the page being written when the connection was cut, or one that
failed the read-back). Then one press of the armed **retry** key runs the flash again (only the
settings, when the flash was verified). No second review, no hex mode check, no new backup event.

The retry can run as often as it fails: a retry that fails again offers the key again. The key
also stays when the reconnect finds no adapter or no light, and when the user cancels the
retry's confirmation.

`el.retry()` lets your page do the same and wait: it resolves like `flash()`, rejects with
`invalid-options` when no flash failed, and with `light-changed` when another light is on the
adapter. When the user uses the component's own key, the outcome reaches you through `state`
events (and `el.state.retry` is null again).

The failed flash is dropped by **start over**, by removing the element, by a page reload, by
any other call (`read()`, `write()`, `writeEeprom()`, `flash()`), and when the reconnected light
fails the check. The component then points to restoring the backup ZIP on the flasher page.
Your page should keep the backup it was handed (see [the backup](#the-backup)): it is the way
back for a light that stays dark.

The manual test procedure for `flash()` and `retry()` is in [testing-flash.md](testing-flash.md).

## Host requirements

`read()`, `write()` and `writeEeprom()` take an optional `require` to accept only certain lights:

```js
await light.read({ require: { model: '0461' } });
await light.write({ eeprom, madeFor: { model: '0461', build: '2026-10-26' }, require: { build: '2026-10-26' } });
```

| Field | Compared with |
|-------|---------------|
| `model` | model number from the light's version string |
| `mcu` | the MCU |
| `build` | build from the light's version string, `YYYY-MM-DD` or `0.<commit>`, compared as the same text |
| `serial` | factory serial number (case and spaces ignored) |

A value that differs rejects with `mismatch`, and the error's `detail` names `field` (`model`,
`mcu`, `build` or `serial`), `expected` and `found`. `read()` checks before the EEPROM is handed over, so a page that only
wants its own model never receives another light's backup. Requirements only narrow: they
cannot relax the layout check of `write()`. In `writeEeprom()` they are checked in either
version mode.

## The backup

Every backup the component reads is handed to your page before anything is written, as a
`backup` event:

```js
light.addEventListener('backup', (e) => {
  const { backup, zipName, zip } = e.detail;
  const url = URL.createObjectURL(new Blob([zip()], { type: 'application/zip' }));
  // offer `url` as a download named `zipName`, or upload zip() to your server
});
```

`zip()` returns the same ZIP the flasher saves (Intel HEX per section and `backup.json` with
the checksums; see the [backup ZIP format](guide.md#backup-zip-format)). `backup` holds `mcu`,
`signature`, `serial`, `createdAt`, `modelNumber`, `versionString`, `flashEmpty` and
`sections` (`flash`, `eeprom`, `fuses`, and `userrow` or `lock`, each with `address`, `data`
and `sha256`).

**keepBackup.** To keep the backup before the user is asked to confirm a write, set an async
function. The component awaits it and shows its result as the word of its keep lamp; a throw
shows a fault with the message:

```js
light.keepBackup = async ({ zip, zipName }) => {
  await fetch('/backups/' + zipName, { method: 'PUT', body: zip() });
  return 'kept on server';
};
```

The hook is awaited without a time limit: one that never settles holds the operation (and
"start over") until it does. Neither the result nor a failure blocks the write: the backup has been read and offered, and
the user can always save it with the component's own **save ZIP** key. The ZIP lamp shows
"ZIP not saved" until they do.

The component stores nothing itself: no IndexedDB, no localStorage, no cookies. It makes no
request except fetching the catalog.

## Events

| Event | `detail` |
|-------|----------|
| `backup` | `{ backup, zipName, zip() }`, once per backup read, before any write. |
| `state` | `{ phase, section?, stage?, done?, total?, code?, message? }` on every change of step or progress. |

`phase` is one of `idle`, `connecting`, `reading`, `ready`, `confirming`, `flashing`, `writing`,
`verifying`, `failed`. While `flashing`, `stage` is `erase`, `write` (`done` and `total` count
pages) or `verify` (bytes of the flash read back); the settings of a 1-step flash are `writing`
and `verifying`. While `reading`, `section` is the memory being read (`flash`, `eeprom`,
`fuses`, `userrow`, `lock`) or `catalog` while the build is matched, with `done` and `total`
in bytes. While `writing` and `verifying`, `done` and `total` count bytes (`verifying`: the
EEPROM read back). `failed` (after a
lost connection or a failed verify) carries the error's `code` and `message`.

```js
light.addEventListener('state', (e) => {
  const { phase, done, total } = e.detail;
  progress.textContent = total ? `${phase} ${Math.round((done / total) * 100)} %` : phase;
});
```

The element's `state` property gives the whole session state at any time. Its shape is not
part of the v1 promise (it may change between releases); for progress use the `state` event,
whose `detail` is.

## Errors

Every rejection is an `AndurilLightError` with a `code` and the `message` the component
shows. The class and the list of codes can be imported from the module:

```js
import { AndurilLightError, ERROR_CODES } from 'https://zeroflow.github.io/anduril-webflasher/widget/v1/anduril-light.js';
```

| Code | When |
|------|------|
| `cancelled` | The user pressed cancel in the confirmation, or "start over" during it. |
| `busy` | Another operation is running. |
| `unsupported-browser` | Neither Web Serial nor WebUSB. |
| `no-adapter` | The user closed the device chooser or the connect keys, or the adapter could not be opened. |
| `no-light` | The adapter opened, but no light answered, or the chip is not an MCU of any catalog light. The component shows the same advice as the flasher. |
| `locked` | The light's lock bits prevent reading. Nothing is erased (also by `flash()`); unlocking needs the flasher. |
| `unknown-build` | `write()`: the catalog was read, and the light's build or the `madeFor` build is not in it with a layout. `writeEeprom()` (layout mode `enforce` only): the light's build is not in the catalog with a layout, or was matched by its default values and its settings do not fit that layout. `flash()`: `'latest'` on a light without a version string, a catalog build that does not exist, in hex mode `enforce` a firmware without a version string or of an unknown model, and in layout mode `enforce` settings for a firmware without a layout. |
| `catalog` | `flash()` from a catalog source, or with your hex in hex mode `enforce`; `write()`, `writeEeprom()` in layout mode `enforce`: the catalog could not be read (offline, mirror down, your CSP). `read()` resolves instead, with `catalogError`; `writeEeprom()` in layout mode `advise` (the default) states it in the confirmation, in `skip` does not need it. |
| `mismatch` | A [host requirement](#host-requirements) differs, the layouts of image and light differ, or (`writeEeprom()` in version mode `strict`) the light's version string differs from `madeFor` or is missing, or (`flash()` in hex mode `enforce`) the firmware is for another model (`field: 'model'`, `expected` the light's or `none`, `found` the firmware's) or MCU (`field: 'mcu'`). `detail.field`, `detail.expected` and `detail.found` name the difference; for a layout difference they are display text (e.g. `field ramp_ceils`, `settings size`, `channel modes`), not a format to parse. |
| `invalid-image` | `write()`: no `madeFor`, no image, or the image is too short, lacks the marker or holds a value out of range (`detail.problems`). `writeEeprom()`: no image, broken Intel HEX, an image larger than the EEPROM, and (layout mode `enforce`) a value out of range, no marker, or bytes changed outside the settings block. `flash()`: a hex that is not Intel HEX, empty or beyond every flash (before connecting), firmware larger than the light's flash, or settings refused as for `writeEeprom()`. |
| `invalid-options` | `writeEeprom()`: a missing or malformed `madeFor` (a build that is neither `YYYY-MM-DD` nor `0.<commit>`), an unknown `version` or `layoutMode`, the option `layout` (it is `layoutMode`), or a note that is not text of at most 500 characters. `flash()`: an unknown option, source, `hexMode` or `layoutMode`. Nothing was connected. `retry()`: no failed flash to retry. |
| `light-changed` | `retry()`: the reconnected light is not the one whose flash failed (the failed flash is dropped). `write()`, `writeEeprom()`, `flash()`: after the user pressed write or flash, the light's EEPROM differed from the one the write was planned from. Nothing was written; the next call reads a new backup. |
| `connection` | The connection was lost while reading or writing. No partial backup is handed over; after a lost write the backup from before it holds the previous settings. After `flash()`: `detail.stage` and `detail.retry`, see [retry and restore](#when-a-flash-fails-retry-and-restore). |
| `verify` | The settings read back differ from those written (`detail.field`: the first difference; for a write without the flasher's layout the offset, e.g. `0x1F`). After `flash()`: the flash or the settings read back differ; `detail.stage` and `detail.retry`. |

New codes may be added within v1; treat an unknown code like `connection`.

## What the user sees

The component shows the flasher's display (model and name, MCU, signature, serial number,
flash size, build), a status line with lamps for the adapter, your page's keeping of the
backup and the ZIP, the current step with a progress bar, the confirmation with every change,
and the result ("settings written and verified" with the number of changes, or "{n} bytes
written and verified" after a `writeEeprom()` without the flasher's layout, "firmware written and
verified" after a `flash()`). After a flash the display shows the new firmware. Its keys are the
connect keys, **save ZIP**, **start over**, and after a failed flash **reconnect and retry**. Start over disconnects and discards the session
backup (a running read or write is let finish first). Removing the element from the page does
the same and settles a waiting call: `no-adapter` for the connect keys, `cancelled` for a
confirmation. Moving the element within the page keeps the session.

## Theming

The component draws into its own shadow root and changes nothing in your page's styles. (Its
**save ZIP** key adds a hidden download link to your page's body for a moment, as browsers
need for a download.) It keeps its container query inside the shadow root, so it can sit in
a flex item, grid track or inline-block. It follows
your page's `color-scheme` (light values when none is set). Three custom properties can be
set on the element:

```css
anduril-light {
  --anduril-accent: #8a2be2;     /* focus ring and primary key */
  --anduril-background: #fff;    /* panel background */
  --anduril-font: Inter, sans-serif;
}
```

Without `--anduril-font` it uses Archivo when your page loads that font, else the system UI
font; it loads no fonts itself.

## What your page receives

Be clear with your users about this: a page that uses the component receives the light's
**factory serial number**, its **whole flash** (the installed firmware) and its **whole
EEPROM** (the settings), with every `read()` result and every `backup` event. The browser's
device chooser names your page's origin, so the user grants the adapter to your page, not to
this site. What your page does with the data is up to your page; the component sends nothing
anywhere.

The component guards against wrong images and honest mistakes. It cannot guard a user against
a hostile page, which already holds the port the user granted it.

## Content Security Policy

A page with a Content-Security-Policy needs the site in two directives:

```
script-src  https://zeroflow.github.io;
connect-src https://zeroflow.github.io;
```

`connect-src` covers the catalog fetches (use the mirror's origin with a `catalog`
attribute). The stylesheet is a constructed stylesheet and the component sets no inline
style attributes, so `style-src` needs no entry in current browsers. Browsers without
constructable stylesheets fall back to a `<style>` element in the shadow root, which needs
`style-src 'unsafe-inline'`. The ZIP download of **save ZIP** uses a `blob:` URL.

## Loading the catalog early

After a read the component needs the catalog's lists to name the build. `el.preload()` loads them in the background, all
at the same time, so that the result doesn't wait for them: call it when your page shows the component. It returns at
once, changes nothing on the display and never fails; what could not be loaded is loaded when it is needed. Each call
looks for new releases; without it, the lists are loaded with the first read.

## The v1 promise

Within `widget/v1/` the component changes only additively: new optional parameters, new result
fields, new events and new error codes. `flash()` and `retry()` were added this way: nothing
changed for pages that only read and write settings. The catalog paths it reads (`releases.json`, the
release manifests, `hex/` and `layouts/` below each release) and the layout format stay
compatible as long as v1 is published. A breaking change gets `widget/v2/`, and v1 stays
published.
