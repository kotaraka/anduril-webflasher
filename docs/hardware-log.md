# Hardware log

Results of tests on real lights (tasks 1.1–1.3, 6.2, 7.x, 8.x, 9.2 of
`openspec/changes/archive/2026-12-07-add-anduril-web-flasher`). One entry per light and test.

## Template

```
### <date> – <light> (<what was tested>)
- Adapter:            thefreeman UPDI pogo adapter / USB-serial + <n> Ω
- Power:              adapter VCC, battery removed / other (<how>)
- Tool:               hosted WebUPDI <commit> / anduril-webflasher <commit or URL>
- Connect:            ok / failed (<error>)
- SIB family / NVM:   e.g. tinyAVR / P:0
- Signature:          e.g. 1E 94 21 -> attiny1616
- Version string:     e.g. 0631.2025-01-01 (found at 0x....)
- Flash SHA-256:      backup <sha> / re-read <sha>
- Flash + verify:     ok / failed
- Fuses after flash:  equal to backup / differ
- Notes:
```

### 2026-12-07 – Emisar DA1K, Lume X1 driver (connect, read, backup, flash; tasks 1.1–1.3 on avr32dd20)
- Adapter:            thefreeman UPDI pogo adapter (CH340, USB 1A86:7523)
- Power:              adapter VCC, battery removed (pads are in the head)
- Tool:               hosted WebUPDI 29b2be6 (230400 baud); anduril-webflasher dev server, claude/main 36bec63
- Connect:            ok in both tools
- SIB family / NVM:   AVR / P:2 (`{"family":"AVR","NVM":"2","OCD":"1","OSC":"3M2","extra":"(A2.KV00R.0)"}`)
- Signature:          1E 95 3A -> avr32dd20
- Version string:     0281.2026-10-26 (at 0x8000A4) -> 0281 hank-lume-x1, release r2026-10-26
- WebUPDI read:       0x800000 / 256 bytes ok (24-bit addressing works). 32768 bytes is refused by
                      WebUPDI's UI ("Invalid address or size values", max 256 per read), not a P:2 issue.
- Backup (webflasher): flash d1d84310eeb45489e10f164f23593f6bdef98b8df4cec141eb8f5dc032124b67
                      eeprom 73f8b904…, fuses 4fe3707b…, userrow af961376…
- Flash + verify:     1st attempt failed: "Failed to enter NVM programming mode" after the chip erase.
                      Cause: `unlock()` returned while the erase was still running (KEY_STATUS.CHIPERASE
                      set until ~+90 ms; SYS_STATUS 0x00 -> 0x82 -> 0x08). Flash and EEPROM were erased
                      (backup of the blank chip: flash = SHA-256 of 32768×FF, eeprom = 256×FF).
                      2nd attempt (with diagnostic polling delaying enterProgmode) ok, verify ok.
                      Fixed by a local patch in vendored `unlock()` (wait for CHIPERASE to clear).
- Re-read after flash: flash SHA-256 d1d84310… = original backup; identified as 0281 again
- Fuses after flash:  after the failed attempt (erase only): 4fe3707b… = backup, user row af961376… = backup.
                      After the successful flash: fuses dump 09:37:00 (`00 00 00 FF FF D0 08 00 00 FF…`)
                      = 4fe3707b… = backup. The page's own fuse check also reported "Fuses are unchanged".
- Restore (task 8.2): 0281_avr32dd20_20261207-090755_flash.hex written back: "flashed and verified",
                      read-back matches the backup, fuses unchanged.
- Re-test (patched build, b952f07, no diagnostics): flash + verify ok.
- Notes:              SYS_STATUS bits 1 and 7 (0x82) were set between erase end and NVMPROG; not named
                      in WebUPDI's constants.
                      Upstream report: https://github.com/manuelkasper/webupdi/issues/1 (2026-12-07)

