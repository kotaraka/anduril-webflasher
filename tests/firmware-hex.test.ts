import { describe, expect, it } from 'vitest';
import { compareHex, parseFirmwareHex } from '../src/lib/firmware-hex';
import { toIntelHex } from '../src/lib/ihex';
import { hexOf } from './session-helpers';

const MAX = 0x8000;
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
/** A firmware image holding `version` as its version string (or none). */
const firmware = (version?: string) => {
  const img = new Uint8Array(1024).fill(0x0c);
  if (version) img.set(ascii(version), 200);
  return img;
};

describe('parseFirmwareHex (add-widget-flash 1.2)', () => {
  it.each([
    ['text that is not Intel HEX', 'hello', /not Intel HEX/],
    ['an empty file', '', /not Intel HEX/],
    ['a file with only the end record', ':00000001FF\n', /no data/],
    ['a record past every flash', toIntelHex(new Uint8Array(4).fill(1), MAX), /beyond the flash/],
  ])('refuses %s', (_what, text, problem) => {
    const r = parseFirmwareHex(text, MAX);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.problem).toMatch(problem);
  });

  it('refuses something that is neither text nor bytes', () => {
    expect(parseFirmwareHex(42 as never, MAX).ok).toBe(false);
  });

  it('reads text and file bytes to the same image from address 0', () => {
    const data = new Uint8Array(300).map((_, i) => i & 0xff);
    const text = toIntelHex(data, 16);
    const a = parseFirmwareHex(text, MAX);
    const b = parseFirmwareHex(ascii(text), MAX);
    expect(a).toEqual(b);
    if (!a.ok) throw new Error(a.problem);
    expect(a.image.length).toBe(316);
    expect(a.image.subarray(0, 16).every((x) => x === 0xff)).toBe(true);
    expect(a.image.subarray(16)).toEqual(data);
  });

  it('accepts a catalog hex whose last byte is just below the limit', () => {
    const img = hexOf('r2026-12-11', 'sofirn-sp10-pro');
    const r = parseFirmwareHex(toIntelHex(img), img.length);
    expect(r.ok).toBe(true);
  });
});

describe('compareHex (add-widget-flash 1.3)', () => {
  const MODELS: Record<string, string> = { '0631': 'attiny1616', '0632': 'attiny1616', '0141': 'attiny85' };
  const known = (m: string) => m in MODELS;
  const mcuOf = (m: string) => MODELS[m] ?? null;
  const cmp = (img: Uint8Array, light: string | null, mcu = 'attiny1616') => compareHex(img, light, mcu, known, mcuOf);

  it('ok: the same known model on its own MCU', () => {
    expect(cmp(firmware('0631.2024-04-20'), '0631')).toEqual({
      outcome: 'ok', hexVersion: '0631.2024-04-20', hexModel: '0631', hexBuild: '2024-04-20', lightModel: '0631', mcu: null,
    });
  });

  it('ok on a catalog hex', () => {
    expect(cmp(hexOf('r2026-12-11', 'sofirn-sp10-pro'), '0631').outcome).toBe('ok');
  });

  it('missing: no version string, or several', () => {
    expect(cmp(firmware(), '0631')).toMatchObject({ outcome: 'missing', hexVersion: null });
    const two = firmware('0631.2024-04-20');
    two.set(ascii('0632.2024-04-20'), 600);
    expect(cmp(two, '0631').outcome).toBe('missing');
  });

  it('unknown-model: a model the catalog does not have', () => {
    expect(cmp(firmware('9999.2024-04-20'), '0631')).toMatchObject({ outcome: 'unknown-model', hexModel: '9999', mcu: null });
  });

  it('other-model: another known model', () => {
    expect(cmp(firmware('0632.2024-04-20'), '0631')).toMatchObject({ outcome: 'other-model', hexModel: '0632', lightModel: '0631' });
  });

  it('other-model: a light without a version string', () => {
    expect(cmp(firmware('0631.2024-04-20'), null)).toMatchObject({ outcome: 'other-model', lightModel: null });
  });

  it('reports a known model whose catalog MCU is not the detected one', () => {
    expect(cmp(firmware('0141.2024-04-20'), '0631')).toMatchObject({ outcome: 'other-model', mcu: { catalog: 'attiny85', detected: 'attiny1616' } });
    expect(cmp(firmware('0631.2024-04-20'), '0631', 'attiny85')).toMatchObject({ outcome: 'ok', mcu: { catalog: 'attiny1616', detected: 'attiny85' } });
  });
});
