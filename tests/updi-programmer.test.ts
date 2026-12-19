import { describe, expect, it } from 'vitest';
import { UpdiProgrammer } from '../src/workflow/updi-programmer';
import { MEMORY_MAPS } from '../src/workflow/memory-map';

/** A programmer whose WebUPDI application only logs data-space reads. */
function programmer(): { p: UpdiProgrammer; reads: string[] } {
  const reads: string[] = [];
  const p = new UpdiProgrammer({} as SerialPort);
  (p as unknown as { app: unknown }).app = {
    readData: async (address: number, size: number) => {
      reads.push(`${address.toString(16)}:${size}`);
      return new Uint8Array(size);
    },
  };
  return { p, reads };
}

describe('UpdiProgrammer.readSection (design D2)', () => {
  it('reads each section at its data-space address, as before the change', async () => {
    for (const mcu of ['attiny1616', 'avr32dd20'] as const) {
      const map = MEMORY_MAPS[mcu];
      for (const section of map.sections) {
        const { p, reads } = programmer();
        const r = map.regions[section]!;
        await p.readSection(section, mcu, 0x10, 8);
        expect(reads).toEqual([`${(r.address + 0x10).toString(16)}:8`]);
      }
    }
  });

  it('splits long reads into 256-byte UPDI transfers', async () => {
    const { p, reads } = programmer();
    await p.readSection('flash', 'attiny1616', 0, 600);
    expect(reads).toEqual(['8000:256', '8100:256', '8200:88']);
  });

  it('reads the serial number from the signature row', async () => {
    const { p, reads } = programmer();
    expect(await p.readSerial('attiny1616')).toHaveLength(10);
    expect(reads).toEqual(['1103:10']);
  });

  it('has no lock section on UPDI parts', async () => {
    const { p } = programmer();
    await expect(p.readSection('lock', 'attiny1616', 0, 1)).rejects.toThrow(/no lock section/);
  });
});

describe('UpdiProgrammer.writeEeprom (add-eeprom-editor D6)', () => {
  function writer() {
    const writes: string[] = [];
    const p = new UpdiProgrammer({} as SerialPort);
    (p as unknown as { app: unknown }).app = {
      writeEeprom: async (address: number, data: Uint8Array) => { writes.push(`${address.toString(16)}:${[...data].join(',')}`); },
    };
    return { p, writes };
  }

  it('writes at the EEPROM data-space address, within 32-byte pages on attiny1616', async () => {
    const { p, writes } = writer();
    await p.writeEeprom('attiny1616', 30, Uint8Array.of(1, 2, 3, 4));
    expect(writes).toEqual(['141e:1,2', '1420:3,4']);
  });

  it('writes byte by byte on avr32dd20 (EEPROM page size 1)', async () => {
    const { p, writes } = writer();
    await p.writeEeprom('avr32dd20', 5, Uint8Array.of(7, 8));
    expect(writes).toEqual(['1405:7', '1406:8']);
  });
});

describe('UpdiProgrammer: reopening a port it just closed', () => {
  it('waits REOPEN_GAP_MS after the close before opening the port again', async () => {
    const { REOPEN_GAP_MS } = await import('../src/workflow/updi-programmer');
    const opened: number[] = [];
    const port = {
      readable: null, writable: null,
      open: async () => { opened.push(Date.now()); throw new Error('stop here'); },
      close: async () => undefined,
      setSignals: async () => undefined,
    } as unknown as SerialPort;
    const p = new UpdiProgrammer(port);
    await p.disconnect();
    const closed = Date.now();
    await new UpdiProgrammer(port).connect().catch(() => undefined);
    expect(opened[0] - closed).toBeGreaterThanOrEqual(REOPEN_GAP_MS - 20);
    // a port never closed by us opens at once
    const fresh = { ...port, open: async () => { opened.push(Date.now()); throw new Error('stop'); } } as unknown as SerialPort;
    const t = Date.now();
    await new UpdiProgrammer(fresh).connect().catch(() => undefined);
    expect(opened[1] - t).toBeLessThan(200);
  }, 10_000);
});

describe('UpdiProgrammer: the adapter unplugged while connected', () => {
  it('closes the port at once and is no longer connected', async () => {
    const calls: string[] = [];
    const port = Object.assign(new EventTarget(), {
      readable: null, writable: null,
      close: async () => { calls.push('close'); },
    }) as unknown as SerialPort;
    const p = new UpdiProgrammer(port);
    (p as unknown as { app: unknown }).app = { readData: async () => new Uint8Array(3) };
    // as connect() does once the port is open
    port.addEventListener('disconnect', (p as unknown as { onLost: () => void }).onLost);
    port.dispatchEvent(new Event('disconnect'));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(['close']);
    await expect(p.readSignature()).rejects.toThrow('Not connected');
    // closed: a second unplug event does nothing
    port.dispatchEvent(new Event('disconnect'));
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).toEqual(['close']);
  });
});
