/**
 * Development only (ch340-debug.html; not part of any build): checks a CH340 over WebUSB layer by
 * layer, for add-android-updi-webusb task 3.1. Every UPDI adapter loops TX back to RX, so each
 * byte sent must come back as an echo, with or without a light.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import { CH340_FILTER, CH341, Ch340Port, IN_FLIGHT, LCR_8E2, ch341Divisor } from './workflow/ch340-port';
import { UpdiPhysical } from '../vendor/webupdi/serialupdi/physical';
import { UpdiApplication } from '../vendor/webupdi/serialupdi/application';

const logEl = document.getElementById('log')!;
const t0 = performance.now();
function log(...parts: unknown[]): void {
  const line = `${(performance.now() - t0).toFixed(0).padStart(6)} ms  ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`;
  logEl.textContent += line + '\n';
  console.log(line);
}
const hex = (b: ArrayLike<number>) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function step<T>(name: string, fn: () => Promise<T>): Promise<T | undefined> {
  try {
    const r = await fn();
    log(`ok   ${name}`, r === undefined ? '' : r);
    return r;
  } catch (e) {
    log(`FAIL ${name}`, `${(e as Error).name}: ${(e as Error).message}`);
    return undefined;
  }
}

async function device(): Promise<any> {
  const usb = (navigator as any).usb;
  if (!usb) throw new Error('no navigator.usb (WebUSB) on this page');
  const granted = (await usb.getDevices()).filter((d: any) => d.vendorId === CH340_FILTER.vendorId && d.productId === CH340_FILTER.productId);
  log('granted CH340 devices:', granted.length);
  return granted[0] ?? usb.requestDevice({ filters: [CH340_FILTER] });
}

/** Raw layer: control and bulk transfers without the port class. */
async function raw(d: any): Promise<void> {
  log('--- A: raw WebUSB ---');
  log('device', { product: d.productName, manufacturer: d.manufacturerName, serialNumber: d.serialNumber ?? null, usbVersion: `${d.usbVersionMajor}.${d.usbVersionMinor}`, deviceVersion: `${d.deviceVersionMajor}.${d.deviceVersionMinor}.${d.deviceVersionSubminor}`, opened: d.opened });
  if (!d.opened) await step('open', () => d.open());
  if (d.configuration === null) await step('selectConfiguration(1)', () => d.selectConfiguration(1));
  await step('claimInterface(0)', () => d.claimInterface(0));
  for (const i of d.configuration?.interfaces ?? []) {
    log('interface', i.interfaceNumber, 'claimed', i.claimed, i.alternate.endpoints.map((e: any) => `${e.type} ${e.direction} #${e.endpointNumber} (${e.packetSize})`));
  }
  const ctlIn = async (request: number, value: number, index = 0, length = 2) => {
    const r = await d.controlTransferIn({ requestType: 'vendor', recipient: 'device', request, value, index }, length);
    return `${r.status} [${r.data ? hex(new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength)) : ''}]`;
  };
  const ctlOut = async (request: number, value: number, index: number) => {
    const r = await d.controlTransferOut({ requestType: 'vendor', recipient: 'device', request, value, index });
    return r.status;
  };
  const regs = async (label: string) => {
    log(label, {
      'break/lcr (0x1805)': await ctlIn(CH341.REQ_READ_REG, 0x1805).catch((e) => e.message),
      'prescaler/divisor (0x1312)': await ctlIn(CH341.REQ_READ_REG, 0x1312).catch((e) => e.message),
      'lcr/lcr2 (0x2518)': await ctlIn(CH341.REQ_READ_REG, 0x2518).catch((e) => e.message),
    });
  };
  await step('read version', () => ctlIn(CH341.REQ_READ_VERSION, 0));
  await step('serial init', () => ctlOut(CH341.REQ_SERIAL_INIT, 0, 0));
  await step('divisor 115200', () => ctlOut(CH341.REQ_WRITE_REG, 0x1312, ch341Divisor(115200) | 0x80));
  await step('lcr 8E2', () => ctlOut(CH341.REQ_WRITE_REG, 0x2518, LCR_8E2));
  await step('modem ctrl', () => ctlOut(CH341.REQ_MODEM_CTRL, ~(CH341.BIT_DTR | CH341.BIT_RTS) & 0xffff, 0));
  await regs('registers after init');

  // One persistent bulk-IN loop that collects everything.
  const got: number[] = [];
  let running = true;
  const loop = (async () => {
    while (running) {
      try {
        const r = await d.transferIn(2, 32);
        if (r.data?.byteLength) got.push(...new Uint8Array(r.data.buffer, r.data.byteOffset, r.data.byteLength));
        if (r.status !== 'ok') log('transferIn status', r.status);
      } catch (e) {
        if (running) log('transferIn error', `${(e as Error).name}: ${(e as Error).message}`);
        return;
      }
    }
  })();
  const echo = async (label: string, bytes: number[], wait = 300) => {
    got.length = 0;
    const r = await d.transferOut(2, new Uint8Array(bytes));
    await sleep(wait);
    log(`${label}: sent [${hex(bytes)}] (${r.status}, ${r.bytesWritten} B) → received [${hex(got)}]`);
  };
  await echo('echo 1', [0x55, 0xc3, 0x08]);
  await echo('echo 2', [0x55]);
  // Break as ch341_break_ctl: read-modify-write of the break/LCR pair.
  const brk = async (on: boolean) => {
    const r = await d.controlTransferIn({ requestType: 'vendor', recipient: 'device', request: CH341.REQ_READ_REG, value: 0x1805, index: 0 }, 2);
    const b = new Uint8Array(r.data.buffer, r.data.byteOffset, 2);
    let lo = b[0];
    let hi = b[1];
    if (on) { lo &= ~1; hi &= ~0x40; } else { lo |= 1; hi |= 0x40; }
    return ctlOut(CH341.REQ_WRITE_REG, 0x1805, lo | (hi << 8));
  };
  await step('break on', () => brk(true));
  await regs('registers in break');
  await sleep(25);
  await step('break off', () => brk(false));
  await regs('registers after break');
  await echo('echo after break', [0x55, 0xc3, 0x08]);
  got.length = 0;
  await sleep(200);
  log('bytes after break settle', `[${hex(got)}]`);
  for (let i = 0; i < 3; i++) {
    got.length = 0;
    const burst = Array.from({ length: 1024 }, (_, k) => k & 0xff);
    await d.transferOut(2, new Uint8Array(burst));
    await sleep(800);
    log(`burst ${i + 1}, ONE read in flight: sent 1024 → received ${got.length}${got.length === 1024 && got.every((b, k) => b === (k & 0xff)) ? ' (all, in order)' : ' (LOST OR WRONG)'}`);
  }
  running = false;
  await step('releaseInterface(0)', () => d.releaseInterface(0));
  await loop;
  await step('close', () => d.close());
}

