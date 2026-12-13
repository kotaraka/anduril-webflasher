# Proposal

## Why

Chrome on Android has `navigator.serial`, but its port chooser lists only Bluetooth serial devices. It never lists a USB-serial adapter plugged in over OTG. So "UPDI adapter (serial)" opens a chooser showing Bluetooth headphones, and a UPDI light cannot be flashed from a phone. A test on the maintainer's phone with a WebUSB serial terminal opened the thefreeman pogo adapter's CH340 (1A86:7523). So a CH340 driver over WebUSB can reach the adapter where Web Serial cannot.

## What Changes

- On Android, "UPDI adapter (serial)" opens the WebUSB device chooser, filtered to the CH340 (1A86:7523), instead of the Web Serial port chooser.
- A new CH340-over-WebUSB port implements the subset of `SerialPort` that the vendored WebUPDI stack uses: open at 115200 8E2, a byte readable stream with BYOB reads, a writable stream, break through `setSignals`, `getInfo` and close. The UPDI protocol code is unchanged.
- On Android, a CH340 granted through WebUSB counts as a granted UPDI adapter while it stays plugged in. That covers reuse without a chooser, reopening the last adapter, and the widget. After a replug the chooser opens again: the CH340 has no USB serial number, so the browser ends its permission when it is unplugged.
- On Android, whether UPDI is supported depends on WebUSB, not Web Serial. The "needs Web Serial" note is not shown there when WebUSB is available.
- Out of scope: other USB-serial chips (CP210x, FTDI, CH9102, CDC-ACM), the WebUSB path on desktop, and Bluetooth serial adapters. Desktop behaviour does not change.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `updi-flashing`: "Serial UPDI connection in the browser" no longer decides support only by detecting Web Serial. On Android it connects to a CH340 UPDI adapter through WebUSB, and the unsupported-browser scenario follows that.

## Impact

- New `src/workflow/ch340-port.ts` (CH340 driver plus a `SerialPort`-shaped wrapper) and a WebUSB-backed `SerialLike` for `AdapterEnv.serial`.
- `src/main.ts` and `src/widget/element.ts`: choose the `SerialLike` source by platform, and set support flags and the browser note from it.
- `src/workflow/updi-programmer.ts`: `webSerialSupported()` is replaced or joined by a platform-aware check.
- `src/workflow/adapter.ts`: little or no change, because the WebUSB ports come in through `env.serial`.
- No new dependencies. Tests use a fake `USBDevice`. Hardware check: flash, backup and settings write from an Android phone with the CH340 pogo adapter.
