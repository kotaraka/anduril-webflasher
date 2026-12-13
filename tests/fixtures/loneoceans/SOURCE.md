# loneoceans hex files

Downloaded on 2026-12-13 from <https://loneoceans.com/labs/lume/hex/>, unchanged.
Anduril and loneoceans' fork of it (`github.com/loneoceans/anduril`) are licensed GPL-3.0.

These builds come from a checkout without release tags, so their version string has the commit
form `MODEL.0.<hash>` (change add-commit-version-string, design D8).

| File | Version string | MCU | SHA-256 |
|------|----------------|-----|---------|
| `anduril.fireflies-lume-x1-40w-2026-02-18.hex` | `0461.0.7b19a51` | attiny1616 | `65b6dcb4979ce63a4d017d9fde278a4b83d34ad05e8f0731e2799afd8978c2f6` |
| `anduril.fireflies-lume-x1-avr32dd20-2026-02-18.hex` | `0462.0.7b19a51` | avr32dd20 | `6d721f9504eb7c03c19742d16c747458cec83b6ca53e1948b08b3996186ddc82` |
| `anduril.fireflies-e12c-2024-01-20.hex` | `0445.0.fb58c40` | attiny85 | `b6bbfcf9611daab42d276be100553de71dcfb296507e228f762c884ae4ba9741` |

The MCU column is from `MODELS` in loneoceans' fork; model 0445 is not in upstream's `MODELS`.