/** Port layer: Ch340Port streams, as WebUPDI uses them. */
async function port(d: any): Promise<void> {
  log('--- B: Ch340Port streams ---');
  const p = new Ch340Port(d, (navigator as any).usb);
  if (await step('port.open 115200 8E2', () => p.open({ baudRate: 115200, parity: 'even', stopBits: 2 })) === undefined && !p.readable) return;
  const readFor = async (n: number, ms: number) => {
    const reader = p.readable!.getReader({ mode: 'byob' });
    const out: number[] = [];
    try {
      while (out.length < n) {
        const r = await Promise.race([reader.read(new Uint8Array(n - out.length)), sleep(ms).then(() => null)]);
        if (!r) break;
        if (r.done) { log('readable done'); break; }
        out.push(...r.value!);
      }
    } finally {
      reader.releaseLock();
    }
    return out;
  };
  const w = p.writable!.getWriter();
  await step('write [55 c3 08]', () => w.write(new Uint8Array([0x55, 0xc3, 0x08])));
  w.releaseLock();
  log('stream echo', `[${hex(await readFor(3, 1000))}]`);
  log('stream read with nothing to read (expect timeout)', `[${hex(await readFor(1, 300))}]`);
  const w2 = p.writable!.getWriter();
  await step('write [55] after a timed-out reader', () => w2.write(new Uint8Array([0x55])));
  w2.releaseLock();
  log('stream echo after timed-out reader', `[${hex(await readFor(1, 1000))}]`);
  await step('setSignals break on', () => p.setSignals({ break: true }));
  await sleep(25);
  await step('setSignals break off', () => p.setSignals({ break: false }));
  log('stream bytes after break', `[${hex(await readFor(4, 300))}]`);
  const w3 = p.writable!.getWriter();
  await step('write [55 c3 08] after break', () => w3.write(new Uint8Array([0x55, 0xc3, 0x08])));
  w3.releaseLock();
  log('stream echo after break', `[${hex(await readFor(3, 1000))}]`);
  for (let i = 0; i < 3; i++) {
    const burst = Array.from({ length: 1024 }, (_, k) => k & 0xff);
    const wb = p.writable!.getWriter();
    const writing = wb.write(new Uint8Array(burst));
    const back = await readFor(1024, 1500);
    await writing;
    wb.releaseLock();
    log(`burst ${i + 1}, port (${IN_FLIGHT} reads in flight): sent 1024 → received ${back.length}${back.length === 1024 && back.every((b, k) => b === (k & 0xff)) ? ' (all, in order)' : ' (LOST OR WRONG)'}`);
  }
  await step('port.close', () => p.close());
}

