/**
 * Intel HEX reading and writing.
 *
 * Writing is used for backups (design D7): flash, EEPROM, fuses and user row are each
 * written at offset 0, which matches avrdude's `-U <mem>:r:file:i` output and can be
 * written back with avrdude or this page.
 */

export interface HexImage {
  /** Lowest address with data. */
  address: number;
  /** Contiguous bytes from `address`; gaps are filled with 0xFF. */
  data: Uint8Array;
}

function hex2(n: number): string {
  return n.toString(16).toUpperCase().padStart(2, '0');
}

function record(type: number, address: number, payload: ArrayLike<number>): string {
  let sum = payload.length + ((address >> 8) & 0xff) + (address & 0xff) + type;
  let body = '';
  for (let i = 0; i < payload.length; i++) {
    sum += payload[i];
    body += hex2(payload[i]);
  }
  const checksum = (-sum) & 0xff;
  return `:${hex2(payload.length)}${hex2((address >> 8) & 0xff)}${hex2(address & 0xff)}${hex2(type)}${body}${hex2(checksum)}`;
}

export function toIntelHex(data: Uint8Array, baseAddress = 0, bytesPerRecord = 16): string {
  const lines: string[] = [];
  let upper = 0;
  let offset = 0;
  while (offset < data.length) {
    const addr = baseAddress + offset;
    const hi = addr >>> 16;
    if (hi !== upper) {
      lines.push(record(0x04, 0, [(hi >> 8) & 0xff, hi & 0xff]));
      upper = hi;
    }
    // Do not let one record cross a 64 KiB boundary.
    const room = 0x10000 - (addr & 0xffff);
    const len = Math.min(bytesPerRecord, data.length - offset, room);
    lines.push(record(0x00, addr & 0xffff, data.subarray(offset, offset + len)));
    offset += len;
  }
  lines.push(':00000001FF');
  return lines.join('\n') + '\n';
}

/** The data bytes of an Intel HEX file by address, as written (no gap filling). */
export function parseIntelHexBytes(text: string): Map<number, number> {
  const bytes = new Map<number, number>();
  let upper = 0;
  let sawEof = false;
  const lines = text.split(/\r?\n/);
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln].trim();
    if (line === '') continue;
    if (!line.startsWith(':') || line.length < 11 || line.length % 2 === 0) {
      throw new Error(`Invalid Intel HEX record on line ${ln + 1}`);
    }
    const raw: number[] = [];
    for (let i = 1; i < line.length; i += 2) {
      const b = parseInt(line.slice(i, i + 2), 16);
      if (Number.isNaN(b)) throw new Error(`Invalid hex digits on line ${ln + 1}`);
      raw.push(b);
    }
    const count = raw[0];
    if (raw.length !== count + 5) throw new Error(`Wrong record length on line ${ln + 1}`);
    if (raw.reduce((a, b) => a + b, 0) & 0xff) throw new Error(`Bad checksum on line ${ln + 1}`);
    const addr = (raw[1] << 8) | raw[2];
    const type = raw[3];
    const payload = raw.slice(4, 4 + count);
    if (type === 0x00) {
      for (let i = 0; i < count; i++) bytes.set(upper + addr + i, payload[i]);
    } else if (type === 0x01) {
      sawEof = true;
      break;
    } else if (type === 0x02) {
      upper = ((payload[0] << 8) | payload[1]) << 4;
    } else if (type === 0x04) {
      upper = ((payload[0] << 8) | payload[1]) * 0x10000;
    }
    // 0x03 / 0x05 (start address) carry no data.
  }
  if (!sawEof) throw new Error('Intel HEX file has no end-of-file record');
  return bytes;
}

export function parseIntelHex(text: string): HexImage {
  const bytes = parseIntelHexBytes(text);
  if (bytes.size === 0) return { address: 0, data: new Uint8Array(0) };
  let min = Infinity;
  let max = -Infinity;
  for (const a of bytes.keys()) {
    if (a < min) min = a;
    if (a > max) max = a;
  }
  const data = new Uint8Array(max - min + 1).fill(0xff);
  for (const [a, v] of bytes) data[a - min] = v;
  return { address: min, data };
}
