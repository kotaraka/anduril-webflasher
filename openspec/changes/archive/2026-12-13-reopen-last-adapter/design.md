# Design

## Context

The adapter is chosen in two layers. `wizard-view.ts` maps the connect keys to an `AdapterChoice`
(`'updi' | 'usbasp' | 'auto'`) and keeps the last one in `lastChoice`. The page's `programmer` dependency
(`main.ts`) calls `openAdapter(choice ?? 'auto', adapters)`. `'updi'` and `'usbasp'` always call
`requestPort()` / `requestDevice()`, so they open a chooser. `'auto'` takes the one granted, plugged-in
adapter (`singleGranted`) and gives up when there are zero or several.

Because `case 'connect'` prefers `lastChoice` over the reuse offer, a session that began with a chooser
key opens the chooser on every reconnect (see proposal.md, Why). The wizard's `reuse` offer, refreshed on
USB/serial plug events, only knows "exactly one granted adapter".

The widget (`session.ts`) opens through `deps.open()`, wired to `'auto'`, and is out of scope.

## Goals / Non-Goals

**Goals:**
- One rule for every "connect again" press on the page: reconnect, try again, and the connect step after
  start over.
- Keep the guarantee that nothing ungranted is probed or opened (isp-flashing).

**Non-Goals:**
- The one-press retry of an interrupted write (a separate change that builds on this one).
- Connecting by itself after start over, or after the adapter is plugged in again.
- Telling apart two identical USB-serial adapters that have no serial number.

## Decisions

### D1: Remember the opened adapter, not the pressed key

`openAdapter` records the device it returned: kind (`updi` / `usbasp`), the `SerialPort` or `USBDevice`
object, and its USB ids (`port.getInfo()` → `usbVendorId` / `usbProductId`; `USBDevice` → `vendorId` /
`productId` / `serialNumber`). The record lives in the adapter environment that `main.ts` owns, beside
`grantedAdapters`, so the wizard and the workflow need no browser objects. A new choice `'last'` reopens
it.

*Alternative:* let the Workflow keep the open `Programmer` and reconnect it in place. Rejected:
`connect()` deliberately closes the programmer before it opens a new one, and after an unplug the old
port object may be dead. Reopening through the granted list covers both cases.

### D2: Order of `'last'`

1. The recorded object, if it is still in `getPorts()` / `getDevices()` (identity compare).
2. Otherwise the one granted device of the same kind whose ids match the record (for a USBasp with a
   `serialNumber`, that must match too). This covers a browser that hands out a new object after a replug.
3. Otherwise today's `'auto'` (exactly one granted, plugged-in adapter).
4. Otherwise `AdapterError(CHOOSE_ADAPTER, 'info')`, as `'auto'` does today. The wizard then shows the
   adapter keys. It does not open a chooser by itself: a chooser opens only from a key that names it.

Step 2 refuses when two granted devices match, because guessing between two identical adapters is what
the chooser is for.

### D3: The wizard's `connect` action

`case 'connect'` uses `'last'` whenever an adapter has been opened in this visit, and otherwise today's
`reuse ? 'auto' : undefined`. `lastChoice` goes away. The keys "UPDI adapter (serial)" and "USBasp (ISP)"
keep opening a chooser. After a pick, the new device becomes the record.

### D4: The connect step's offer

`grantedAdapter()` (the `reuse` source) answers with the recorded adapter's kind when step 1 or 2 of D2
finds it plugged in, even if other granted adapters are plugged in too. Otherwise it answers as today.
The offer key (`connect-auto`) then uses `'last'`, so the key and the reconnect share one rule. Plug
events already refresh the offer.

### D5: Start over does not reconnect by itself

Start over is how a user moves on to the next light, and the clip may still be on the old one or between
lights. Start over keeps the record (it is not session data) and the connect step offers it with one press.

## Risks / Trade-offs

- [Chrome may hand out a new `SerialPort` object after a replug, and step 1 then misses.] → Step 2
  matches by ids. Checking this on hardware is a task, so the scenario "Adapter plugged in again" is
  backed by a real result.
- [Two identical CH340/CP2102 adapters plugged in after a replug.] → The chooser opens (spec scenario
  "Adapter cannot be told apart"). This is rare and safe.
- [With step 3, a reconnect can open a different granted adapter than before once the old one is gone.]
  → This is today's `'auto'` behaviour. Connect still checks the signature and serial number of the light,
  so a different light starts a new session as before.
- [The record survives start over, so a user who swapped adapters gets the old one offered first.] → The
  record only counts while that adapter is plugged in, and the chooser keys stay on the connect step.
