/**
 * A CH340 USB-serial adapter over WebUSB, shaped like a Web Serial `SerialPort` (change
 * add-android-updi-webusb, design D3–D5). Android's Web Serial chooser lists only Bluetooth
 * devices, so on Android the UPDI adapter is reached this way and the vendored WebUPDI stack
 * runs on it unchanged.
 *
 * The register values follow the Linux `ch341` driver (drivers/usb/serial/ch341.c). Only what
 * UPDI needs is supported: 8 data bits, even parity, 2 stop bits, and break. Any other line
 * setting is refused rather than silently ignored.
 */
import { AdapterError } from './programmer';

export const CH340_VENDOR_ID = 0x1a86;
export const CH340_PRODUCT_ID = 0x7523;
export const CH340_FILTER = { vendorId: CH340_VENDOR_ID, productId: CH340_PRODUCT_ID };

/** Vendor requests and registers of `ch341.c`. */
export const CH341 = {
  REQ_READ_VERSION: 0x5f,
  REQ_WRITE_REG: 0x9a,
  REQ_READ_REG: 0x95,
  REQ_SERIAL_INIT: 0xa1,
  REQ_MODEM_CTRL: 0xa4,
  REG_BREAK: 0x05,
  REG_PRESCALER: 0x12,
  REG_DIVISOR: 0x13,
  REG_LCR: 0x18,
  REG_LCR2: 0x25,
  NBREAK_BITS: 0x01,
  LCR_ENABLE_RX: 0x80,
  LCR_ENABLE_TX: 0x40,
  LCR_PAR_EVEN: 0x10,
  LCR_ENABLE_PAR: 0x08,
  LCR_STOP_BITS_2: 0x04,
  LCR_CS8: 0x03,
  BIT_DTR: 0x20,
  BIT_RTS: 0x40,
} as const;

/** RX and TX on, 8 data bits, even parity, 2 stop bits: the line UPDI uses. */
export const LCR_8E2 = CH341.LCR_ENABLE_RX | CH341.LCR_ENABLE_TX | CH341.LCR_CS8
  | CH341.LCR_ENABLE_PAR | CH341.LCR_PAR_EVEN | CH341.LCR_STOP_BITS_2;

export const CH340_OPEN_FAILED =
  'The UPDI adapter could not be opened: it may be in use by another app or browser tab. Close it and try again.';

const CLKRATE = 48_000_000;
const clkDiv = (ps: number, fact: number) => 1 << (12 - 3 * ps - fact);
const minRate = (ps: number) => Math.floor(CLKRATE / (clkDiv(ps, 1) * 512));
const MIN_BPS = minRate(0);
const MAX_BPS = Math.floor(CLKRATE / (clkDiv(3, 0) * 2));

/**
 * Divisor and prescaler register value for `baud`, as `ch341_get_divisor` computes it (without
 * the limited-prescaler quirk, which only matters below ~23 kBd). 115200 gives 0xcc03.
 */
export function ch341Divisor(baud: number): number {
  const speed = Math.min(Math.max(Math.floor(baud), MIN_BPS), MAX_BPS);
  let fact = 1;
  let ps = 3;
  while (ps >= 0 && !(speed > minRate(ps))) ps--;
  if (ps < 0) throw new Error(`Baud rate ${baud} is not supported by the CH340`);
  let div = Math.floor(CLKRATE / (clkDiv(ps, fact) * speed));
  let clk = clkDiv(ps, fact);
  if (div < 9 || div > 255) {
    div = Math.floor(div / 2);
    clk *= 2;
    fact = 0;
  }
  if (div < 2) throw new Error(`Baud rate ${baud} is not supported by the CH340`);
  if (Math.floor((16 * CLKRATE) / (clk * div)) - 16 * speed >= 16 * speed - Math.floor((16 * CLKRATE) / (clk * (div + 1)))) div++;
  if (fact === 1 && div % 2 === 0) {
    div /= 2;
    fact = 0;
  }
  return ((0x100 - div) << 8) | (fact << 2) | ps;
}

