// @vitest-environment jsdom
/** The widget build (add-embeddable-widget 4.1): one ES module that imports nothing and defines <anduril-light>. */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

describe('widget build', () => {
  it('produces one self-contained module that defines the element', async () => {
    // inside the project: vitest imports the built module like any other file
    mkdirSync(join(__dirname, '..', 'node_modules', '.cache'), { recursive: true });
    const out = mkdtempSync(join(__dirname, '..', 'node_modules', '.cache', 'awf-widget-'));
    try {
      // as `npm run build` runs it: not in vitest's test mode
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('VITEST') && k !== 'TEST' && k !== 'MODE'));
      execFileSync('npx', ['vite', 'build', '-c', 'vite.widget.config.ts', '--outDir', out, '--logLevel', 'silent'], {
        cwd: join(__dirname, '..'), stdio: 'pipe', env: { ...env, NODE_ENV: 'production' },
      });
      expect(readdirSync(out)).toEqual(['anduril-light.js']);
      const file = join(out, 'anduril-light.js');
      expect(existsSync(file)).toBe(true);
      const code = readFileSync(file, 'utf8');
      // no static or dynamic imports of other modules
      expect(code).not.toMatch(/^\s*import\s/m);
      expect(code).not.toMatch(/\bimport\s*\(/);
      expect(code).not.toMatch(/\bfrom\s*["'`]/);
      // the test hooks and the development fake are not in the build
      expect(code).not.toMatch(/fakeProgrammerFromUrl|FakeProgrammer/);
      expect(customElements.get('anduril-light')).toBeUndefined();
      const mod = await import(/* @vite-ignore */ pathToFileURL(file).href);
      expect(customElements.get('anduril-light')).toBe(mod.AndurilLightElement);
      // add-widget-flash: flash() and retry() are on the element
      for (const m of ['read', 'write', 'writeEeprom', 'flash', 'retry']) expect(typeof mod.AndurilLightElement.prototype[m]).toBe('function');
      // "write" checks the event itself: no test hook stands in for isTrusted in the build
      expect(code).toMatch(/isTrusted\((\w+)\)\s*\{\s*return \1\.isTrusted;?\s*\}/);
      const el = document.createElement('anduril-light');
      document.body.append(el);
      expect(el.shadowRoot?.textContent).toContain('no device');
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);
});
