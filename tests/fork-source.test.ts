import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseForkSource } from '../scripts/fork-lib';

const SHA = 'ab'.repeat(32);
const base = () => ({
  id: 'demo', name: 'demo/anduril', repository: 'https://example.org/demo/anduril.git', page: 'https://example.org/lume/',
  hex: [{ url: 'https://example.org/hex/a.hex', sha256: SHA }],
});
const parse = (o: unknown) => parseForkSource(JSON.stringify(o), 'demo.json');

describe('parseForkSource', () => {
  it('reads a valid definition', () => {
    expect(parse(base())).toEqual(base());
  });

  it('reads the checked-in loneoceans source', () => {
    const s = parseForkSource(readFileSync(join(import.meta.dirname, '../scripts/forks/loneoceans.json'), 'utf8'));
    expect(s).toMatchObject({ id: 'loneoceans', name: 'loneoceans/anduril' });
    expect(s.hex).toHaveLength(15);
    expect(s.hex.filter((h) => h.buildCommit).map((h) => h.buildCommit).sort()).toEqual(['721ca98', ...Array(5).fill('e1917f5')]);
  });

  it.each(['id', 'name', 'repository', 'page'])('refuses a missing %s', (k) => {
    const o: Record<string, unknown> = base();
    delete o[k];
    expect(() => parse(o)).toThrow(`demo.json: missing or empty "${k}"`);
  });

  it('refuses a hex without sha256', () => {
    expect(() => parse({ ...base(), hex: [{ url: 'https://example.org/hex/a.hex' }] })).toThrow('hex[0]: missing or empty "sha256"');
  });

  it('refuses a bad SHA-256 string', () => {
    expect(() => parse({ ...base(), hex: [{ url: 'https://example.org/hex/a.hex', sha256: SHA.toUpperCase() }] })).toThrow(/sha256 is not 64 lowercase hex/);
    expect(() => parse({ ...base(), hex: [{ url: 'https://example.org/hex/a.hex', sha256: 'abc' }] })).toThrow(/sha256 is not 64 lowercase hex/);
  });

  it('refuses a duplicate URL', () => {
    const h = { url: 'https://example.org/hex/a.hex', sha256: SHA };
    expect(() => parse({ ...base(), hex: [h, { ...h, sha256: 'cd'.repeat(32) }] })).toThrow('hex[1]: duplicate URL https://example.org/hex/a.hex');
  });

  it('refuses a buildCommit that is not a hash', () => {
    expect(() => parse({ ...base(), hex: [{ ...base().hex[0], buildCommit: 'main', reason: 'x' }] })).toThrow('buildCommit is not a commit hash: main');
  });

  it('refuses a buildCommit without reason, and a reason without buildCommit', () => {
    expect(() => parse({ ...base(), hex: [{ ...base().hex[0], buildCommit: 'e1917f5' }] })).toThrow(/buildCommit e1917f5 needs a reason/);
    expect(() => parse({ ...base(), hex: [{ ...base().hex[0], reason: 'x' }] })).toThrow('"reason" without "buildCommit"');
  });

  it('refuses an unsafe id and a non-https repository', () => {
    expect(() => parse({ ...base(), id: '../x' })).toThrow(/lowercase letters/);
    expect(() => parse({ ...base(), repository: 'http://example.org/x.git' })).toThrow(/not an https URL/);
  });
});
