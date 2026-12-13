import { describe, expect, it } from 'vitest';
import {
  CH340_OPEN_FAILED, CH341, IN_FLIGHT, Ch340Port, LCR_8E2, ch341Divisor, type Ch340DeviceLike, type UsbEventsLike,
} from '../src/workflow/ch340-port';
import { AdapterError } from '../src/workflow/programmer';
import { UpdiProgrammer } from '../src/workflow/updi-programmer';
import { UpdiPhysical } from '../vendor/webupdi/serialupdi/physical';

type Setup = { request: number; value: number; index: number };
type Log = { dir: 'in' | 'out'; request: number; value: number; index: number };

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

/** A CH340 as WebUSB shows it: records control transfers, serves bulk IN from a queue. */
class FakeCh340 implements Ch340DeviceLike {
  readonly vendorId = 0x1a86;
  readonly productId = 0x7523;
  opened = false;
  configuration: Ch340DeviceLike['configuration'] = null;
  claimed = false;
  control: Log[] = [];
  out: Uint8Array[] = [];
  /** Control transfers in flight; `overlap` notes when two ran at once. */
  active = 0;
  overlap = false;
  version = 0x31;
  regs = new Map<number, number>([[CH341.REG_BREAK, 0xff], [CH341.REG_LCR, LCR_8E2]]);
  fail: Partial<Record<'open' | 'claim' | 'transfer', string>> = {};
  /** Pending bulk IN transfers, oldest first (the port keeps several in flight). */
  private pendingIn: { resolve: (r: { status: string; data?: DataView }) => void; reject: (e: Error) => void }[] = [];
  inCalls = 0;
  releases = 0;
  closes = 0;

  async open() {
    if (this.fail.open) throw Object.assign(new Error(this.fail.open), { name: this.fail.open });
    this.opened = true;
  }
  async close() { this.opened = false; this.closes++; }
  async selectConfiguration() {
    this.configuration = {
      interfaces: [{
        interfaceNumber: 0,
        alternate: {
          endpoints: [
            { endpointNumber: 1, direction: 'in', type: 'interrupt', packetSize: 8 },
            { endpointNumber: 2, direction: 'in', type: 'bulk', packetSize: 32 },
            { endpointNumber: 2, direction: 'out', type: 'bulk', packetSize: 32 },
          ],
        },
      }],
    };
  }
  async claimInterface() {
    if (this.fail.claim) throw Object.assign(new Error(this.fail.claim), { name: this.fail.claim });
    this.claimed = true;
  }
  async releaseInterface() {
    this.claimed = false;
    this.releases++;
    for (const p of this.pendingIn.splice(0)) p.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  }
  private async enter() {
    if (this.active > 0) this.overlap = true;
    this.active++;
    await tick();
    await tick();
    this.active--;
  }
  async controlTransferIn(s: Setup, length: number) {
    this.control.push({ dir: 'in', request: s.request, value: s.value, index: s.index });
    await this.enter();
    if (s.request === CH341.REQ_READ_VERSION) return { status: 'ok', data: new DataView(new Uint8Array([this.version, 0]).buffer) };
    const bytes = new Uint8Array(length);
    bytes[0] = this.regs.get(s.value & 0xff) ?? 0;
    bytes[1] = this.regs.get(s.value >> 8) ?? 0;
    return { status: 'ok', data: new DataView(bytes.buffer) };
  }
  async controlTransferOut(s: Setup) {
    this.control.push({ dir: 'out', request: s.request, value: s.value, index: s.index });
    await this.enter();
    if (s.request === CH341.REQ_WRITE_REG) {
      this.regs.set(s.value & 0xff, s.index & 0xff);
      this.regs.set(s.value >> 8, s.index >> 8);
    }
    return { status: 'ok', bytesWritten: 0 };
  }
  transferIn(endpoint: number, length: number) {
    expect(endpoint).toBe(2);
    expect(length).toBe(32);
    this.inCalls++;
    if (this.fail.transfer) return Promise.reject(Object.assign(new Error('gone'), { name: this.fail.transfer }));
    return new Promise<{ status: string; data?: DataView }>((resolve, reject) => { this.pendingIn.push({ resolve, reject }); });
  }
  /** The adapter received `bytes` from the line. */
  async deliver(bytes: number[]) {
    for (let i = 0; i < 20 && !this.pendingIn.length; i++) await tick();
    const p = this.pendingIn.shift()!;
    p.resolve({ status: 'ok', data: new DataView(new Uint8Array(bytes).buffer) });
    await tick();
  }
  async unplugIn() {
    for (let i = 0; i < 20 && !this.pendingIn.length; i++) await tick();
    this.pendingIn.shift()?.reject(Object.assign(new Error('The device was disconnected.'), { name: 'NotFoundError' }));
  }
  async transferOut(endpoint: number, data: Uint8Array) {
    expect(endpoint).toBe(2);
    if (this.fail.transfer) throw Object.assign(new Error('gone'), { name: this.fail.transfer });
    await tick();
    this.out.push(data);
    return { status: 'ok', bytesWritten: data.byteLength };
  }
}