type Setup = { requestType: 'vendor'; recipient: 'device'; request: number; value: number; index: number };

interface EndpointLike { endpointNumber: number; direction: 'in' | 'out'; type: string; packetSize: number }
interface InterfaceLike { interfaceNumber: number; alternate: { endpoints: EndpointLike[] } }

/** What the port uses of a WebUSB `USBDevice` (kept minimal so tests can fake it). */
export interface Ch340DeviceLike {
  readonly vendorId: number;
  readonly productId: number;
  readonly opened: boolean;
  readonly configuration: { interfaces: InterfaceLike[] } | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(n: number): Promise<void>;
  releaseInterface(n: number): Promise<void>;
  controlTransferIn(setup: Setup, length: number): Promise<{ status: string; data?: DataView }>;
  controlTransferOut(setup: Setup, data?: Uint8Array): Promise<{ status: string; bytesWritten?: number }>;
  transferIn(endpoint: number, length: number): Promise<{ status: string; data?: DataView }>;
  transferOut(endpoint: number, data: Uint8Array<ArrayBuffer>): Promise<{ status: string; bytesWritten: number }>;
  clearHalt?(direction: 'in' | 'out', endpoint: number): Promise<void>;
}

/** `navigator.usb` as an event source: its `disconnect` event names the unplugged device. */
export interface UsbEventsLike {
  addEventListener(type: 'disconnect', listener: (e: Event) => void): void;
  removeEventListener(type: 'disconnect', listener: (e: Event) => void): void;
}

/**
 * Bulk IN transfers kept pending at once (hardware check 3.1). The CH340's receive FIFO is tiny:
 * with one transfer, bytes arriving during the JS round trip to the next one were lost on a phone
 * and a backup stopped with "Read timeout". Linux keeps several URBs queued for the same reason.
 */
export const IN_FLIGHT = 8;

const OPEN_ERRORS = new Set(['NetworkError', 'InvalidStateError', 'SecurityError']);

/** The adapter is gone: the same error Web Serial gives after an unplug. */
function lostError(): Error {
  return Object.assign(new Error('The device has been lost.'), { name: 'NetworkError' });
}

export class Ch340Port {
  readable: ReadableStream<Uint8Array> | null = null;
  writable: WritableStream<Uint8Array> | null = null;

  private epIn = 0;
  private epOut = 0;
  private inPacket = 32;
  private outPacket = 32;
  /** All control transfers run one after another (D3): WebUPDI fires `setSignals` without awaiting. */
  private control: Promise<unknown> = Promise.resolve();
  private reading = false;
  private readCtl: ReadableByteStreamController | null = null;
  private writeCtl: WritableStreamDefaultController | null = null;
  private readonly onDisconnect = (e: Event) => {
    if ((e as Event & { device?: unknown }).device === this.device) this.fail(lostError());
  };

  constructor(readonly device: Ch340DeviceLike, private readonly events: UsbEventsLike | null = null) {}

  getInfo(): { usbVendorId: number; usbProductId: number } {
    return { usbVendorId: this.device.vendorId, usbProductId: this.device.productId };
  }

