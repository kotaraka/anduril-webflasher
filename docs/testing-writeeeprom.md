# Testing `writeEeprom()` and `write()`: mock images, unknown lights

The procedure for checking the widget's EEPROM writes by hand: with fake lights in the dev server, and with real lights for the hardware check (add-host-layout-write 5.1). Everything here is development-only: none of the switches reach a build.

## Tools

**Fake lights** (dev server only, `src/dev-fake.ts`): `?fake=<mcu>` plus `hex=<catalog entry>` for a light running a catalog build, e.g. `?fake=avr32dd20&hex=hank-lume-x1&settings=saved`. The other variants are listed at the top of `src/dev-fake.ts`.

**Unknown lights: `?catalog=`** (dev server only, `src/dev-catalog.ts`). Works on the main page and on `examples/widget.html`, with fake and real lights. It only changes identification; flashing and the release list keep the real catalog.

| Parameter | Effect |
|---|---|
| `?catalog=nolayout` | the catalog has no layouts: a catalog build shows as "catalog build without a settings layout" |
| `?catalog=nomatch` | the catalog is empty: every light is identified by its version string only |
| `?catalog=offline` | every catalog read fails with HTTP 503 |

**Mock images: `npm run mock-eeprom`** (`scripts/mock-eeprom.ts`):

```
npm run mock-eeprom -- backup.zip --build hank-lume-x1              # from a light's backup ZIP
npm run mock-eeprom -- --build hank-lume-x1 --mcu avr32dd20         # never-saved light (defaults)
npm run mock-eeprom -- backup.zip --poke 0x06=120                   # without a layout: name the byte
npm run mock-eeprom -- eeprom.bin --poke 0x06=120 --made-for 0631/2024-04-20
```

It writes to `mock-eeprom/<build>-<release>/` (gitignored). Each folder has a `README.md` with the `madeFor` to enter and the expected result per file and mode:

| File | Image |
|---|---|
| `01-change.hex` / `.bin` | one setting changed (e.g. ramp ceiling 130 → 120), whole EEPROM |
| `02-partial.hex` | only the 16-byte record around that change |
| `03-out-of-range.hex` | `ramp_style = 7`: fails the flasher's checks. Restore the backup afterwards |
| `04-unchanged.hex` | the light's EEPROM as it is |
| `05-too-large.bin` | larger than the EEPROM |
| `06-broken.hex` | Intel HEX with a bad checksum |
| `07-first-save.hex` | only from defaults: a full settings block for a never-saved light |

## Procedure

1. Open `http://localhost:5173/examples/widget.html` (add `?fake=…` for a fake light, `?catalog=…` to make it unknown). Connect and read the light.
2. Save the backup ZIP from the "Backup" box. On a real light, keep it until the end.
3. `npm run mock-eeprom -- <that zip> --build <its build>` (or `--poke <offset>=<value>` for a release without a layout; the offset from the host's own map).
4. In the example page enter the `madeFor` from the README, pick the version and layout mode, load an image and press "write with writeEeprom()".
5. Compare against the expected results below and the README. Restore the backup ZIP at the end.

## Expected results

Default mode is `advise`. Options the flasher does not support (e.g. `madeFor` that is not a model number and a date, or the old option name `layout`) reject with `invalid-options` before connecting. The write key can be pressed only 0.7 s after the confirmation appears. Version check first: `strict` with a wrong `madeFor` refuses with `mismatch`; `warn` writes and shows "The light runs …" as a warning.

| Image | Light | `enforce` | `advise` | `skip` |
|---|---|---|---|---|
| `01` | known | written by meaning | written by meaning | bytes, identification only |
| `01` | `?catalog=nolayout` / `nomatch` | refused `unknown-build` | bytes + "does not know this firmware's settings" warning | bytes, identification only |
| `01` | `?catalog=offline` | refused `catalog` | bytes + "firmware list could not be loaded" warning | bytes |
| `02` | known | written by meaning (the record laid over the EEPROM) | same | bytes |
| `03` | known | refused `invalid-image` | bytes + the failed check as a warning | bytes |
| `01` + a byte changed after the settings block | known | refused `invalid-image` | bytes + "changes … outside the firmware's settings" warning | bytes |
| `04` | any | "Nothing was written", no confirmation | same | same |
| `05`, `06` | any | `invalid-image` before the confirmation | same | same |

`write()` (no mode) on a known light still writes by meaning, as before. The host's note shows as literal text: markup such as `<b>` appears as typed (intended, so a host cannot style its text to look like the flasher's own lines).

## Hardware check (5.1)

On real lights, per task 5.1: a UPDI light on a release without a layout (or `?catalog=nolayout`): strict refusal, warn confirmation, a verified byte write, restore from backup; one ISP light over the USBasp; one known light with `layoutMode: 'skip'`; one unknown build refused with `layoutMode: 'enforce'`. Record the results in `docs/hardware-log.md`.