/** WebUPDI layer: physical init (break) and the full application. */
async function updi(d: any): Promise<void> {
  log('--- C: WebUPDI ---');
  const p1 = new Ch340Port(d, (navigator as any).usb);
  const phy = new UpdiPhysical(p1 as unknown as SerialPort, 115200, 1000);
  await step('physical init (open + break)', () => phy.waitForInit());
  await step('send STCS CTRLB', () => phy.send(new Uint8Array([0x55, 0xc3, 0x08])));
  await step('destroy', () => phy.destroy());
  const p2 = new Ch340Port(d, (navigator as any).usb);
  const app = new UpdiApplication(p2 as unknown as SerialPort, 115200, { nvmctrlAddress: 0x1000, sigrowAddress: 0x1100, syscfgAddress: 0x0f00 }, 1000);
  await step('application init', () => app.init());
  await step('read SIB', async () => {
    const sib = await app.readDeviceInfo();
    return sib ? { family: sib.family, nvm: sib.NVM } : null;
  });
  // Read-only: the whole flash, as the backup does (tinyAVR: 16 KiB at 0x8000 in data space).
  {
    await step("enter programming mode", () => app.enterProgmode());
    await step('read 16 KiB flash in 256-byte reads', async () => {
      const t = performance.now();
      let n = 0;
      for (let a = 0x8000; a < 0xc000; a += 256) {
        const chunk = await app.readData(a, 256);
        if (chunk.length !== 256) throw new Error(`short read at 0x${a.toString(16)}: ${chunk.length} bytes after ${n}`);
        n += chunk.length;
      }
      return `${n} bytes in ${((performance.now() - t) / 1000).toFixed(1)} s`;
    });
    await step('leave programming mode', () => app.leaveProgmode());
  }
  await step('close', () => p2.close());
}

document.getElementById('run')!.addEventListener('click', async () => {
  logEl.textContent = '';
  log('userAgent', navigator.userAgent);
  const d = await step('choose device', device);
  if (!d) return;
  await raw(d);
  await port(d);
  await updi(d);
  log('done');
});

document.getElementById('copy')!.addEventListener('click', () => {
  void navigator.clipboard.writeText(logEl.textContent ?? '').then(() => log('(log copied)'));
});