  async open(options: SerialOptions): Promise<void> {
    if (this.readable || this.writable) throw Object.assign(new Error('The port is already open.'), { name: 'InvalidStateError' });
    const { baudRate, dataBits = 8, parity = 'none', stopBits = 1 } = options;
    if (dataBits !== 8 || parity !== 'even' || stopBits !== 2) {
      throw new Error(`The CH340 driver supports only 8 data bits, even parity and 2 stop bits (asked: ${dataBits}${parity[0].toUpperCase()}${stopBits})`);
    }
    const divisor = ch341Divisor(baudRate);
    const d = this.device;
    try {
      if (!d.opened) await d.open();
      if (d.configuration === null) await d.selectConfiguration(1);
      await d.claimInterface(0);
    } catch (e) {
      await this.release();
      throw OPEN_ERRORS.has((e as Error).name) ? new AdapterError(CH340_OPEN_FAILED) : e;
    }
    try {
      this.findEndpoints();
      const version = (await this.controlIn(CH341.REQ_READ_VERSION, 0, 0, 2))[0];
      // Before version 0x30 the chip keeps parity and stop bits elsewhere (ch341.c does not set them).
      if (version < 0x30) throw new Error(`CH340 version 0x${version.toString(16)} cannot be set to even parity and 2 stop bits`);
      await this.controlOut(CH341.REQ_SERIAL_INIT, 0, 0);
      // Bit 7: send received bytes at once, not when a full packet has arrived (ch341.c, version > 0x27).
      await this.controlOut(CH341.REQ_WRITE_REG, (CH341.REG_DIVISOR << 8) | CH341.REG_PRESCALER, divisor | 0x80);
      await this.controlOut(CH341.REQ_WRITE_REG, (CH341.REG_LCR2 << 8) | CH341.REG_LCR, LCR_8E2);
      // DTR and RTS on, as the Linux driver raises them on open (the register is active low).
      await this.controlOut(CH341.REQ_MODEM_CTRL, ~(CH341.BIT_DTR | CH341.BIT_RTS) & 0xffff, 0);
    } catch (e) {
      await this.release();
      throw e;
    }
    this.events?.addEventListener('disconnect', this.onDisconnect);
    this.readable = this.makeReadable();
    this.writable = this.makeWritable();
  }

  /** Only `break` is supported (read-modify-write of the break/LCR register pair, as `ch341_break_ctl`). */
  setSignals(signals: SerialOutputSignals): Promise<void> {
    if (signals.dataTerminalReady !== undefined || signals.requestToSend !== undefined) {
      return Promise.reject(new Error('The CH340 driver supports only the break signal'));
    }
    if (signals.break === undefined) return Promise.resolve();
    const on = signals.break;
    const reg = (CH341.REG_LCR << 8) | CH341.REG_BREAK;
    return this.queue(async () => {
      const r = await this.rawControlIn(CH341.REQ_READ_REG, reg, 0, 2);
      let brk = r[0];
      let lcr = r[1];
      if (on) {
        brk &= ~CH341.NBREAK_BITS;
        lcr &= ~CH341.LCR_ENABLE_TX;
      } else {
        brk |= CH341.NBREAK_BITS;
        lcr |= CH341.LCR_ENABLE_TX;
      }
      await this.rawControlOut(CH341.REQ_WRITE_REG, reg, brk | (lcr << 8));
    });
  }

  async close(): Promise<void> {
    this.reading = false;
    this.events?.removeEventListener('disconnect', this.onDisconnect);
    this.readable = null;
    this.writable = null;
    this.readCtl = null;
    this.writeCtl = null;
    await this.release();
  }

  // ---------------------------------------------------------------- internals

  private async release(): Promise<void> {
    try { await this.device.releaseInterface(0); } catch { /* not claimed or gone */ }
    try { await this.device.close(); } catch { /* already closed or gone */ }
  }

  private findEndpoints(): void {
    const iface = this.device.configuration?.interfaces.find((i) => i.interfaceNumber === 0);
    const bulk = (dir: 'in' | 'out') => iface?.alternate.endpoints.find((e) => e.type === 'bulk' && e.direction === dir);
    const i = bulk('in');
    const o = bulk('out');
    if (!i || !o) throw new Error('The CH340 has no bulk endpoints on interface 0');
    this.epIn = i.endpointNumber;
    this.inPacket = i.packetSize;
    this.epOut = o.endpointNumber;
    this.outPacket = o.packetSize;
  }

  private queue<T>(job: () => Promise<T>): Promise<T> {
    const p = this.control.then(job);
    this.control = p.catch(() => undefined);
    return p;
  }

  private controlIn(request: number, value: number, index: number, length: number): Promise<Uint8Array> {
    return this.queue(() => this.rawControlIn(request, value, index, length));
  }

  private controlOut(request: number, value: number, index: number): Promise<void> {
    return this.queue(() => this.rawControlOut(request, value, index));
  }