### 2026-12-07 – Fireflies Stellar X4, Lume X1 driver (connect, backup, identify, flash; tasks 1.1–1.2 on attiny1616)
- Adapter:            thefreeman UPDI pogo adapter (CH340, USB 1A86:7523)
- Power:              adapter VCC, battery removed
- Tool:               anduril-webflasher dev server, claude/main with the unlock patch (b952f07)
- Connect:            ok
- Signature:          1E 94 21 -> attiny1616, flash 16 KiB
- Version string:     0461.2026-10-26 -> 0461
                      fireflies-lume-x1-attiny1616, "up to date" with r2026-10-26; reflashed with the release hex
                      Correction (2026-12-13): this entry first said the installed build came from loneoceans'
                      site. It did not: all 15 hex files on loneoceans.com/labs/lume (checked 2026-12-13) carry
                      the commit form `MODEL.0.<hash>` (e.g. 0461.0.7b19a51), never a date. Where the dated
                      build on the light came from is not recorded (change add-commit-version-string).
- Backup:             read by the page (required before flashing), files not saved
- Flash + verify:     ok
- Fuses after flash:  result of the page's fuse check not recorded (see the DA1K entry for a full comparison)
- Notes:              Confirms the unlock() patch on NVM P:0: chip erase + enterProgmode work on attiny1616.
                      WebUPDI's own read was not used here; the full flash was read by this page's backup
                      (WebUPDI's UI reads at most 256 bytes per read, see the DA1K entry).

### 2026-12-07 – End-to-end on the deployed site (task 9.2): Stellar X4 (attiny1616) and DA1K (avr32dd20)
- Tool:               https://zeroflow.github.io/anduril-webflasher/ after merging PR #2 (unlock patch, no experimental label)
- Adapter / power:    thefreeman UPDI pogo adapter, adapter VCC, battery removed
- Flow:               connect -> backup -> identify -> flash -> verify, ok on both lights
- Stellar X4:         0461 fireflies-lume-x1-attiny1616, 1E 94 21. Backup before (10:00:30) and after (10:01:00):
                      flash 9f41ea31… (= release hex padded with FF), eeprom 3d6876a0… (all FF), fuses 3a420b8d…,
                      userrow af961376…; identical before and after
- DA1K:               0281 hank-lume-x1, 1E 95 3A. Backup before (10:01:21) and after (10:01:48):
                      flash d1d84310… (= release hex padded with FF), eeprom 3d6876a0…, fuses 4fe3707b…,
                      userrow af961376…; identical before and after
- Files:              all 20 backup files re-hashed: every section matches its `_backup.json`
- UI findings:        step 2 waited for a click although backup is the only option (now automatic, task 7.5);
                      uneven spacing of the blink digits in the readout (fixed: equal columns)

### 2026-12-12 – `<anduril-light>` widget on hardware (add-embeddable-widget task 5.1): D3AA (UPDI), D4v2 FET+1 and D4v2 boost (ISP)
- Tool:               dev server (claude/main at 1d1fc64), `examples/widget.html`, `read()` / `write()` called from
                      the DevTools console; images built from `read()`'s `eeprom` with `ramp_ceils[0]` − 1.
                      Not the published site, as the task text says.
- D3AA (UPDI):        `read()`: 0161 2026-10-26 hank-emisar-d3aa avr32dd20, layout found.
                      Cancelled confirmation: `cancelled`, nothing written.
                      Write of the changed image: as expected (maintainer: "alles wie beschrieben").
                      Image made for 0113 2026-10-26: refused, `mismatch` "settings size: 46 against 65",
                      no confirmation shown. Write of the EEPROM read before: as expected.
- D4v2 FET+1 (ISP):   `read()`: 0113 2026-10-26 hank-emisar-d4v2 attiny1634, layout found. Steps as for the D3AA:
                      passed as expected (maintainer report; console output not recorded).
- light-changed:      `read()` on the D4v2 FET+1, `write()` started, clip moved to the D4v2 boost before
                      pressing write: `light-changed`, nothing written.
- Not reported:       Stellar X4; model and build of the D4v2 boost.

### 2026-12-13 – `writeEeprom()` on hardware (add-host-layout-write task 5.1): Stellar X4 (attiny1616, UPDI)
- Tool:               dev server (claude/main, uncommitted add-host-layout-write), `examples/widget.html`,
                      "write with writeEeprom()"; images from `npm run mock-eeprom` on the light's backup
                      (`ramp_ceils[0]` 130 → 120 at 0x06), procedure in `docs/testing-writeeeprom.md`.
- Light:              0461 2026-12-11 fireflies-lume-x1-attiny1616, 1E 94 21;
                      the catalog has its layout, `?catalog=nolayout` made it unknown.
- Unknown, strict, madeFor 0461/2026-10-26: refused, `mismatch` "…the light runs 0461 2026-12-11 (the build
                      differs). Nothing was written. …", no confirmation.