/**
 * A CH340 on a UPDI adapter: TX is looped back to RX, so every byte sent comes back while TX is
 * enabled. Break clears TX enable (no bytes leave) and the receiver sees one 0x00 byte, as the
 * chip on the maintainer's phone did (hardware check 3.1).
 */
class LoopbackCh340 extends FakeCh340 {
  private inbox: number[] = [];
  /** Pending bulk IN transfers, oldest first; each gets at most one packet. */
  private waiting: ((r: { status: string; data?: DataView }) => void)[] = [];
  private packet() {
    return { status: 'ok', data: new DataView(new Uint8Array(this.inbox.splice(0, 32)).buffer) };
  }
  private push(bytes: number[]) {
    this.inbox.push(...bytes);
    while (this.inbox.length && this.waiting.length) this.waiting.shift()!(this.packet());
  }
  override transferIn() {
    if (this.inbox.length) return Promise.resolve(this.packet());
    return new Promise<{ status: string; data?: DataView }>((resolve) => { this.waiting.push(resolve); });
  }
  override async controlTransferOut(s: Setup) {
    const wasBreak = !((this.regs.get(CH341.REG_BREAK) ?? 0xff) & CH341.NBREAK_BITS);
    const r = await super.controlTransferOut(s);
    const isBreak = !((this.regs.get(CH341.REG_BREAK) ?? 0xff) & CH341.NBREAK_BITS);
    if (isBreak && !wasBreak) this.push([0x00]);
    return r;
  }
  override async transferOut(endpoint: number, data: Uint8Array) {
    const txOn = !!((this.regs.get(CH341.REG_LCR) ?? 0) & CH341.LCR_ENABLE_TX);
    const r = await super.transferOut(endpoint, data);
    if (txOn) this.push([...data]);
    return r;
  }
}

class FakeUsbEvents implements UsbEventsLike {
  listeners = new Set<(e: Event) => void>();
  addEventListener(_: 'disconnect', l: (e: Event) => void) { this.listeners.add(l); }
  removeEventListener(_: 'disconnect', l: (e: Event) => void) { this.listeners.delete(l); }
  unplug(device: unknown) {
    for (const l of this.listeners) l(Object.assign(new Event('disconnect'), { device }));
  }
}

const UPDI = { baudRate: 115200, parity: 'even', stopBits: 2 } as const;

async function opened(dev = new FakeCh340(), events: UsbEventsLike | null = null) {
  const port = new Ch340Port(dev, events);
  await port.open(UPDI);
  return { dev, port };
}

describe('CH340 open and line settings (task 1.1, design D3)', () => {
  it('computes the ch341.c divisor for 115200', () => {
    expect(ch341Divisor(115200)).toBe(0xcc03);
    expect(ch341Divisor(9600)).toBe(0xb202);
  });

  it('claims interface 0 and sends the ch341.c sequence for 115200 8E2', async () => {
    const { dev } = await opened();
    expect(dev.opened && dev.claimed).toBe(true);
    expect(dev.control).toEqual([
      { dir: 'in', request: 0x5f, value: 0, index: 0 },
      { dir: 'out', request: 0xa1, value: 0, index: 0 },
      { dir: 'out', request: 0x9a, value: 0x1312, index: 0xcc83 },
      { dir: 'out', request: 0x9a, value: 0x2518, index: 0xdf },
      { dir: 'out', request: 0xa4, value: 0xff9f, index: 0 },
    ]);
  });

  it('returns the USB ids from getInfo', () => {
    expect(new Ch340Port(new FakeCh340()).getInfo()).toEqual({ usbVendorId: 0x1a86, usbProductId: 0x7523 });
  });

  it('refuses line settings it does not set', async () => {
    const dev = new FakeCh340();
    const port = new Ch340Port(dev);
    await expect(port.open({ baudRate: 115200, parity: 'none', stopBits: 2 })).rejects.toThrow(/even parity and 2 stop bits/);
    await expect(port.open({ baudRate: 115200, parity: 'even', stopBits: 1 })).rejects.toThrow();
    await expect(port.open({ baudRate: 115200, parity: 'even', stopBits: 2, dataBits: 7 })).rejects.toThrow();
    expect(dev.opened).toBe(false);
    expect(dev.control).toEqual([]);
  });

  it('refuses a chip too old to set parity, and releases it', async () => {
    const dev = new FakeCh340();
    dev.version = 0x27;
    await expect(new Ch340Port(dev).open(UPDI)).rejects.toThrow(/version 0x27/);
    expect(dev.claimed).toBe(false);
    expect(dev.opened).toBe(false);
  });
});

