import { describe, expect, it } from 'vitest';
import { checksumDetails, display, fingerprint, formatBytes, key, notice, statusLine } from '../src/ui/panel';

describe('key', () => {
  it('marks primary and disabled keys', () => {
    expect(key('Read backup', 'backup', 'primary').html).toMatch(/class="primary" data-action="backup"/);
    expect(key('Flash', 'flash', 'primary', true).html).toContain('disabled');
    expect(key('Disconnect', 'disconnect').html).toContain('class=""');
  });
});

describe('display', () => {
  it('shows "no device" when empty', () => {
    const out = display(null).html;
    expect(out).toContain('no device');
    expect(out).toContain('class="display"');
  });

  it('shows the model as blink digits plus mcu, signature, flash size and build', () => {
    const out = display({ mcu: 'attiny1616', signature: '1E 94 21', flashBytes: 16384, modelNumber: '0631', buildDate: '2025-01-01' }).html;
    expect(out).toContain('Version Check blinks for 0631');
    expect(out).toContain('attiny1616');
    expect(out).toContain('1E 94 21');
    expect(out).toContain('16 KiB');
    expect(out).toContain('2025-01-01');
  });

  it('shows "not read" for the model before identification', () => {
    const out = display({ mcu: 'avr32dd20', signature: '1E 95 3A', experimental: true }).html;
    expect(out).toContain('not read');
    expect(out).toContain('experimental');
    expect(out).not.toContain('Version Check blinks');
  });

  it('formats byte counts with a unit', () => {
    expect(formatBytes(32768)).toBe('32 KiB');
    expect(formatBytes(10)).toBe('10 B');
  });
});

describe('display reading', () => {
  it('shows a given neutral reading instead of "no device"', () => {
    expect(display(null, 'locked tinyAVR').html).toContain('locked tinyAVR');
    expect(display(null, 'locked tinyAVR').html).not.toContain('no device');
  });

  it('shows the model name in the readout grid, vendor set apart', () => {
    const out = display({ mcu: 'avr32dd20', signature: '1E 95 3A', modelNumber: '0281', modelName: 'hank-lume-x1', vendor: 'hank' }).html;
    expect(out).toMatch(/<dt>model<\/dt><dd><span class="display-vendor">hank<\/span>\s*lume-x1<\/dd>/);
  });

  it('says "not in catalog" for an unknown model and omits the row before identification', () => {
    expect(display({ mcu: 'avr32dd20', signature: '1E 95 3A', modelNumber: '0281' }).html).toContain('not in catalog');
    expect(display({ mcu: 'avr32dd20', signature: '1E 95 3A' }).html).not.toContain('<dt>model</dt>');
  });
});

describe('display serial number', () => {
  it('shows the serial in groups of four', () => {
    const out = display({ mcu: 'avr32dd20', signature: '1E 95 3A', serial: '42225361610076140157015800000000' }).html;
    expect(out).toContain('<dt>serial</dt>');
    expect(out).toContain('4222 5361 6100 7614 0157 0158 0000 0000');
  });

  it('says "not identified" for an unreadable serial and omits the row when not given', () => {
    expect(display({ mcu: 'attiny1616', signature: '1E 94 21', serial: null }).html).toContain('not identified');
    expect(display({ mcu: 'attiny1616', signature: '1E 94 21' }).html).not.toContain('serial');
  });
});

describe('status line', () => {
  it('pairs every lamp with its word', () => {
    const out = statusLine({ link: 'connected', backup: { kept: true, unchanged: false }, zipSaved: false, busy: false }).html;
    const lamps = out.match(/class="lamp( [a-z]*)?"/g)!;
    const words = out.match(/<span class="lamp-word">/g)!;
    expect(lamps).toHaveLength(3);
    expect(words).toHaveLength(3);
    expect(out).toContain('UPDI connected');
    expect(out).toContain('kept in this browser');
    expect(out).toContain('ZIP not saved');
  });

  it('has no "save ZIP" before a backup, and "start over" is disabled while busy', () => {
    const out = statusLine({ link: 'connected', busy: true }).html;
    expect(out).not.toContain('save ZIP');
    expect(out).toMatch(/data-action="start-over"\s+disabled/);
    expect(statusLine({ link: 'connected', busy: false }).html).not.toMatch(/data-action="start-over"\s+disabled/);
  });

  it('shows a lost link unlit', () => {
    expect(statusLine({ link: 'lost', busy: false }).html).toMatch(/<span class="lamp " aria-hidden="true"><\/span><span>connection lost/);
  });
});