- Unknown, warn, advise, same madeFor: confirmation "Write 1 byte of settings from localhost to the light?"
                      with the version line, the "does not know where this firmware keeps its settings" warning,
                      "Identified as …", the no-note line, "Byte at 0x06" and the save-ZIP hint.
- Unknown, enforce:   refused, `unknown-build` "…(layout mode enforce). Nothing was written."
- Known, skip:        confirmation with "Identified as 0461 fireflies-lume-x1-attiny1616, release r2026-12-11.",
                      no layout line, no warning, the host's note as text.
- 04-unchanged.hex:   "The image holds the bytes the light has already. Nothing was written."
- Not done:           the writes themselves (the maintainer cancelled at each confirmation; byte writes and
                      verification on UPDI and ISP lights were covered by add-embeddable-widget 5.1 with `write()`);
                      the ISP light (maintainer: the USBasp is only another protocol under the same write path).
- UI finding:         every confirmation had the fault-red frame, so a `skip` confirmation read as an error.
                      Changed: the confirmation has a neutral frame (housing ink); warnings keep the caution line,
                      red is for refusals and faults only.

### 2026-12-13 – a build without a date on hardware (add-commit-version-string task 6.2): Stellar X4 (attiny1616, UPDI)
- Tool:               dev server (claude/feature-commit-version-string at ee19520), main page and
                      `examples/widget.html`.
- Before:             backup of 0461 2026-12-11 fireflies-lume-x1-attiny1616, 1E 94 21, serial 304F 314D 3243 E143 0B22.
- Restore:            loneoceans' `anduril.fireflies-lume-x1-40w-2026-02-18.hex` (tests/fixtures/loneoceans), renamed to
                      the backup scheme `lume-x1_attiny1616_20261213-120000_flash.hex`. A name with `-` before the MCU
                      (`lume-x1-attiny1616_…`) is refused ("cannot tell the MCU"), as intended.
- Read again:         model 0461, build readout `0 - 7 b 1 9 a 5 1` with buzz marks for b and a; build row
                      "commit 7b19a51, age unknown · r2026-12-11 available".
- Version Check:      the light blinks 0461, 0, 7, buzz, 1, 9, buzz, 5, 1: the same as the panel.
- `writeEeprom()`:    madeFor 0461 / 0.7b19a51, strict, advise. The light's EEPROM after the restore was erased (all 0xFF;
                      the restore erases the chip and his firmware had not saved settings yet).
                      Image equal to the light's EEPROM: "The image holds the bytes the light has already. Nothing was
                      written." (the version check passed before the compare).
                      Image from the r2026-12-11 backup (`mock-eeprom --poke 0x06=120`): the confirmation listed 66 bytes
                      at 0x00–0x41, because the light no longer had those settings. Cancelled; the flasher compared correctly,
                      the image was wrong.
                      Image from the erased EEPROM with 0x06 = 120: confirmation "Write 1 byte of settings from localhost
                      to the light?", the version line, the "does not know where this firmware keeps its settings" warning,
                      "Identified only by its version string 0461.0.7b19a51.", "Byte at 0x06". Written: "1 byte written and
                      verified".
