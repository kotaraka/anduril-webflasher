/**
 * The adapter box (Reforge, 2026-12-19): the adapters this site may use, by chip, and whether one is open. A page
 * can't learn a serial port's OS name (COM5, /dev/ttyUSB0): Web Serial gives only the USB ids (`getInfo()`), so the
 * chip is named from them. Browsers list a granted adapter only while it's plugged in, and Chrome drops its permission for
 * a USB device without a serial number (most USBasps) when it's unplugged: such one shows again once it's chosen again.
 */
import type { Granted } from './adapter';
import type { UsbDeviceLike } from './usbasp-programmer';

export interface AdapterRow {
  kind: 'updi' | 'usbasp';
  /** The chip, e.g. `CH340`; `USB serial adapter` for one not known. */
  chip: string;
  status: 'connected' | 'plugged in';
  handle: SerialPort | UsbDeviceLike;
}

/** USB-to-serial chips of UPDI adapters, by `vendor:product` (lower-case hex). */
const SERIAL_CHIPS: Readonly<Record<string, string>> = {
  '1a86:7523': 'CH340', '1a86:7522': 'CH340K', '1a86:5523': 'CH341', '1a86:55d4': 'CH9102', '1a86:55d3': 'CH343',
  '10c4:ea60': 'CP2102', '10c4:ea70': 'CP2105',
  '0403:6001': 'FTDI FT232R', '0403:6015': 'FTDI FT231X', '0403:6010': 'FTDI FT2232', '0403:6014': 'FTDI FT232H',
  '067b:2303': 'PL2303', '067b:23a3': 'PL2303',
};

const hex4 = (n: number) => n.toString(16).padStart(4, '0');

/** The chip of a serial port from its USB ids. */
export function serialChip(info: { usbVendorId?: number; usbProductId?: number; bluetoothServiceClassId?: number | string }): string {
  if (info.usbVendorId === undefined || info.usbProductId === undefined)
    return info.bluetoothServiceClassId !== undefined ? 'Bluetooth serial port' : 'serial port';
  return SERIAL_CHIPS[`${hex4(info.usbVendorId)}:${hex4(info.usbProductId)}`] ?? 'USB serial adapter';
}

/** One row per granted, plugged-in adapter; `open` is the one the session has open, if any. */
export function adapterRows(g: Granted, open: SerialPort | UsbDeviceLike | null): AdapterRow[] {
  const status = (h: unknown): AdapterRow['status'] => (h === open ? 'connected' : 'plugged in');
  return [
    ...g.ports.map((port): AdapterRow => ({
      kind: 'updi', chip: serialChip((port as Partial<SerialPort>).getInfo?.() ?? {}), status: status(port), handle: port,
    })),
    ...g.usbasps.map((device): AdapterRow => ({
      kind: 'usbasp', chip: (device as unknown as { productName?: string }).productName || 'USBasp', status: status(device), handle: device,
    })),
  ];
}

/** "UPDI adapter: CH340, plugged in". */
export function adapterText(r: AdapterRow): string {
  return `${r.kind === 'updi' ? 'UPDI adapter' : 'ISP adapter'}: ${r.chip}, ${r.status}`;
}
