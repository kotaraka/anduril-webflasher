import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReleaseManifest } from '../src/lib/manifest';
import { extractVersion } from '../src/lib/version';
import { identify } from '../src/workflow/identify';

const manifest = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', 'public', 'releases', 'r2026-12-11', 'manifest.json'), 'utf8'),
) as ReleaseManifest;
const found = (s: string) => extractVersion(new TextEncoder().encode(`\0${s}\0`));

describe('identify: build age (add-commit-version-string 3.1)', () => {
  it('reports a commit build with a hex in the release as of unknown age', () => {
    expect(manifest.entries.some((e) => e.modelNumber === '0461')).toBe(true);
    const id = identify('attiny1616', found('0461.0.14be873'), manifest);
    expect(id).toMatchObject({ kind: 'identified', status: 'age-unknown', version: { commit: '14be873' } });
  });

  it('still compares dated builds with the release date', () => {
    expect(identify('attiny1616', found('0461.2026-02-26'), manifest)).toMatchObject({ status: 'update' });
    expect(identify('attiny1616', found('0461.2026-12-11'), manifest)).toMatchObject({ status: 'up-to-date' });
  });
});
