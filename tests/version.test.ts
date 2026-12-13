import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decodeModelNumber, extractVersion, parseVersionString, releaseDate } from '../src/lib/version';
import { parseIntelHex } from '../src/lib/ihex';
import { fixture } from './helpers';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const enc = (s: string) => new TextEncoder().encode(s);
const flashWith = (...strings: string[]) => {
  const parts = [new Uint8Array([0x0c, 0x94, 0x31, 0x00])];
  for (const s of strings) parts.push(enc(s), new Uint8Array([0x00, 0xff, 0x12]));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

describe('extractVersion', () => {
  it('reads MODEL.0.<hash> of a build without release tags (loneoceans fork)', () => {
    const r = extractVersion(flashWith('0461.0.7b19a51'));
    expect(r.status).toBe('found');
    if (r.status !== 'found') return;
    expect(r.version).toMatchObject({ raw: '0461.0.7b19a51', modelNumber: '0461', buildDate: '0.7b19a51', commit: '7b19a51', isDevBuild: false });
  });

  it('does not take a dotted date for a commit build', () => {
    const r = extractVersion(flashWith('0453.2026-10-26'));
    expect(r.status === 'found' && r.version.commit).toBe(undefined);
  });

  it('finds 0453.2026-10-26 in the fireflies-lume10 release hex', () => {
    const { data } = parseIntelHex(fixture('r2026-10-26', 'anduril.r2026-10-26.fireflies-lume10.hex'));
    const r = extractVersion(data);
    expect(r.status).toBe('found');
    if (r.status !== 'found') return;
    expect(r.version).toMatchObject({ modelNumber: '0453', buildDate: '2026-10-26', isDevBuild: false });
  });

  it('decodes a-f encoded as :;<=>? (1632==20 -> 1632dd20)', () => {
    const { data } = parseIntelHex(fixture('r2026-10-26', 'anduril.r2026-10-26.thefreeman-avr32dd20-devkit.hex'));
    const r = extractVersion(data);
    expect(r.status).toBe('found');
    if (r.status !== 'found') return;
    expect(r.version.raw).toBe('1632==20.2026-10-26');
    expect(r.version.modelNumber).toBe('1632dd20');
    expect(decodeModelNumber('0:;<=>?')).toBe('0abcdef');
  });

  it('recognises development builds', () => {
    const r = extractVersion(flashWith('0452.2025-07-07+158#1'));
    expect(r.status).toBe('found');
    if (r.status !== 'found') return;
    expect(r.version).toEqual({
      raw: '0452.2025-07-07+158#1', modelNumber: '0452', buildDate: '2025-07-07', devSuffix: '+158#1', isDevBuild: true,
    });
  });

  it('returns none when no version string exists', () => {
    expect(extractVersion(flashWith('hello', 'Anduril')).status).toBe('none');
    expect(extractVersion(new Uint8Array(0)).status).toBe('none');
  });

  it('returns ambiguous for several distinct strings, ignores duplicates', () => {
    expect(extractVersion(flashWith('0453.2026-10-26', '0453.2026-10-26')).status).toBe('found');
    const r = extractVersion(flashWith('0453.2026-10-26', '0451.2025-01-01'));
    expect(r.status).toBe('ambiguous');
    expect(r.candidates.map((c) => c.modelNumber)).toEqual(['0453', '0451']);
  });

  it('does not start a match in the middle of a longer run of model characters', () => {
    expect(extractVersion(flashWith('123456789.2026-10-26')).status).toBe('none');
  });

  it('parses release dates from tags', () => {
    expect(releaseDate('r2026-10-26')).toBe('2026-10-26');
    expect(releaseDate('r2026-09-12+1')).toBe('2026-09-12');
    expect(releaseDate('nightly')).toBeNull();
  });
});

describe('extractVersion: empty flash', () => {
  it('reports an all-0xFF image as empty (DA1K after a failed write, 2026-12-07)', async () => {
    const { createHash } = await import('node:crypto');
    const img = new Uint8Array(0x8000).fill(0xff);
    expect(createHash('sha256').update(img).digest('hex')).toBe('2d864c0b789a43214eee8524d3182075125e5ca2cd527f3582ec87ffd94076bc');
    expect(extractVersion(img)).toEqual({ status: 'empty', candidates: [] });
  });

  it('does not report an image with any non-0xFF byte as empty', () => {
    const img = new Uint8Array(0x8000).fill(0xff);
    img[0x4000] = 0x00;
    expect(extractVersion(img).status).toBe('none');
  });
});

describe('extractVersion: legacy <YYYYMMDD><model> form (add-isp-usbasp, design D7)', () => {
  const known = (...models: string[]) => (m: string) => models.includes(m);

  it('finds 0113 / 2021-12-13 in the Emisar D4v2 (attiny1634) flash read in spike part 2', () => {
    const flash = new Uint8Array(readFileSync(fileURLToPath(new URL('./fixtures/isp/attiny1634-0113-2021-12-13.bin', import.meta.url))));
    const r = extractVersion(flash, known('0111', '0113'));
    expect(r.status).toBe('found');
    if (r.status !== 'found') return;
    expect(r.version).toMatchObject({ raw: '202112130113', modelNumber: '0113', buildDate: '2021-12-13', isDevBuild: false, legacy: true });
  });

  it('rejects an invalid date', () => {
    expect(extractVersion(flashWith('202113130113'), known('0113')).status).toBe('none');
    expect(extractVersion(flashWith('202102300113'), known('0113')).status).toBe('none');
  });

  it('rejects a model that is not in the release', () => {
    expect(extractVersion(flashWith('202112139999'), known('0113')).status).toBe('none');
  });

  it('is off without a model list', () => {
    expect(extractVersion(flashWith('202112130113')).status).toBe('none');
  });

  it('does not match inside a longer run of digits', () => {
    expect(extractVersion(flashWith('12021121301134'), known('0113')).status).toBe('none');
  });

  it('prefers a dotted string over a legacy one', () => {
    const r = extractVersion(flashWith('202112130113', '0113.2023-01-01'), known('0113'));
    expect(r.status).toBe('found');
    if (r.status === 'found') expect(r.version.raw).toBe('0113.2023-01-01');
  });

  it('reports several legacy strings as ambiguous', () => {
    expect(extractVersion(flashWith('202112130113', '202201010111'), known('0111', '0113')).status).toBe('ambiguous');
  });
});

describe('parseVersionString (add-defaults-match 4.2)', () => {
  it('reads both forms', () => {
    expect(parseVersionString('0453.2026-10-26')).toEqual({ modelNumber: '0453', buildDate: '2026-10-26' });
    expect(parseVersionString('1632==20.2026-10-26')).toEqual({ modelNumber: '1632dd20', buildDate: '2026-10-26' });
    expect(parseVersionString('0452.2025-07-07+158#1')).toEqual({ modelNumber: '0452', buildDate: '2025-07-07' });
    expect(parseVersionString('202112130113')).toEqual({ modelNumber: '0113', buildDate: '2021-12-13' });
  });
  it('is null for anything else', () => {
    for (const s of ['', 'x0453.2026-10-26', '0453.2026-10-26 ', '202113130113', '0453']) expect(parseVersionString(s)).toBeNull();
  });
});

describe('parseVersionString (commit form)', () => {
  it('parses 0461.0.7b19a51', () => {
    expect(parseVersionString('0461.0.7b19a51')).toEqual({ modelNumber: '0461', buildDate: '0.7b19a51' });
    expect(parseVersionString('0461.0.xyz')).toBe(null);
  });
});

describe('extractVersion: loneoceans hex files (add-commit-version-string 2.2)', () => {
  const lone = (f: string) => parseIntelHex(fixture('loneoceans', f)).data;
  it.each([
    ['anduril.fireflies-lume-x1-40w-2026-02-18.hex', '0461', '7b19a51'],
    ['anduril.fireflies-lume-x1-avr32dd20-2026-02-18.hex', '0462', '7b19a51'],
    ['anduril.fireflies-e12c-2024-01-20.hex', '0445', 'fb58c40'],
  ])('finds exactly one commit-form string in %s', (file, model, commit) => {
    const r = extractVersion(lone(file));
    expect(r.candidates).toHaveLength(1);
    expect(r.status === 'found' && r.version).toEqual({
      raw: `${model}.0.${commit}`, modelNumber: model, buildDate: `0.${commit}`, commit, isDevBuild: false,
    });
  });

  it('adds no candidate to any release hex in the catalog', () => {
    const root = join(import.meta.dirname, '..', 'public', 'releases');
    let n = 0;
    for (const tag of readdirSync(root)) {
      const dir = join(root, tag, 'hex');
      if (!existsSync(dir)) continue; // layout-only release
      for (const f of readdirSync(dir).filter((x) => x.endsWith('.hex'))) {
        const r = extractVersion(parseIntelHex(readFileSync(join(dir, f), 'utf8')).data);
        expect(r.candidates.filter((c) => c.commit), `${tag}/${f}`).toEqual([]);
        expect(r.status, `${tag}/${f}`).toBe('found');
        n++;
      }
    }
    expect(n).toBeGreaterThan(200);
  });
});

describe('extractVersion: development suffix and commit edges (add-commit-version-string 2.3)', () => {
  it.each([
    ['0461.2023-12-03+158', '+158'],
    ['0461.2023-12-03#1', '#1'],
    ['0461.2023-12-03+158#1', '+158#1'],
  ])('keeps the suffix of %s', (raw, suffix) => {
    const r = extractVersion(flashWith(raw));
    expect(r.status === 'found' && r.version).toEqual({
      raw, modelNumber: '0461', buildDate: '2023-12-03', devSuffix: suffix, isDevBuild: true,
    });
  });

  it('does not count a digit after the suffix as part of it, nor cut the suffix at it', () => {
    // `+158` followed by a non-digit byte is a whole suffix
    const r = extractVersion(Uint8Array.from([...enc('0461.2023-12-03+158'), 0x41, 0x00]));
    expect(r.status === 'found' && r.version.raw).toBe('0461.2023-12-03+158');
  });

  it('reports no string for too short a hash', () => {
    expect(extractVersion(flashWith('0461.0.7b19a')).status).toBe('none');
  });

  it('reports no string for a hash followed by a letter', () => {
    expect(extractVersion(flashWith('0461.0.7b19a51g')).status).toBe('none');
    expect(extractVersion(flashWith('0461.0.7b19a51X')).status).toBe('found');
  });
});

describe('parseVersionString: development suffix (add-commit-version-string 2.3)', () => {
  it('reads every suffix form', () => {
    for (const s of ['+158', '#1', '+158#1']) {
      expect(parseVersionString(`0461.2023-12-03${s}`)).toEqual({ modelNumber: '0461', buildDate: '2023-12-03' });
    }
  });
});
