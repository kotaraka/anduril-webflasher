import { describe, expect, it } from 'vitest';
import { CHOOSE_ADAPTER, NO_WEBUSB, offeredAdapter, openAdapter, type AdapterEnv } from '../src/workflow/adapter';
import { AdapterError, type Programmer } from '../src/workflow/programmer';
import type { UsbDeviceLike } from '../src/workflow/usbasp-programmer';

const port = { id: 'port' } as unknown as SerialPort;
const usbasp = { vendorId: 0x16c0, productId: 0x05dc } as unknown as UsbDeviceLike;
const notFound = () => Object.assign(new Error('No device selected.'), { name: 'NotFoundError' });

function env(ports: SerialPort[], usbasps: UsbDeviceLike[], over: Partial<AdapterEnv> = {}) {
  const opened: string[] = [];
  const e: AdapterEnv = {
    serial: { getPorts: async () => ports, requestPort: async () => { opened.push('port chooser'); return port; } },
    usb: { getDevices: async () => usbasps, requestDevice: async () => { opened.push('usb chooser'); return usbasp; } },
    platform: 'Windows',
    makeUpdi: (p) => ({ protocol: 'updi', p }) as unknown as Programmer,
    makeUsbasp: (d) => ({ protocol: 'isp', d }) as unknown as Programmer,
    ...over,
  };
  return { e, opened };
}

describe('adapter choice (task 5.1, design D1)', () => {
  it('asks which adapter when none is granted', async () => {
    const { e, opened } = env([], []);
    const err = await openAdapter('auto', e).catch((x) => x);
    expect(err).toBeInstanceOf(AdapterError);
    expect(err).toMatchObject({ message: CHOOSE_ADAPTER, level: 'info' });
    expect(opened).toEqual([]);
  });

  it('reuses the one granted serial port over UPDI without a chooser', async () => {
    const { e, opened } = env([port], []);
    expect((await openAdapter('auto', e)).protocol).toBe('updi');
    expect(opened).toEqual([]);
  });

  it('reuses the one granted USBasp over ISP without a chooser', async () => {
    const { e, opened } = env([], [usbasp]);
    expect((await openAdapter('auto', e)).protocol).toBe('isp');
    expect(opened).toEqual([]);
  });

  it('asks which adapter when both kinds are granted', async () => {
    const { e } = env([port], [usbasp]);
    await expect(openAdapter('auto', e)).rejects.toThrow(CHOOSE_ADAPTER);
  });

  it('ignores granted USB devices that are not a USBasp', async () => {
    const { e } = env([], [{ vendorId: 0x1234, productId: 1 } as unknown as UsbDeviceLike]);
    await expect(openAdapter('auto', e)).rejects.toThrow(CHOOSE_ADAPTER);
  });

  it('opens the matching chooser for an explicit choice', async () => {
    const { e, opened } = env([], []);
    expect((await openAdapter('updi', e)).protocol).toBe('updi');
    expect((await openAdapter('usbasp', e)).protocol).toBe('isp');
    expect(opened).toEqual(['port chooser', 'usb chooser']);
  });

  it('shows the driver note when the USBasp chooser is closed without a device', async () => {
    const { e } = env([], [], { usb: { getDevices: async () => [], requestDevice: async () => { throw notFound(); } } });
    const err = await openAdapter('usbasp', e).catch((x) => x);
    expect(err).toMatchObject({ name: 'AdapterError', level: 'info' });
    expect(err.message).toMatch(/No USBasp was chosen.*WinUSB.*Zadig/);
  });

  it('keeps a closed serial chooser silent (NotFoundError)', async () => {
    const { e } = env([], [], { serial: { getPorts: async () => [], requestPort: async () => { throw notFound(); } } });
    await expect(openAdapter('updi', e)).rejects.toMatchObject({ name: 'NotFoundError' });
  });

  it('says that ISP needs WebUSB when the browser has none', async () => {
    const { e } = env([], [], { usb: null });
    await expect(openAdapter('usbasp', e)).rejects.toThrow(NO_WEBUSB);
  });
});