- After:              r2026-12-11 flashed back and the settings restored from the backup (maintainer: "restore ok,
                      settings flash ok").

### 2026-12-13 – the serial port object after a replug (reopen-last-adapter task 1.1)
- Adapter:            thefreeman UPDI pogo adapter (CH340, USB 1A86:7523)
- Browser / OS:       Chrome (current release on 2026-12-13), Windows 11
- Test:               `navigator.serial.getPorts()` before and after unplugging and replugging the adapter's USB cable
- Result:             same object (`a === b` is `true`); `getInfo()` gives `{ usbVendorId: 6790, usbProductId: 29987 }` (1A86:7523)
- Notes:              "reconnect" therefore finds the adapter in step 1 of design D2 (same object). The USB id match (step 2) is only a fallback, for browsers that hand out a new object. The USBasp was not tested.

### 2026-12-13 – edits kept after a failed settings write (keep-settings-edits-after-failed-write task 4.2): UPDI light
- Adapter:            thefreeman UPDI pogo adapter (CH340, USB 1A86:7523)
- Tool:               anduril-webflasher dev server, claude/main with the change applied (uncommitted)
- Test:               connect, change a setting, lift the adapter, put it back, review, apply (fails), reconnect
- Result:             ok: the change was back in the editor as a pending edit, "review changes" listed it,
                      and the write then succeeded; the settings were kept on the light.
- Notes:              tested before the "different light" sentence was dropped for the same light after a
                      failed write (that fix is covered by tests only).

### 2026-12-13 – one-press retry of a failed settings write (retry-settings-write task 3.2): UPDI light
- Adapter:            thefreeman UPDI pogo adapter (CH340, USB 1A86:7523)
- Tool:               anduril-webflasher dev server, claude/main with the change applied (uncommitted)
- Test:               change a setting, lift the adapter, apply (fails), "retry write" with the adapter still lifted,
                      put it back, "retry write" once
- Result:             pass (maintainer). With the adapter lifted the page stayed on the failed-write result with the
                      "no light answered" line; the second press reconnected, backed up and wrote without a review step:
                      "Settings written and verified (1 change). The light starts with them after it is disconnected."

### 2026-12-13 – a loneoceans build matched with its fork layout (add-fork-layouts task 5.1): Stellar X4 (attiny1616, UPDI)
- Tool:               dev server (claude/main, add-fork-layouts uncommitted, loneoceans sets ingested), main page.
- Before:             backup of 0461 2026-12-11 fireflies-lume-x1-attiny1616, 1E 94 21, serial 304F 314D 3243 E143 0B22.
- Restore:            loneoceans' `anduril.fireflies-lume-x1-40w-2026-02-18.hex` (tests/fixtures/loneoceans), renamed to
                      `lume-x1_attiny1616_20261213-120000_flash.hex`. Restore ok.
- Read again:         model 0461, build readout `0 - 7 b 1 9 a 5 1`; build row "commit 7b19a51, age unknown ·
                      r2026-12-11 available". The panel's model row named upstream's `fireflies lume-x1-attiny1616`
                      (identification against the selected release by model number), not the fork entry.
- Settings:           maintainer: pass. Matched by default values with `fireflies-lume-x1-40w` from "loneoceans/anduril,
                      commit 7b19a51", experimental notice, the build's defaults on the erased EEPROM.
- Write:              one ramp ceiling set to 50; the light then stopped ramping at 50.
- After:              r2026-12-11 flashed back and the settings restored from the backup (maintainer: "restore successful").
- Follow-up:          the panel's model row now names the fork entry when the settings match is from a fork
                      (add-fork-layouts 4.6; checked with the dev fake, not yet on the light).

### 2026-12-13 – avr32dd20 fork path (add-fork-layouts task 5.2)
- Not tested on hardware: no avr32dd20 light with a Lume X1 driver at hand (maintainer). The avr32dd20 fork
  path (`0462.0.7b19a51` matched with `fireflies-lume-x1-avr32dd20` of the loneoceans set `7b19a51`) is checked
  by tests only (`tests/build-match.test.ts`, add-fork-layouts 4.1).

### 2026-12-13 – UPDI from an Android phone over WebUSB (add-android-updi-webusb task 3.1): Stellar X4 (attiny1616)
- Phone:              Google Pixel 9a, current Android, current Chrome. The UA string says "Android 10; K"
                      and Chrome 158: Chrome's reduced user agent, not the real version.
- Adapter:            thefreeman UPDI pogo adapter (CH340, USB 1A86:7523, chip version 0x35,
                      bcdDevice 81.2.2, "USB Serial") over USB-C OTG
- Power:              adapter VCC from the phone, battery removed
- Tool:               anduril-webflasher dev server behind Caddy (HTTPS), claude/main 5929b1d + working
                      tree of add-android-updi-webusb; layer checks with the dev page `ch340-debug.html`
- Chooser:            Chrome's USB device list, CH340 only ("USB Serial")
- Connect:            1st try failed: "No echo received for UPDI command". The adapter echoed fine on raw
                      WebUSB and through the port's streams. Cause: WebUPDI does not await `setSignals`,
                      and its first command overtook the queued "break off". Break disables TX, so the
                      bytes were never sent. Fixed: a write waits for the control transfers asked for
                      before it.
- SIB family / NVM:   tinyAVR / P:0
- Backup:             1st try stopped at ~50 % with "Read timeout". Cause: one bulk IN transfer in flight;
                      the CH340 FIFO overflowed during the JS round trip. Loopback burst of 1024 bytes:
                      1018, 976 and 918 received with one transfer in flight, 1024 in order (3 of 3) with
                      8 in flight. Fixed: 8 bulk IN transfers in flight. Then: 16 KiB flash read in 2.8 s
                      (debug page), backup ok.
- Flash + verify:     ok
- Settings write:     ok
- Flash time:         about 10 s from the flash key to "verified" (stopwatch; a first rough estimate said
                      30 s). Desktop with the same light and adapter: about 6 s.
- Break:              CH340 break register (`ch341_break_ctl`); the low-baud fallback (design D3) was not
                      needed
- Screen lock (3.2):   screen locked during a flash: the flash finished and verified, about 10 s
- Replug (3.2):       after unplugging and replugging the adapter, connecting opened the USB device list
                      again. A reload with the adapter left plugged in reused it without a chooser. Cause:
                      the CH340 has no USB serial number, and Chrome keeps a WebUSB grant across unplugging
                      only for devices with one. Spec scenario revised ("CH340 replugged on Android").
- Desktop site (3.2): with Chrome's "Desktop site" on, the page does not see Android and opens the Web
                      Serial chooser (Bluetooth only), as before this change (design Risks).
- Notes:              Spec scenario "Flashing from Android": connect, backup, identify, flash, verify and
                      settings write pass.

### 2026-12-14 – widget flash and retry (add-widget-flash task 5.2): UPDI light
- Adapter:            thefreeman UPDI pogo adapter (CH340)
- Tool:               anduril-webflasher dev server, `examples/widget.html`, claude/main with the change applied (uncommitted)
- 1. 1-step latest:   pass (maintainer): one confirmation, the light runs the new release with the settings read before.
- 2. Foreign hex:     skipped (maintainer); `advise` and `enforce` are checked by tests and with the dev fake only.
- 3. Pull adapter:    failed (maintainer): when the retry did not work either, the widget lost the retry and everything
                      had to start again. Fixed afterwards: the retry key stays when a reconnect finds no light or no
                      adapter or the retry is cancelled, and a page torn when the connection was cut no longer counts as
                      "another firmware" (`MAX_TORN_PAGES`).
- 3. Repeated:        pass (maintainer): adapter pulled during the flash and again during the retry; the retry key
                      was offered again, and the last retry finished with the new firmware on the light.
- 4. ISP:             skipped (maintainer): the retry flow is the same on ISP; the UPDI run covers it.

### 2026-12-18 – serial port closed and at once reopened (Reforge Automatic Firmware Update)
- Adapter:            CH340 UPDI adapter (USB 1A86:7523), Chrome, Windows
- Test:               a second read in one session (Reforge called `startOver()` and read at once), and the next light
                      after a flash (the session dropped the connection and reconnected at once, `ensureBackup`)
- Result:             fail: "No light answered (No echo received for UPDI command: NetworkError: The device has been
                      lost.)"; after the flash case the adapter was gone from the browser until its USB cable was replugged
- Notes:              a reopen pressed by hand seconds after the close works (2026-12-13). `UpdiProgrammer.connect` now waits
                      `REOPEN_GAP_MS` (1.5 s) after its own close of the same port. Not yet confirmed on the hardware.
- Follow-up:          the gap alone did not help when the adapter's USB cable was unplugged and replugged between lights
                      (Windows played the connect sound, the read failed; a second replug after the failure worked). The
                      port stayed open over the replug. `UpdiProgrammer` now closes it on the port's `disconnect` event.
- Follow-up 2:        then robust between lights; a replug while a flash or settings write waited for its confirmation
                      still failed at the press. The session now reconnects after the confirmation and goes on only with
                      the light that was read (signature and serial, then the EEPROM recheck); another light is refused.
- Follow-up 2:        with the port closed at the unplug, an adapter replugged while the flash confirmation waited made the
                      flash key fail. `flash()` now reconnects after the confirmation (`reconnectSame`) and goes on only
                      with the light that was read (same signature and serial); a light without a serial is refused.
