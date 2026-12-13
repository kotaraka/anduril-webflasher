import { describe, expect, it } from 'vitest';
import { Ch340Port } from '../src/workflow/ch340-port';
import { ch340Serial, isAndroid, updiSerial } from '../src/workflow/updi-serial';
import type { UsbDeviceLike, UsbLike } from '../src/workflow/usbasp-programmer';

const ch340 = () => ({ vendorId: 0x1a86, productId: 0x7523 }) as unknown as UsbDeviceLike;
const usbasp = { vendorId: 0x16c0, productId: 0x05dc } as unknown as UsbDeviceLike;

function fakeUsb(devices: UsbDeviceLike[], chosen: UsbDeviceLike = devices[0]) {
  const requests: unknown[] = [];
  const usb: UsbLike = {
    getDevices: async () => devices,
    requestDevice: async (o) => { requests.push(o); return chosen; },
  };
  return { usb, requests };
}

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Mobile Safari/537.36';
const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36';

describe('platform helper (task 2.1, design D2)', () => {
  it('reads userAgentData.platform first, the UA string as fallback', () => {
    expect(isAndroid({ userAgentData: { platform: 'Android' }, userAgent: LINUX_UA })).toBe(true);
    expect(isAndroid({ userAgentData: { platform: 'Linux' }, userAgent: ANDROID_UA })).toBe(false);
    expect(isAndroid({ userAgent: ANDROID_UA })).toBe(true);
    expect(isAndroid({ userAgentData: { platform: '' }, userAgent: ANDROID_UA })).toBe(true);
    expect(isAndroid({ userAgent: LINUX_UA })).toBe(false);
    expect(isAndroid({})).toBe(false);
  });

  it('uses Web Serial off Android and the CH340 over WebUSB on Android', async () => {
    const webSerial = { getPorts: async () => [], requestPort: async () => ({}) as SerialPort };
    const { usb } = fakeUsb([ch340()]);
    expect(updiSerial({ userAgent: LINUX_UA, serial: webSerial, usb })).toBe(webSerial);
    const android = updiSerial({ userAgent: ANDROID_UA, serial: webSerial, usb });
    expect(android).not.toBe(webSerial);
    expect((await android!.getPorts())[0]).toBeInstanceOf(Ch340Port);
    expect(updiSerial({ userAgent: ANDROID_UA, serial: webSerial })).toBeNull();
    expect(updiSerial({ userAgent: LINUX_UA })).toBeNull();
  });
});

describe('WebUSB SerialLike (task 2.1, design D1)', () => {
  it('yields the same port object for the same device', async () => {
    const dev = ch340();
    const a = fakeUsb([dev]);
    const [p1] = await ch340Serial(a.usb).getPorts();
    const [p2] = await ch340Serial(a.usb).getPorts();
    const p3 = await ch340Serial(a.usb).requestPort();
    expect(p1).toBe(p2);
    expect(p1).toBe(p3);
    expect(p1.getInfo()).toEqual({ usbVendorId: 0x1a86, usbProductId: 0x7523 });
    const [other] = await ch340Serial(fakeUsb([ch340()]).usb).getPorts();
    expect(other).not.toBe(p1);
  });

  it('does not list a USBasp as a port', async () => {
    const dev = ch340();
    const ports = await ch340Serial(fakeUsb([usbasp, dev, { vendorId: 0x1a86, productId: 0x55d4 } as unknown as UsbDeviceLike]).usb).getPorts();
    expect(ports).toHaveLength(1);
    expect((ports[0] as unknown as Ch340Port).device).toBe(dev);
  });

  it('asks the chooser for the CH340 only', async () => {
    const { usb, requests } = fakeUsb([], ch340());
    await ch340Serial(usb).requestPort();
    expect(requests).toEqual([{ filters: [{ vendorId: 0x1a86, productId: 0x7523 }] }]);
  });
});
