// The adapter box (Reforge, 2026-12-19): the adapters this site may use, by chip and status
import { describe, expect, it } from 'vitest';
import { adapterRows, adapterText, serialChip } from '../src/workflow/adapter-box';
import { view } from '../src/widget/view';
import type { SessionState } from '../src/core/session';

const initialState = (): SessionState => ({
  phase: { name: 'idle' }, adapter: null, device: null, backup: null, match: null, eeprom: null, keep: null, zipSaved: false, notice: null,
  written: null, writtenBytes: false, catalogError: null, retry: null, restoreHint: false, flashed: null,
});
import type { UsbDeviceLike } from '../src/workflow/usbasp-programmer';

const port = (usbVendorId?: number, usbProductId?: number) => ({ getInfo: () => ({ usbVendorId, usbProductId }) }) as unknown as SerialPort;
const usbasp = { productName: 'USBasp', vendorId: 0x16c0, productId: 0x05dc } as unknown as UsbDeviceLike;

describe('adapter box', () => {
  it('names the chip from the USB ids, without showing them', () => {
    expect(serialChip({ usbVendorId: 0x1a86, usbProductId: 0x7523 })).toBe('CH340');
    expect(serialChip({ usbVendorId: 0x10c4, usbProductId: 0xea60 })).toBe('CP2102');
    expect(serialChip({ usbVendorId: 0x0403, usbProductId: 0x6001 })).toBe('FTDI FT232R');
    expect(serialChip({ usbVendorId: 0x1234, usbProductId: 0x5678 })).toBe('USB serial adapter');
    expect(serialChip({ bluetoothServiceClassId: 0x1101 })).toBe('Bluetooth serial port');
  });

  it('marks the open adapter connected and the others plugged in', () => {
    const a = port(0x1a86, 0x7523), b = port(0x10c4, 0xea60);
    const rows = adapterRows({ ports: [a, b], usbasps: [usbasp] }, a);
    expect(rows.map(adapterText)).toEqual(['UPDI adapter: CH340, connected', 'UPDI adapter: CP2102, plugged in', 'ISP adapter: USBasp, plugged in']);
    expect(adapterRows({ ports: [a], usbasps: [] }, null).map((r) => r.status)).toEqual(['plugged in']);
  });

  const v = (adapters?: ReturnType<typeof adapterRows>, busy = false) =>
    view({ state: initialState(), apis: { serial: true, usb: true }, waitingForConnect: false, busy, adapters }).html;

  it('says "Not selected" without an adapter', () => {
    const h = v([]);
    expect(h).toMatch(/<span class="adapter-box empty" title="Plug in your UPDI adapter, or choose the USBasp with the USBasp key">Not selected<\/span>/);
    expect(h).not.toMatch(/forget-adapter/);
  });

  it("shows each adapter with a forget key, which can't forget the one in use", () => {
    const a = port(0x1a86, 0x7523);
    const h = v(adapterRows({ ports: [a], usbasps: [usbasp] }, a));
    expect(h).toContain('<span class="adapter-box">UPDI adapter: CH340, connected</span>');
    expect(h).toContain('<span class="adapter-box">ISP adapter: USBasp, plugged in</span>');
    expect(h).toMatch(/data-action="forget-adapter-0" disabled/);
    expect(h).toMatch(/data-action="forget-adapter-1" >forget|data-action="forget-adapter-1" >/);
    expect(v(adapterRows({ ports: [a], usbasps: [] }, null), true)).toMatch(/data-action="forget-adapter-0" disabled/);
  });

  it('sits in the row of the connect keys', () => {
    expect(v([])).toMatch(/<p class="actions">.*data-action="connect-updi".*<span class="adapter-box empty"[^>]*>Not selected<\/span><\/p>/s);
  });

  it('shows on the screen after a read too, where the adapter is connected', () => {
    const a = port(0x1a86, 0x7523);
    const h = view({ state: { ...initialState(), phase: { name: 'ready' } }, apis: { serial: true, usb: true }, waitingForConnect: false, busy: false,
      adapters: adapterRows({ ports: [a], usbasps: [] }, a) }).html;
    expect(h).toContain('<span class="adapter-box">UPDI adapter: CH340, connected</span>');
  });

  it('is not shown in a browser that reaches no adapter', () => {
    expect(view({ state: initialState(), apis: { serial: false, usb: false }, waitingForConnect: false, busy: false, adapters: [] }).html).not.toContain('adapter-box');
  });
});