describe('reopening the last adapter (reopen-last-adapter D1, D2)', () => {
  const serialPort = (vid: number, pid: number) => ({ getInfo: () => ({ usbVendorId: vid, usbProductId: pid }) }) as unknown as SerialPort;
  const asp = (serialNumber?: string) => ({ vendorId: 0x16c0, productId: 0x05dc, serialNumber }) as unknown as UsbDeviceLike;

  it('records the device of a chooser pick and of an "auto" reuse (task 2.1)', async () => {
    const p = serialPort(0x1a86, 0x7523);
    const { e } = env([], [], { serial: { getPorts: async () => [p], requestPort: async () => p } });
    await openAdapter('updi', e);
    expect(e.last).toMatchObject({ kind: 'updi', port: p, vendorId: 0x1a86, productId: 0x7523 });

    const d = asp('A1');
    const u = env([], [d], { usb: { getDevices: async () => [d], requestDevice: async () => d } });
    await openAdapter('usbasp', u.e);
    expect(u.e.last).toMatchObject({ kind: 'usbasp', device: d, vendorId: 0x16c0, productId: 0x05dc, serialNumber: 'A1' });

    const a = env([p], []);
    await openAdapter('auto', a.e);
    expect(a.e.last).toMatchObject({ kind: 'updi', port: p });
  });

  it('reopens the same port without a chooser, also among several granted adapters (step 1)', async () => {
    const p = serialPort(0x1a86, 0x7523);
    const other = serialPort(0x0403, 0x6001);
    const { e, opened } = env([other, p], [usbasp], { last: { kind: 'updi', port: p, vendorId: 0x1a86, productId: 0x7523 } });
    const prog = await openAdapter('last', e) as unknown as { p: SerialPort };
    expect(prog.p).toBe(p);
    expect(opened).toEqual([]);
  });

  it('finds a replugged port by its USB ids (step 2)', async () => {
    const old = serialPort(0x1a86, 0x7523);
    const fresh = serialPort(0x1a86, 0x7523);
    const { e, opened } = env([serialPort(0x0403, 0x6001), fresh], [], { last: { kind: 'updi', port: old, vendorId: 0x1a86, productId: 0x7523 } });
    const prog = await openAdapter('last', e) as unknown as { p: SerialPort };
    expect(prog.p).toBe(fresh);
    expect(e.last?.port).toBe(fresh);
    expect(opened).toEqual([]);
  });

  it('matches a replugged USBasp by its serial number when it has one', async () => {
    const fresh = asp('A1');
    const { e } = env([], [asp('B2'), fresh], { last: { kind: 'usbasp', device: asp('A1'), vendorId: 0x16c0, productId: 0x05dc, serialNumber: 'A1' } });
    const prog = await openAdapter('last', e) as unknown as { d: UsbDeviceLike };
    expect(prog.d).toBe(fresh);
  });

  it('does not guess between two adapters with the same ids, and opens no chooser', async () => {
    const { e, opened } = env([serialPort(0x1a86, 0x7523), serialPort(0x1a86, 0x7523)], [],
      { last: { kind: 'updi', port: serialPort(0x1a86, 0x7523), vendorId: 0x1a86, productId: 0x7523 } });
    await expect(openAdapter('last', e)).rejects.toThrow(CHOOSE_ADAPTER);
    expect(opened).toEqual([]);
  });

  it('falls back to the one granted adapter when the last one is gone (step 3)', async () => {
    const { e, opened } = env([], [usbasp], { last: { kind: 'updi', port: serialPort(0x1a86, 0x7523), vendorId: 0x1a86, productId: 0x7523 } });
    expect((await openAdapter('last', e)).protocol).toBe('isp');
    expect(opened).toEqual([]);
  });

  it('acts as "auto" when nothing was opened yet, and never opens a chooser (step 4)', async () => {
    const { e, opened } = env([port], [usbasp]);
    await expect(openAdapter('last', e)).rejects.toThrow(CHOOSE_ADAPTER);
    expect(opened).toEqual([]);
  });

  it('offers the recorded adapter among several granted ones (task 2.3)', async () => {
    const p = serialPort(0x1a86, 0x7523);
    const { e } = env([p], [usbasp], { last: { kind: 'updi', port: p, vendorId: 0x1a86, productId: 0x7523 } });
    expect(await offeredAdapter(e)).toBe('updi');
    const none = env([port], [usbasp]);
    expect(await offeredAdapter(none.e)).toBeNull();
    const one = env([], [usbasp]);
    expect(await offeredAdapter(one.e)).toBe('usbasp');
  });
});