  private async rawControlIn(request: number, value: number, index: number, length: number): Promise<Uint8Array> {
    const r = await this.device.controlTransferIn({ requestType: 'vendor', recipient: 'device', request, value, index }, length);
    if (r.status !== 'ok' || !r.data || r.data.byteLength < length) throw new Error(`CH340 request 0x${request.toString(16)} failed (${r.status})`);
    return new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength);
  }

  private async rawControlOut(request: number, value: number, index: number): Promise<void> {
    const r = await this.device.controlTransferOut({ requestType: 'vendor', recipient: 'device', request, value, index });
    if (r.status !== 'ok') throw new Error(`CH340 request 0x${request.toString(16)} failed (${r.status})`);
  }

  /** The adapter is gone or broken: both streams error, as with Web Serial after an unplug (D4). */
  private fail(e: unknown): void {
    this.reading = false;
    try { this.readCtl?.error(e); } catch { /* already closed */ }
    try { this.writeCtl?.error(e); } catch { /* already closed */ }
    this.readCtl = null;
    this.writeCtl = null;
  }

  /**
   * `IN_FLIGHT` transfers pending at a time; every result is enqueued, never answered to a BYOB request
   * directly (D4). WebUPDI releases its reader after a timeout while a read is pending: bytes that
   * arrive later stay in the stream's queue for the next reader.
   */
  private makeReadable(): ReadableStream<Uint8Array> {
    this.reading = true;
    return new ReadableStream({
      type: 'bytes',
      start: (c) => {
        this.readCtl = c;
        void this.readLoop(c);
      },
      cancel: () => {
        this.reading = false;
        this.readCtl = null;
      },
    });
  }

  private async readLoop(c: ReadableByteStreamController): Promise<void> {
    type Result = { r: { status: string; data?: DataView } } | { e: unknown };
    const alive = () => this.reading && this.readCtl === c;
    // Bulk IN transfers complete in the order they were submitted; the oldest is awaited first.
    const inFlight: Promise<Result>[] = [];
    const submit = () => inFlight.push(this.device.transferIn(this.epIn, this.inPacket).then((r) => ({ r }), (e) => ({ e })));
    for (let i = 0; i < IN_FLIGHT; i++) submit();
    while (alive()) {
      const x = await inFlight.shift()!;
      if (!alive()) return;
      if ('e' in x) {
        this.fail((x.e as Error).name === 'NotFoundError' ? lostError() : x.e);
        return;
      }
      const r = x.r;
      if (r.status === 'stall') {
        try {
          await this.device.clearHalt?.('in', this.epIn);
        } catch (e) {
          this.fail(e);
          return;
        }
        submit();
        continue;
      }
      if (r.status !== 'ok') {
        this.fail(new Error(`CH340 read failed (${r.status})`));
        return;
      }
      submit();
      const d = r.data;
      if (d && d.byteLength > 0) c.enqueue(new Uint8Array(new Uint8Array(d.buffer, d.byteOffset, d.byteLength)));
    }
  }

  private makeWritable(): WritableStream<Uint8Array> {
    return new WritableStream<Uint8Array>({
      start: (c) => {
        this.writeCtl = c;
      },
      write: async (chunk) => {
        // A write goes out after every control transfer asked for before it, as a serial port
        // keeps signals and data in order. WebUPDI does not await setSignals: without this its
        // first command overtakes "break off" and is never sent, because break disables TX
        // (hardware check 3.1: no echo after the first break).
        await this.control;
        for (let off = 0; off < chunk.byteLength; off += this.outPacket) {
          const part = new Uint8Array(chunk.subarray(off, off + this.outPacket));
          let r: { status: string; bytesWritten: number };
          try {
            r = await this.device.transferOut(this.epOut, part);
          } catch (e) {
            const err = (e as Error).name === 'NotFoundError' ? lostError() : e;
            this.fail(err);
            throw err;
          }
          if (r.status !== 'ok') throw new Error(`CH340 write failed (${r.status})`);
        }
      },
    });
  }
}