describe('notice', () => {
  it('fault: frame, lamp and the word lifted from "Refused:"', () => {
    const out = notice({ level: 'fault', text: 'Refused: wrong MCU.' }).html;
    expect(out).toContain('class="notice fault" role="alert"');
    expect(out).toContain('<strong class="notice-word">refused</strong> wrong MCU.');
  });
  it('info: quiet, no lamp', () => {
    const out = notice({ level: 'info', text: 'hello' }).html;
    expect(out).toBe('<p class="notice info" role="status">hello</p>');
  });
});

describe('fingerprint', () => {
  const a = 'a1b2'.padEnd(64, '0');
  it('draws 16 cells from the first 16 bits', () => {
    const out = fingerprint(a).html;
    expect(out.match(/<i/g)).toHaveLength(16);
    // 0xa1b2 = 1010 0001 1011 0010 -> 7 set bits
    expect(out.match(/<i class="on">/g)).toHaveLength(7);
    expect(out).toContain('role="img"');
  });
  it('is equal for equal hashes and differs when the first 16 bits differ', () => {
    expect(fingerprint(a).html).toBe(fingerprint(a).html);
    expect(fingerprint('a1b3'.padEnd(64, '0')).html).not.toBe(fingerprint(a).html);
  });
  it('carries no colour value', () => {
    expect(fingerprint(a).html).not.toMatch(/#[0-9a-f]{3,6}|rgb|hsl|style=/i);
  });
});

describe('checksum details', () => {
  it('is collapsed and lists every section in full', () => {
    const out = checksumDetails({ flash: { sha256: 'f'.repeat(64) }, eeprom: { sha256: 'e'.repeat(64) } }).html;
    expect(out).toMatch(/^<details class="sums">/);
    expect(out).not.toContain(' open');
    expect(out).toContain('flash.hex');
    expect(out).toContain('f'.repeat(64));
    expect(out).toContain('e'.repeat(64));
  });
});

describe('Version Check readout', () => {
  it('draws one dot per flash and 0 as a short bar, the build date small in groups', () => {
    const out = display({ mcu: 'avr32dd20', signature: '1E 95 3A', modelNumber: '0281', buildDate: '2026-10-26', buildStatus: { lamp: 'ok', word: 'latest' } }).html;
    expect(out.match(/class="dot zero"/g)!.length).toBe(1 + 2); // 0281, then 2026 and 10
    expect(out).toContain('class="blink small"');
    expect(out.match(/class="blink-group"/g)!.length).toBe(3);
    expect(out).toMatch(/<dt>build<\/dt><dd class="build"><span class="lamp-word"><span class="lamp ok"/);
    expect(out).toContain('<dt>model</dt><dd>not in catalog</dd>');
  });
});

describe('Version Check readout of a commit build (add-commit-version-string 5.1)', () => {
  /** Each cell of the build readout: its character and what is drawn for it. */
  const cells = (html: string) => html.split('<span class="blink-digit').slice(1).map((c) => ({
    ch: /<span class="blink-char">(.)<\/span>/.exec(c)![1],
    mark: c.includes('class="buzz"') ? 'buzz' : c.includes('class="dot zero"') ? 'bar' : String((c.match(/class="dot"/g) ?? []).length),
  }));
  const build = (b: string) => {
    const out = display({ mcu: 'attiny1616', signature: '1E 94 21', buildDate: b }).html;
    return out.slice(out.indexOf('<p class="display-caption">build</p>'), out.indexOf('</div>'));
  };

  it('blinks 0, then the digits as dots and a-f as buzz marks', () => {
    const out = build('0.7b19a51');
    expect(cells(out).map((c) => `${c.ch}:${c.mark}`)).toEqual(['0:bar', '7:7', 'b:buzz', '1:1', '9:9', 'a:buzz', '5:5', '1:1']);
    expect(out).toContain('aria-label="build commit 7b19a51"');
    expect(out).toContain('role="img"');
    // the separator after 0 is drawn like the date's dash
    expect(out.match(/class="blink-sep"/g)).toHaveLength(1);
    expect(out).not.toContain('build date');
  });

  it('draws a date as before', () => {
    const out = build('2026-10-26');
    expect(out).toContain('aria-label="build date 2026-10-26"');
    expect(out).not.toContain('buzz');
  });
});
