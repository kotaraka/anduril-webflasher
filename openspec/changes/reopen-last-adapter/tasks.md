# Tasks

## 1. Hardware check (design Risks)

- [ ] 1.1 In Chrome, connect a UPDI adapter, unplug and replug it, and log whether `navigator.serial.getPorts()` returns the same `SerialPort` object (`===`) and its `getInfo()` ids. Do the same with a USBasp and `navigator.usb.getDevices()` (also log `serialNumber`). Record the result with the date in `docs/hardware-log.md`. Verify that the entry names browser version, OS and adapter for each case.

## 2. Reopen the last adapter (D1, D2)

- [x] 2.1 In `src/workflow/adapter.ts`, record the device `openAdapter` returns (kind, object, USB ids) in the adapter environment, for chooser picks and for `'auto'` alike. Verify with `tests/adapter.test.ts` cases asserting the record after a `'updi'` pick, a `'usbasp'` pick and an `'auto'` reuse.
- [x] 2.2 Add the choice `'last'` with the order of D2: same object still granted, one id match of the same kind (USBasp `serialNumber` too when present), the one granted adapter, else `AdapterError(CHOOSE_ADAPTER, 'info')`. `'last'` never calls `requestPort` / `requestDevice`. Verify with `tests/adapter.test.ts` cases for each step, including two id matches falling through and the `opened` log staying empty.
- [x] 2.3 Make the granted-adapter answer (`main.ts` `grantedAdapter`) return the recorded adapter's kind when D2 step 1 or 2 finds it plugged in among several granted adapters. Verify with an adapter test where two adapters are granted and the recorded one is among them.

## 3. Wizard (D3, D4, D5)

- [x] 3.1 Remove `lastChoice` from `src/ui/wizard-view.ts`. `connect` and `connect-auto` use `'last'` once an adapter was opened this visit, and otherwise today's choice. The chooser keys stay as they are. Verify with `tests/wizard-view.test.ts` cases: after a `connect-updi` pick, a lost connection and "reconnect", the programmer dependency is called with `'last'` and not `'updi'`. The same holds for "try again" after `no-device`.
- [x] 3.2 After start over, the connect step offers "connect the UPDI adapter" / "connect the USBasp" as the first key while the recorded adapter is plugged in, and does not connect by itself. Verify with a wizard test: start over → the connect step renders the `connect-auto` key as primary, and the programmer dependency is not called until it is pressed.
- [x] 3.3 Run `npm test` and `npx tsc --noEmit`. Verify that both pass.

## 4. Integration check on hardware

- [ ] 4.1 With a UPDI adapter on a light, granted in this visit through the chooser: (a) pull the USB cable during an EEPROM write and plug it in again, then press "reconnect"; (b) press "start over", then the first connect key. Verify that no chooser opens in either case, and record the result in the hardware log. Repeat (a) with the USBasp if one is at hand.

## Workflow follow-up

- Sync the delta specs and archive the change once the hardware check in 4.1 has passed.
- Then start the follow-up change for one-press retry of interrupted writes (settings write, flash and restore, with the "old or new" EEPROM check and the flash-page check for ISP).
