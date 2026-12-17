# Testing `flash()` and `retry()`: sources, hex modes, failed flashes

The procedure for checking the widget's firmware flash by hand (add-widget-flash): with fake lights in the dev server, and with real lights for the hardware check. The switches below are development-only; none of them reach a build.

## Tools

**Fake lights** (dev server only, `src/dev-fake.ts`): a light running a catalog build, with saved settings:

```
?fake=attiny1616&hex=sofirn-sp10-pro&release=r2026-10-26&settings=saved   # 0631, UPDI, not the latest release
?fake=attiny85&hex=hank-emisar-d18&release=r2026-10-26&settings=saved      # 0141, ISP (USBasp), no serial number
?fake=attiny1616&empty                                                      # erased flash: no version string
```

Add `failwrite` to make every connection fail after 20 page writes (the retry then fails again; that shows the retry key on every round), or `slow` to watch the progress.

**Firmware files.** Catalog hex files are in `public/releases/<tag>/hex/`. They cover the hex mode outcomes "the light's own model" and "another known model":

| File | Version string | On a 0631 light |
|---|---|---|
| `public/releases/r2026-12-11/hex/anduril.m0631.r2026-12-11.sofirn-sp10-pro.hex` | `0631.2026-12-11` | own model |
| `public/releases/r2026-12-11/hex/anduril.m0632.r2026-12-11.sofirn-sc21-pro.hex` | `0632.2026-12-11` | another model |
| `public/releases/r2026-12-11/hex/anduril.m0141.r2026-12-11.hank-emisar-d18.hex` | `0141.2026-12-11` | another model on another MCU (attiny85) |

Firmware without a version string and with a model the catalog does not know are made with one command each. They write into `mock-flash/`, which is gitignored:

```
mkdir -p mock-flash
npx tsx -e "import {toIntelHex} from './src/lib/ihex'; import {writeFileSync} from 'node:fs'; writeFileSync('mock-flash/no-version.hex', toIntelHex(new Uint8Array(2048).fill(0x0c)))"
npx tsx -e "import {toIntelHex} from './src/lib/ihex'; import {writeFileSync} from 'node:fs'; const b = new Uint8Array(2048).fill(0x0c); b.set(Buffer.from('9999.2024-04-20'), 100); writeFileSync('mock-flash/unknown-model.hex', toIntelHex(b))"
```

Neither is firmware that runs on a light. Flash them only to fake lights, or restore the backup ZIP afterwards.

**Settings.** For the 1-step flash, use "write the settings read before" on the example page (read the light first), or an EEPROM file from `npm run mock-eeprom` (see [testing-writeeeprom.md](testing-writeeeprom.md)): `07-first-save.hex` for the new build passes `layoutMode: 'enforce'`, and `03-out-of-range.hex` fails it.

## Procedure

1. Open `http://localhost:5173/examples/widget.html?fake=…`. For a 1-step flash with the settings read before, press "read the light" first.
2. In "Flash firmware" pick the source, the hex mode and the settings, and press "flash".
3. Check the confirmation against the expected matrix below. Wait until the **flash** key is pressable (0.7 s), then press it or cancel.
4. Check the widget's result and the result text on the page. After a flash, "read the light" shows the new build. It reads a new backup, which the "Backup" box offers as a new ZIP.

## Expected: source × hex mode

On `?fake=attiny1616&hex=sofirn-sp10-pro&release=r2026-10-26&settings=saved` (a 0631):

| Source | `enforce` | `advise` | `skip` |
|---|---|---|---|
| latest | confirmation names 0631 sofirn-sp10-pro, build 2026-12-11 (release r2026-12-11), no warning | same | same |
| catalog build `2026-09-12` | 0631 build 2026-09-12 | same | same |
| catalog build `2024-04-20` | `unknown-build`, nothing erased | same | same |
| hex `…m0631…sofirn-sp10-pro.hex` | "localhost gives firmware 0631 2026-12-11" | same | only the light is named |
| hex `…m0632…sofirn-sc21-pro.hex` | `mismatch` (model, 0631 expected, 0632 found), nothing erased | warning "the firmware is for model 0632, but this light is a 0631" | only the light |
| hex `…m0141…hank-emisar-d18.hex` | `mismatch` (model) | warnings for the model and for the MCU (attiny85 against attiny1616) | only the light |
| hex `mock-flash/no-version.hex` | `unknown-build` | warning "no version string" | only the light |
| hex `mock-flash/unknown-model.hex` | `unknown-build` | warning "model 9999, which the flasher does not know" | only the light |

On `?fake=attiny1616&empty`: "latest" is refused with `unknown-build`, and a 0631 hex under `enforce` with `mismatch` (none on the light).

Without settings, the confirmation says the settings are reset to the new firmware's defaults. Every verified flash shows "firmware written and verified" and the new build on the display.

## Expected: settings in the same call

| Settings | `layoutMode` | Expected |
|---|---|---|
| read before (same layout as the new build) | any | one confirmation, firmware and settings sections, "checked against 0631 sofirn-sp10-pro, release r2026-12-11"; both verified |
| `03-out-of-range.hex` | `enforce` | `invalid-image` before the confirmation; the fake's flash and settings unchanged (read again: build 2026-10-26) |
| `03-out-of-range.hex` | `advise` | the settings section lists the failed check; written after the press, `layoutChecked: no` |
| any, with hex `mock-flash/no-version.hex` and hex mode `skip` | `advise` | "The flasher does not know where this firmware keeps its settings"; written after the flash |
| any, with hex `mock-flash/no-version.hex` and hex mode `skip` | `enforce` | `unknown-build`, nothing erased |

## Expected: failed flash and retry

| Case | Expected |
|---|---|
| `&failwrite`, any source | `connection` with `detail: { stage: 'flash', retry: true }`; the widget shows "firmware not written", **reconnect and retry** and the link to the flasher page; the page's "retry the failed flash" button appears |
| then **reconnect and retry** | "Flash the firmware again?" with only **retry** / **cancel**, no hex mode warnings; no new backup in the "Backup" box |
| then **start over** | the retry key is gone; the widget says to restore the backup ZIP on the flasher page if the light stays dark |
| then "read the light" instead of the retry | the retry is given up and a new backup is read |
| the retry fails again (with `&failwrite` it always does) | the retry key is offered again, every round |
| **reconnect and retry**, then no port chosen in the browser dialog | the retry key stays |
| **reconnect and retry**, then **cancel** in the retry confirmation | the retry key stays, now labelled **retry** |

## Hardware

On real lights, from the published example page or the dev server without `?fake`:

1. A UPDI light, 1-step: read it, then flash "latest" with "write the settings read before". One confirmation; afterwards the light runs the new release with the settings it had.
2. Your own hex for another model: `advise` warns with both model numbers; `enforce` refuses with nothing erased (read the light again: unchanged).
3. Pull the adapter while the pages are written. The widget offers **reconnect and retry**. Plug it back in, press it, then press **retry**. Pull it again during the retry: the key is offered again. Then let the retry finish: the light runs the new firmware.
4. An ISP light over a USBasp: flash, then check that the fuses are unchanged. Read the light on the flasher page and compare the fuses with the backup ZIP's `fuses.hex`.

Record the results in [hardware-log.md](hardware-log.md).
