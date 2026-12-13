/**
 * Choosing the adapter (change add-isp-usbasp, design D1): the device the user picks decides
 * the protocol. A serial port speaks UPDI, a USBasp speaks ISP. A single adapter granted on an
 * earlier visit and plugged in is reused without a chooser; nothing else is opened unasked.
 */
import { AdapterError, type Programmer } from './programmer';
import { UpdiProgrammer } from './updi-programmer';
import {
  USBASP_FILTER, UsbaspProgrammer, grantedUsbasps, usbaspDriverNote, type UsbDeviceLike, type UsbLike,
} from './usbasp-programmer';

/**
 * `auto`: reuse the one granted, plugged-in adapter. `last`: reopen the adapter opened last
 * (change reopen-last-adapter, design D2), else as `auto`. Neither opens a chooser.
 */
export type AdapterChoice = 'updi' | 'usbasp' | 'auto' | 'last';

/** The adapter `openAdapter` returned last, with its USB ids for finding it after a replug (D1). */
export interface LastAdapter {
  kind: 'updi' | 'usbasp';
  port?: SerialPort;
  device?: UsbDeviceLike;
  vendorId?: number;
  productId?: number;
  serialNumber?: string;
}

export interface SerialLike {
  getPorts(): Promise<SerialPort[]>;
  requestPort(): Promise<SerialPort>;
}

export interface AdapterEnv {
  serial: SerialLike | null;
  usb: UsbLike | null;
  platform?: string;
  /** Overridable for tests. */
  makeUpdi?: (port: SerialPort) => Programmer;
  makeUsbasp?: (device: UsbDeviceLike) => Programmer;
  /** Set by `openAdapter` on every adapter it opens (D1). */
  last?: LastAdapter | null;
}

export interface Granted {
  ports: SerialPort[];
  usbasps: UsbDeviceLike[];
}

export async function grantedAdapters(env: AdapterEnv): Promise<Granted> {
  const [ports, usbasps] = await Promise.all([
    env.serial ? env.serial.getPorts().catch(() => []) : Promise.resolve([]),
    grantedUsbasps(env.usb).catch(() => []),
  ]);
  return { ports, usbasps };
}

/** The adapter to reuse without a chooser: exactly one granted and plugged in. */
export function singleGranted(g: Granted): { kind: 'updi'; port: SerialPort } | { kind: 'usbasp'; device: UsbDeviceLike } | null {
  if (g.ports.length + g.usbasps.length !== 1) return null;
  return g.ports.length ? { kind: 'updi', port: g.ports[0] } : { kind: 'usbasp', device: g.usbasps[0] };
}

type Single = NonNullable<ReturnType<typeof singleGranted>>;

function idsOf(one: Single): Omit<LastAdapter, 'kind' | 'port' | 'device'> {
  if (one.kind === 'updi') {
    const info = (one.port as Partial<SerialPort>).getInfo?.() ?? {};
    return { vendorId: info.usbVendorId, productId: info.usbProductId };
  }
  const d = one.device as unknown as { vendorId?: number; productId?: number; serialNumber?: string };
  return { vendorId: d.vendorId, productId: d.productId, serialNumber: d.serialNumber || undefined };
}

/**
 * The recorded adapter among the granted, plugged-in ones (D2 steps 1 and 2): the same object,
 * else the one of its kind with the same USB ids (and serial number, when it has one). Null when
 * none or more than one match.
 */
export function findLast(last: LastAdapter | null | undefined, g: Granted): Single | null {
  if (!last) return null;
  const all: Single[] = last.kind === 'updi'
    ? g.ports.map((port) => ({ kind: 'updi' as const, port }))
    : g.usbasps.map((device) => ({ kind: 'usbasp' as const, device }));
  const same = all.find((a) => (a.kind === 'updi' ? a.port === last.port : a.device === last.device));
  if (same) return same;
  if (last.vendorId === undefined || last.productId === undefined) return null;
  const matches = all.filter((a) => {
    const ids = idsOf(a);
    return ids.vendorId === last.vendorId && ids.productId === last.productId
      && (last.serialNumber === undefined || ids.serialNumber === last.serialNumber);
  });
  return matches.length === 1 ? matches[0] : null;
}

/** The adapter a one-press connect key offers (D4): the recorded one if plugged in, else the single granted one. */
export async function offeredAdapter(env: AdapterEnv): Promise<'updi' | 'usbasp' | null> {
  const g = await grantedAdapters(env);
  return (findLast(env.last, g) ?? singleGranted(g))?.kind ?? null;
}

export const CHOOSE_ADAPTER = 'Choose the adapter: "UPDI adapter (serial)" or "USBasp (ISP)".';
export const NO_WEBUSB = 'ISP lights need a browser with WebUSB (for example Chrome or Edge) to use a USBasp.';
export const NO_WEB_SERIAL = 'UPDI lights need a browser with Web Serial (for example Chrome, Edge or a recent Firefox).';

/** Opens the chosen adapter (the browser chooser where needed) and returns its programmer. */
export async function openAdapter(choice: AdapterChoice, env: AdapterEnv): Promise<Programmer> {
  const updi = env.makeUpdi ?? ((port: SerialPort) => new UpdiProgrammer(port));
  const usbasp = env.makeUsbasp ?? ((device: UsbDeviceLike) => new UsbaspProgrammer(device, { platform: env.platform }));
  const open = (one: Single): Programmer => {
    env.last = one.kind === 'updi' ? { kind: 'updi', port: one.port, ...idsOf(one) } : { kind: 'usbasp', device: one.device, ...idsOf(one) };
    return one.kind === 'updi' ? updi(one.port) : usbasp(one.device);
  };
  if (choice === 'auto' || choice === 'last') {
    const g = await grantedAdapters(env);
    const one = (choice === 'last' ? findLast(env.last, g) : null) ?? singleGranted(g);
    if (!one) throw new AdapterError(CHOOSE_ADAPTER, 'info');
    return open(one);
  }
  if (choice === 'updi') {
    if (!env.serial) throw new AdapterError(NO_WEB_SERIAL);
    // A closed chooser rejects with NotFoundError: the workflow returns to the start silently.
    return open({ kind: 'updi', port: await env.serial.requestPort() });
  }
  if (!env.usb) throw new AdapterError(NO_WEBUSB);
  try {
    return open({ kind: 'usbasp', device: await env.usb.requestDevice({ filters: [USBASP_FILTER] }) });
  } catch (e) {
    // Closed chooser: on Windows an empty chooser usually means the WinUSB driver is missing.
    if ((e as Error).name === 'NotFoundError') throw new AdapterError(`No USBasp was chosen. ${usbaspDriverNote(env.platform)}`, 'info');
    throw e;
  }
}
