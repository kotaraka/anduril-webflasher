/**
 * Programmer over the vendored WebUPDI stack (serial UPDI via Web Serial).
 * Uses only public UpdiApplication methods; see vendor/webupdi/UPSTREAM.md.
 */
import { UpdiApplication } from '../../vendor/webupdi/serialupdi/application';
import type { Mcu } from '../lib/mcu';
import { eepromChunks, MEMORY_MAPS, regionOf, SIGROW_ADDRESS, type Section } from './memory-map';
import { AdapterError, NoDeviceError, type ConnectResult, type Programmer } from './programmer';

const NVMCTRL_ADDRESS = 0x1000;
const SYSCFG_ADDRESS = 0x0f00;
/** UPDI REPEAT can move at most 256 bytes per transfer. */
const MAX_READ = 256;

/**
 * Time a serial port is left closed before it is opened again. A CH340 UPDI adapter on Windows (Chrome) closed
 * and at once reopened lost the device: "No echo received for UPDI command: NetworkError: The device has been
 * lost.", or the adapter vanished from the browser until its USB cable was replugged. A reopen pressed by hand,
 * seconds after the close, always worked (docs/hardware-log.md, 2026-12-13 and 2026-12-18).
 */
export const REOPEN_GAP_MS = 1500;
/** When each port was last closed (per port object: Chrome keeps one object per adapter, even across a replug). */
const closedAt = new WeakMap<object, number>();
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface UpdiOptions {
  baud?: number;
  /** Serial read timeout in ms. */
  timeoutMs?: number;
}

export class UpdiProgrammer implements Programmer {
  readonly protocol = 'updi' as const;
  private app: UpdiApplication | null = null;
  /**
   * The adapter unplugged while the port is open: close it at once. A port left open over a replug (Chrome, Windows,
   * CH340) failed its next open, the read after the replug ("The device has been lost"), and only a second replug
   * helped (docs/hardware-log.md, 2026-12-18). The next operation then finds no connection and opens the port anew.
   */
  private readonly onLost = () => {
    this.app = null;
    void this.closePort();
  };

  constructor(private port: SerialPort, private opts: UpdiOptions = {}) {}

  /** Web Serial fires `disconnect` at the port (the Android CH340 port is not an event target). */
  private get events(): EventTarget | null {
    const p = this.port as unknown as Partial<EventTarget>;
    return typeof p.addEventListener === 'function' ? this.port as unknown as EventTarget : null;
  }

  private get a(): UpdiApplication {
    if (!this.app) throw new Error('Not connected');
    return this.app;
  }

  async connect(): Promise<ConnectResult> {
    const since = closedAt.get(this.port);
    if (since !== undefined) {
      const wait = REOPEN_GAP_MS - (Date.now() - since);
      if (wait > 0) await sleep(wait);
    }
    const app = new UpdiApplication(
      this.port,
      this.opts.baud ?? 115200,
      { nvmctrlAddress: NVMCTRL_ADDRESS, sigrowAddress: SIGROW_ADDRESS, syscfgAddress: SYSCFG_ADDRESS },
      this.opts.timeoutMs ?? 1000,
    );
    try {
      await app.init();
    } catch (e) {
      await this.closePort();
      // The CH340 over WebUSB says itself why it could not be opened (add-android-updi-webusb D5).
      if (e instanceof AdapterError) throw e;
      throw new Error(`Could not open the serial port: ${(e as Error).message}`);
    }
    this.app = app;
    this.events?.addEventListener('disconnect', this.onLost);

    let sib;
    try {
      sib = await app.readDeviceInfo();
    } catch (e) {
      throw new NoDeviceError(`No UPDI device answered (${(e as Error).message})`);
    }
    if (!sib) throw new NoDeviceError();

    try {
      await app.enterProgmode();
    } catch (e) {
      // A locked part refuses NVM programming mode and keeps LOCKSTATUS set.
      const unlocked = await app.waitUnlocked(50).catch(() => true);
      if (!unlocked) return { protocol: 'updi', family: sib.family, nvm: sib.NVM, locked: true, signature: null };
      throw e;
    }
    const signature = await app.readData(SIGROW_ADDRESS, 3);
    return { protocol: 'updi', family: sib.family, nvm: sib.NVM, locked: false, signature };
  }

  /** A section maps to its data-space address (same reads on the wire as before add-isp-usbasp). */
  async readSection(section: Section, mcu: Mcu, offset: number, size: number): Promise<Uint8Array> {
    return this.read(regionOf(MEMORY_MAPS[mcu], section).address + offset, size);
  }

  async readSerial(mcu: Mcu): Promise<Uint8Array | null> {
    const r = MEMORY_MAPS[mcu].serial;
    return r ? this.read(r.address, r.size) : null;
  }

  /** Read `size` bytes from data space. */
  async read(address: number, size: number): Promise<Uint8Array> {
    const out = new Uint8Array(size);
    for (let off = 0; off < size; off += MAX_READ) {
      const n = Math.min(MAX_READ, size - off);
      const chunk = await this.a.readData(address + off, n);
      if (chunk.length !== n) throw new Error(`Short read at 0x${(address + off).toString(16)} (${chunk.length}/${n} bytes)`);
      out.set(chunk, off);
    }
    return out;
  }

  async chipErase(): Promise<void> {
    // Chip erase by UPDI key (same as WebUPDI's "Unlock"); works on locked and unlocked parts.
    // unlock() waits until the erase has finished (local patch, vendor/webupdi/UPSTREAM.md).
    await this.a.unlock();
    await this.a.enterProgmode();
  }

  async readSignature(): Promise<Uint8Array> {
    return this.a.readData(SIGROW_ADDRESS, 3);
  }

  async writeFlashPage(address: number, page: Uint8Array): Promise<void> {
    await this.a.writeFlash(address, page);
  }

  async writeEeprom(mcu: Mcu, offset: number, data: Uint8Array): Promise<void> {
    const map = MEMORY_MAPS[mcu];
    const base = regionOf(map, 'eeprom').address;
    for (const c of eepromChunks(offset, data, map.eepromPageSize)) await this.a.writeEeprom(base + c.offset, c.bytes);
  }

  async disconnect(): Promise<void> {
    if (this.app) {
      try {
        await this.app.leaveProgmode();
      } catch {
        // connection may already be gone
      }
    }
    this.app = null;
    await this.closePort();
  }

  private async closePort(): Promise<void> {
    this.events?.removeEventListener('disconnect', this.onLost);
    try { await this.port.readable?.cancel(); } catch { /* already cancelled */ }
    try { await this.port.writable?.abort(); } catch { /* already aborted */ }
    // only a close that happened counts: closing an already closed port starts no wait
    try { await this.port.close(); closedAt.set(this.port, Date.now()); } catch { /* already closed */ }
  }
}