describe('CH340 streams (task 1.2, design D4)', () => {
  it('keeps bytes that arrive after a BYOB reader was released, for the next reader', async () => {
    const { dev, port } = await opened();
    // As WebUPDI: a BYOB read raced against a timeout, then releaseLock with the read still pending.
    const r1 = port.readable!.getReader({ mode: 'byob' });
    const pending = r1.read(new Uint8Array(2));
    pending.catch(() => undefined);
    await tick();
    r1.releaseLock();
    await dev.deliver([0x55, 0xaa]);
    await dev.deliver([0x01]);
    const r2 = port.readable!.getReader({ mode: 'byob' });
    const got: number[] = [];
    while (got.length < 3) {
      const { value } = await r2.read(new Uint8Array(3 - got.length));
      got.push(...value!);
    }
    r2.releaseLock();
    expect(got).toEqual([0x55, 0xaa, 0x01]);
  });

  it('answers a pending BYOB read with the bytes that arrive', async () => {
    const { dev, port } = await opened();
    const r = port.readable!.getReader({ mode: 'byob' });
    const read = r.read(new Uint8Array(4));
    await dev.deliver([1, 2]);
    expect([...(await read).value!]).toEqual([1, 2]);
  });

  it('writes in order, split at the packet size', async () => {
    const { dev, port } = await opened();
    const w = port.writable!.getWriter();
    const big = Uint8Array.from({ length: 70 }, (_, i) => i);
    await Promise.all([w.write(new Uint8Array([0x55, 0x80])), w.write(big), w.write(new Uint8Array([0x99]))]);
    expect(dev.out.map((c) => c.byteLength)).toEqual([2, 32, 32, 6, 1]);
    expect(dev.out.flatMap((c) => [...c])).toEqual([0x55, 0x80, ...big, 0x99]);
  });

  it('stops the read loop on readable.cancel()', async () => {
    const { dev, port } = await opened();
    await tick();
    expect(dev.inCalls).toBe(IN_FLIGHT);
    await port.readable!.cancel();
    await dev.deliver([1]);
    await tick();
    expect(dev.inCalls).toBe(IN_FLIGHT);
  });

  it('keeps several reads in flight, so the CH340 FIFO is drained without a JS round trip (hardware check 3.1)', async () => {
    const { dev, port } = await opened();
    await tick();
    expect(IN_FLIGHT).toBeGreaterThan(1);
    expect(dev.inCalls).toBe(IN_FLIGHT);
    // Packets complete in submission order; each completion submits one more.
    for (let i = 0; i < 2 * IN_FLIGHT; i++) await dev.deliver([i]);
    expect(dev.inCalls).toBe(3 * IN_FLIGHT);
    const r = port.readable!.getReader({ mode: 'byob' });
    const got: number[] = [];
    while (got.length < 2 * IN_FLIGHT) got.push(...(await r.read(new Uint8Array(2 * IN_FLIGHT - got.length))).value!);
    expect(got).toEqual(Array.from({ length: 2 * IN_FLIGHT }, (_, i) => i));
  });
});

describe('CH340 break (task 1.3, design D3)', () => {
  it('keeps unawaited setSignals calls in order, one transfer at a time', async () => {
    const { dev, port } = await opened();
    dev.control = [];
    // As sendDoubleBreak: setSignals is fired without awaiting.
    const calls = [true, false, true, false].map((b) => port.setSignals({ break: b }));
    await Promise.all(calls);
    expect(dev.overlap).toBe(false);
    const writes = dev.control.filter((c) => c.dir === 'out');
    expect(dev.control.map((c) => c.dir)).toEqual(['in', 'out', 'in', 'out', 'in', 'out', 'in', 'out']);
    expect(dev.control.every((c) => c.value === 0x1805)).toBe(true);
    // on: NBREAK cleared and TX disabled; off: both set again.
    expect(writes.map((c) => c.index)).toEqual([0xfe | ((LCR_8E2 & ~0x40) << 8), 0xff | (LCR_8E2 << 8), 0xfe | ((LCR_8E2 & ~0x40) << 8), 0xff | (LCR_8E2 << 8)]);
  });

  it('refuses DTR and RTS', async () => {
    const { port } = await opened();
    await expect(port.setSignals({ dataTerminalReady: true })).rejects.toThrow(/only the break/);
  });
});

