# Tasks

## 1. CH340 port over WebUSB (D3, D4, D5)

- [x] 1.1 Add `src/workflow/ch340-port.ts` with a `Ch340Port` that has a `SerialPort` shape. `open()` claims interface 0, finds the bulk endpoints in the descriptor, and sets 115200 8E2 with the vendor control transfers of Linux `ch341.c`. It throws on any other `dataBits`, `parity` or `stopBits`. `getInfo()` returns the USB ids. Verify with a new `tests/ch340-port.test.ts` that uses a fake `USBDevice` recording control transfers: the open sequence and register values match `ch341.c` for 115200 8E2, `getInfo()` returns `{ usbVendorId: 0x1a86, usbProductId: 0x7523 }`, and `open({ parity: 'none' })` rejects.
- [x] 1.2 Add the byte `readable` (one read loop that enqueues every `transferIn` result) and the `writable` (`transferOut` split at the packet size). Verify with tests: a BYOB reader released after a timeout does not lose bytes that arrive later, and the next reader gets them. Writes reach the fake in order. `readable.cancel()` stops the loop.
- [x] 1.3 Add `setSignals({ break })` (read-modify-write of the break/LCR register pair) and a single queue for all control transfers. Verify with a test that calls `setSignals` four times without awaiting, as `sendDoubleBreak` does: the fake records on, off, on, off in that order, with no transfer overlapping another.
- [x] 1.4 Add `close()`, unplug handling, and error mapping. `close()` releases the interface and closes the device. A `disconnect` event or a `NotFoundError` errors both streams. A failure in `open` or `claimInterface` becomes the D5 `AdapterError`. Verify with tests for each case.

## 2. Android wiring (D1, D2)

- [x] 2.1 Add a platform helper (`userAgentData.platform`, with the UA string as fallback) and a WebUSB-backed `SerialLike`: `requestPort` uses a filter for 1A86:7523, `getPorts` filters `getDevices()`, and a `WeakMap` caches one `Ch340Port` per device. Verify with tests: the same device yields the same port object, a USBasp in `getDevices()` is not listed as a port, and `requestDevice` gets only the CH340 filter.
- [x] 2.2 Use the helper in `src/main.ts` and `src/widget/element.ts`. On Android, `env.serial` is the WebUSB `SerialLike`, support is `webUsb() !== null`, and the browser note and the widget's unsupported text name WebUSB. Verify with `tests/adapter.test.ts` and `tests/widget.test.ts` cases using an Android platform and fake `usb`: "UPDI adapter (serial)" opens the CH340 chooser, a single granted CH340 is reused without a chooser, `findLast` finds it after a replug by ids, and the Web Serial chooser is never called.
- [x] 2.3 Update the hardware help and `docs/guide.md`: on Android, UPDI works in Chrome with the CH340 pogo adapter over USB OTG, other USB-serial chips are not supported there, and the Web Serial chooser shows only Bluetooth devices. Verify that both texts render or read correctly and the `page-text` tests still pass.
- [x] 2.4 Run `npm test` and `npx tsc --noEmit`. Verify that both pass.
- [x] 2.5 After the hardware check (3.2): in the hardware help and `docs/guide.md`, say that a granted CH340 is reused without the device list only while it stays plugged in (after a replug the list opens again), and that Chrome's "Desktop site" must be off on Android. Verify the `page-text` tests still pass.

## 3. Hardware check (design Risks)

- [x] 3.1 On the maintainer's Android phone in Chrome with the CH340 pogo adapter on a UPDI light: connect, read the backup, flash, verify, and write settings. Record in `docs/hardware-log.md` the phone model, Android and Chrome versions, the light, the result and the flash time (and the desktop flash time for comparison). Verify that the entry exists and every step passed. If the light does not answer after the double break, build the D3 low-baud break fallback (with a test like 1.3), repeat, and record which break was used.
- [x] 3.2 On the same phone: reload with the adapter plugged in and connect without a chooser, replug it and see the chooser open again (spec "CH340 replugged on Android"), try once with Chrome's "Desktop site" on, and let the screen lock during a flash. Record the results in the hardware log. Verify the entry exists. If the screen lock breaks a write, note it as a follow-up (Screen Wake Lock) and do not fix it in this change.

## Workflow follow-up

- Sync the delta specs and archive the change once 3.1 has passed.
- Possible follow-ups: Screen Wake Lock during writes, other USB-serial chips (CP210x, CH9102, FTDI, CDC-ACM), and trying the USBasp on Android.
