/**
 * Where UPDI serial ports come from (change add-android-updi-webusb, design D1, D2). On desktop
 * that is Web Serial. On Android, Chrome's Web Serial chooser lists only Bluetooth devices, so
 * the CH340 UPDI adapter is reached over WebUSB and wrapped as a `SerialPort` (`Ch340Port`).
 * The page and the widget both take their `SerialLike` from here, so they cannot diverge.
 */
import type { SerialLike } from './adapter';
import { CH340_FILTER, CH340_PRODUCT_ID, CH340_VENDOR_ID, Ch340Port, type Ch340DeviceLike, type UsbEventsLike } from './ch340-port';
import type { UsbLike } from './usbasp-programmer';

/** What the helpers read of `navigator`. */
export interface NavigatorPlatform {
  serial?: SerialLike | null;
  usb?: UsbLike | null;
  userAgent?: string;
  userAgentData?: { platform?: string };
}

/** Android, by `userAgentData.platform`, else by the UA string (D2: a platform choice, not a feature test). */
export function isAndroid(nav: NavigatorPlatform | undefined = globalThis.navigator as NavigatorPlatform | undefined): boolean {
  if (!nav) return false;
  const p = nav.userAgentData?.platform;
  if (p) return p === 'Android';
  return /Android/i.test(nav.userAgent ?? '');
}

/** One port object per device, so the same device always yields the same port (findLast step 1). */
const ports = new WeakMap<object, Ch340Port>();

function portOf(device: Ch340DeviceLike, events: UsbEventsLike | null): SerialPort {
  let port = ports.get(device);
  if (!port) {
    port = new Ch340Port(device, events);
    ports.set(device, port);
  }
  return port as unknown as SerialPort;
}

const isCh340 = (d: unknown) => {
  const ids = d as { vendorId?: number; productId?: number };
  return ids.vendorId === CH340_VENDOR_ID && ids.productId === CH340_PRODUCT_ID;
};

/** Granted CH340 adapters as serial ports, and the USB chooser limited to the CH340. */
export function ch340Serial(usb: UsbLike): SerialLike {
  const events = typeof (usb as Partial<UsbEventsLike>).addEventListener === 'function' ? usb as unknown as UsbEventsLike : null;
  return {
    async getPorts() {
      const all = await usb.getDevices();
      return all.filter(isCh340).map((d) => portOf(d as unknown as Ch340DeviceLike, events));
    },
    async requestPort() {
      const device = await usb.requestDevice({ filters: [CH340_FILTER] });
      return portOf(device as unknown as Ch340DeviceLike, events);
    },
  };
}

/** The `SerialLike` for UPDI: the CH340 over WebUSB on Android, Web Serial elsewhere; null when the browser has neither. */
export function updiSerial(nav: NavigatorPlatform | undefined = globalThis.navigator as NavigatorPlatform | undefined): SerialLike | null {
  if (!nav) return null;
  if (isAndroid(nav)) return nav.usb ? ch340Serial(nav.usb) : null;
  return nav.serial ?? null;
}