describe('CH340 close, unplug and errors (task 1.4, design D4, D5)', () => {
  it('close() releases the interface and closes the device', async () => {
    const { dev, port } = await opened();
    await port.close();
    expect(dev.claimed).toBe(false);
    expect(dev.opened).toBe(false);
    expect(port.readable).toBeNull();
    expect(port.writable).toBeNull();
  });

  it('can be opened again after close()', async () => {
    const { dev, port } = await opened();
    await port.close();
    await port.open(UPDI);
    expect(dev.claimed).toBe(true);
  });

  it('errors both streams on a disconnect event for its device', async () => {
    const events = new FakeUsbEvents();
    const { dev, port } = await opened(new FakeCh340(), events);
    const reader = port.readable!.getReader({ mode: 'byob' });
    const read = reader.read(new Uint8Array(1));
    events.unplug({ other: true });
    await tick();
    events.unplug(dev);
    await expect(read).rejects.toMatchObject({ name: 'NetworkError' });
    await expect(port.writable!.getWriter().write(new Uint8Array([1]))).rejects.toMatchObject({ name: 'NetworkError' });
    await port.close();
    expect(events.listeners.size).toBe(0);
  });

  it('errors both streams when a transfer fails with NotFoundError', async () => {
    const { dev, port } = await opened();
    const reader = port.readable!.getReader({ mode: 'byob' });
    const read = reader.read(new Uint8Array(1));
    await dev.unplugIn();
    await expect(read).rejects.toMatchObject({ name: 'NetworkError' });
    await expect(port.writable!.getWriter().write(new Uint8Array([1]))).rejects.toMatchObject({ name: 'NetworkError' });
  });

  it('a write that fails with NotFoundError errors the readable too', async () => {
    const { dev, port } = await opened();
    const reader = port.readable!.getReader({ mode: 'byob' });
    const read = reader.read(new Uint8Array(1));
    dev.fail.transfer = 'NotFoundError';
    await expect(port.writable!.getWriter().write(new Uint8Array([1]))).rejects.toMatchObject({ name: 'NetworkError' });
    await expect(read).rejects.toMatchObject({ name: 'NetworkError' });
  });

  for (const [step, name] of [['open', 'SecurityError'], ['open', 'NetworkError'], ['claim', 'NetworkError'], ['claim', 'InvalidStateError']] as const) {
    it(`a ${name} from ${step} becomes the adapter error`, async () => {
      const dev = new FakeCh340();
      dev.fail[step] = name;
      const err = await new Ch340Port(dev).open(UPDI).catch((e) => e);
      expect(err).toBeInstanceOf(AdapterError);
      expect(err.message).toBe(CH340_OPEN_FAILED);
      expect(dev.opened).toBe(false);
    });
  }

  it('reaches the workflow as the adapter error through UpdiProgrammer.connect', async () => {
    const dev = new FakeCh340();
    dev.fail.claim = 'NetworkError';
    const err = await new UpdiProgrammer(new Ch340Port(dev) as unknown as SerialPort).connect().catch((e) => e);
    expect(err).toBeInstanceOf(AdapterError);
    expect(err.message).toBe(CH340_OPEN_FAILED);
  });
});

describe('CH340 under WebUPDI (hardware check 3.1: no echo after the first break)', () => {
  it('sends a write only after the control transfers asked for before it', async () => {
    const dev = new LoopbackCh340();
    const port = new Ch340Port(dev);
    await port.open(UPDI);
    // setSignals not awaited, then a write: the write must not overtake "break off".
    void port.setSignals({ break: true });
    void port.setSignals({ break: false });
    const w = port.writable!.getWriter();
    await w.write(new Uint8Array([0x55]));
    const r = port.readable!.getReader({ mode: 'byob' });
    const got: number[] = [];
    while (got.length < 2) got.push(...(await r.read(new Uint8Array(2 - got.length))).value!);
    expect(got).toEqual([0x00, 0x55]);
  });

  it('gets the echo of the first UPDI command after the physical init break', async () => {
    const phy = new UpdiPhysical(new Ch340Port(new LoopbackCh340()) as unknown as SerialPort, 115200, 300);
    await phy.waitForInit();
    await expect(phy.send(new Uint8Array([0x55, 0xc3, 0x08]))).resolves.toBeUndefined();
  });
});
