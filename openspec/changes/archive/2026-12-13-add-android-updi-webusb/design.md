# Design

## Context

The UPDI path is `UpdiProgrammer` → vendored `UpdiApplication` → `UpdiPhysical` (`vendor/webupdi/serialupdi/physical.ts`). It uses only this much of a `SerialPort`:

- `open({ baudRate, parity: 'even', stopBits: 2 })`
- `readable.getReader({ mode: 'byob' })`: a new reader for every read, raced against a timeout, then `releaseLock()`
- `writable.getWriter()`
- `setSignals({ break })`. `sendBreak()` calls it twice **without awaiting**, and `sendDoubleBreak()` calls `sendBreak()` twice without awaiting.
- `readable.cancel()`, `writable.abort()` and `close()` on disconnect, and `getInfo()` in `adapter.ts`

The page and the widget both build an `AdapterEnv` with `serial: SerialLike | null` (`getPorts`, `requestPort`) and `usb`. All adapter choice and reuse logic in `adapter.ts` (`grantedAdapters`, `singleGranted`, `findLast`) works on `env.serial` and `env.usb`. `grantedUsbasps` already filters `usb.getDevices()` to 16C0:05DC, so a CH340 granted through WebUSB never shows up as a USBasp.

A WebUSB serial terminal opened the maintainer's CH340 (1A86:7523) on their Android phone (see proposal.md, Why).

## Goals / Non-Goals

**Goals:**
- Run the vendored WebUPDI stack unchanged on a WebUSB CH340.
- Keep `adapter.ts`, the wizard and the widget's choice logic as they are. Only the `SerialLike` they receive changes.

**Non-Goals:**
- A general USB-serial polyfill. The driver handles one chip and only the line settings UPDI needs.
- Keeping the screen on during long writes (see Risks).
- Changing `isp-flashing`. The USBasp is already reached through WebUSB and is untested on Android.

## Decisions

### D1: Inject the CH340 as `env.serial` on Android

On Android, `env.serial` is a WebUSB-backed `SerialLike`:
- `requestPort()` calls `usb.requestDevice({ filters: [{ vendorId: 0x1a86, productId: 0x7523 }] })`.
- `getPorts()` returns `usb.getDevices()` filtered to that id.
- Each `USBDevice` is wrapped in a `Ch340Port` with a `SerialPort` shape. The wrapper is cached in a `WeakMap`, so the same device always yields the same port object. `findLast` step 1 (object identity) relies on that.
- `getInfo()` returns `{ usbVendorId, usbProductId }`, so `findLast` step 2 and `idsOf` keep working.

One helper builds the `SerialLike` for both `main.ts` and `widget/element.ts`, so the page and the widget cannot diverge.

*Alternative:* a third adapter kind (`'updi-usb'`) in `adapter.ts`. Rejected: it would change `LastAdapter`, `Granted`, the wizard keys and the widget's `Choice` for something that is UPDI in every respect.

### D2: Choose by platform, not by feature

Android Chrome has `navigator.serial`, and no feature test can show that its chooser will never list USB adapters. The platform is read from `navigator.userAgentData.platform === 'Android'`, with `/Android/i` on `navigator.userAgent` as the fallback. Support on Android is `webUsb() !== null`. This is the spec's one exception to "support by feature detection" (see specs/updi-flashing). The Android browser note names WebUSB.

*Alternative:* offer both choosers on Android. Rejected: the Web Serial chooser shows Bluetooth headphones, which is the confusion this change removes.

### D3: CH340 driver follows the Linux `ch341` driver

- **Open:** `open()`, `selectConfiguration(1)` if needed, `claimInterface(0)`, then vendor control transfers as in Linux `ch341.c`: read the version, serial init, baud divisor and prescaler for 115200, and LCR with RX/TX enabled, CS8, parity enabled + even, and two stop bits. Bulk endpoints are found from the interface descriptor and not hard-coded.
- **Reject unsupported options:** `open()` throws on any `dataBits`, `parity` or `stopBits` the driver does not set. A wrong setting should fail loudly, not garble UPDI traffic.
- **Break:** `setSignals({ break })` does the read-modify-write of the break and LCR register pair, as `ch341_break_ctl` does.
- **Serialized control transfers:** every control transfer goes through one promise queue. WebUPDI fires `setSignals` without awaiting it, and a double break overlaps two pulses. The queue keeps "on, off, on, off" in order and lets each transfer finish before the next starts.

*Fallback if the break bit does not reach the UPDI pin on hardware:* send break as a zero byte at 300 baud: about 33 ms low with start and parity bits, more than the UPDI double-break minimum. Then return to 115200. This also runs through the control queue. It is built only if the hardware check (tasks) shows the break bit failing.

### D4: Streams

- `readable` is a byte `ReadableStream` (`type: 'bytes'`). One read loop keeps a `transferIn` pending at a time and **enqueues** whatever arrives. It does not answer `byobRequest` directly. WebUPDI drops its reader after a timeout while a read is still pending. Data that arrives after that must stay in the stream's queue for the next reader and must not be lost.
- `writable` sends each chunk with `transferOut`, split at the endpoint's packet size if needed. A write resolves only after its transfer has completed.
- `readable.cancel()` stops the loop. `close()` releases the interface and closes the device. An unplug (`disconnect` event or a `NotFoundError` from a transfer) errors both streams, so WebUPDI sees a lost connection just as with Web Serial.

### D5: Errors

A `claimInterface` or `open` failure (`NetworkError`, `InvalidStateError`, `SecurityError`) becomes an `AdapterError`: "The UPDI adapter could not be opened: it may be in use by another app or browser tab. Close it and try again." A closed chooser still rejects with `NotFoundError` and returns to the start silently, as on desktop.

## Risks / Trade-offs

- [The phone may still bind a kernel `ch341` driver on other phones] → The spec claims Android support for CH340 generally, but only the maintainer's phone is tested. D5's message covers a failed claim, and the hardware log records the phone model.
- [USB latency per UPDI round trip on a phone makes flashing slower than on desktop] → Measure flash time in the hardware check. The 1000 ms read timeout is per read, not per operation, so slowness alone does not fail a write.
- [The screen locks or Chrome goes to the background during a write] → Not handled here. Note it in the hardware check. If it interrupts writes, a follow-up adds a Screen Wake Lock while writing. The existing interrupted-write recovery applies in the meantime.
- [Platform detection may miss Android when Chrome's "Desktop site" mode is on] → Confirmed in the hardware check (3.2): with "Desktop site" on, the page does not see Android and opens the Web Serial chooser (Bluetooth only), today's behaviour, so nothing gets worse. The hardware help and the guide tell Android users to turn "Desktop site" off. Detecting Android behind "Desktop site" is a possible follow-up.
- [The grant of a CH340 does not survive a replug] → Found in the hardware check (3.2). Chrome keeps a WebUSB permission across unplugging only for devices with a USB serial number, and the CH340 has none. A reload with the adapter plugged in reuses it without a chooser; after a replug the chooser opens again. Not fixable in the page; the spec scenario and the docs say so.
- [Break timing is not exact because control transfers are asynchronous] → UPDI only needs a minimum break length. WebUPDI's 25 ms sleep plus transfer latency only makes the break longer.
