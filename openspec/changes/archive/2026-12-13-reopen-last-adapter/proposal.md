# Proposal

## Why

After a lost connection the user has to connect again, and the page sometimes opens the browser's port
chooser to do it, even though the adapter is still plugged in and was just in use. It happened on
2026-12-13 with a UPDI adapter: after an EEPROM write failed, "reconnect" opened the COM chooser, and
the user had to pick the same port again. It does not happen every time, so it looks random.

It isn't random. The wizard remembers which adapter key was pressed (`lastChoice`), not which adapter was
opened. In the first session after a port is granted, the user connects with "UPDI adapter (serial)",
which always opens the chooser. Every later "reconnect" and "try again" in that session presses the same
key again, so the chooser opens again. After a reload, the page offers "connect the UPDI adapter" (reuse
of the one granted adapter), and the chooser stays shut. "Start over" has the same problem: the connect
step offers only the chooser keys whenever more than one granted adapter is plugged in.

This change comes first. A planned one-press "retry" for interrupted writes needs to reopen the adapter
without a chooser, or the retry is no shorter than today.

## What Changes

- **The page reopens the adapter it last opened**, not the kind of adapter that was chosen. "Reconnect"
  and "try again" use, in this order: the same port or USB device if it is still granted and plugged
  in; else the one granted adapter of the same kind with the same USB vendor and product id (the
  adapter was unplugged and plugged in again); else the one granted, plugged-in adapter (today's
  reuse); and otherwise the adapter keys, which open a chooser when pressed.
- **Start over keeps the adapter offer.** After start over, the connect step offers a one-press key for
  the adapter used before ("connect the UPDI adapter" or "connect the USBasp") while it is still plugged
  in, even when other granted adapters are plugged in too. Start over still closes the connection; it
  does not connect again by itself.
- The explicit keys "UPDI adapter (serial)" and "USBasp (ISP)" keep opening the chooser, for a user who
  wants another adapter.
- No device the user has not granted is opened. The widget (`<anduril-light>`) is not affected: it
  already reopens through `openAdapter('auto')`.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `isp-flashing`: "The chosen adapter decides the protocol" gains the rule that a reconnect reopens the
  adapter of the session, including after it was unplugged and plugged in again, and that several
  granted adapters no longer force the chooser when the session's adapter is among them.
- `updi-flashing`: "Start over ends the session from any step" gains a scenario: the connect step
  after start over offers the adapter used before, without a chooser.

## Impact

- `src/ui/wizard-view.ts`: `lastChoice` and the `connect` action; the connect step's adapter offer.
- `src/workflow/adapter.ts`: a new choice that reopens a remembered adapter, with the fallbacks above.
- `src/workflow/machine.ts` / programmer classes: exposing which port or USB device the open programmer
  uses.
- Needs a check on hardware: whether Chrome returns the same `SerialPort` / `USBDevice` object after an
  unplug and replug, or a new one (the vendor/product fallback covers the second case).
