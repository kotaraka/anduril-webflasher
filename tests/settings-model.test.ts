import { describe as group, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EepromLayout } from '../src/lib/manifest';
import { defaultsOf, valuesOf, type Values } from '../src/lib/settings';
import {
  describe, describeChange, favouriteLabel, favouriteValueText, fromFavourite, rangeOf, toFavourite, toRaw, validate, valueText, type Favourite, type Setting,
} from '../src/lib/settings-model';
import { ingestedLayouts } from './helpers';

const load = (name: string, tag = 'r2026-10-26') =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'public', 'releases', tag, 'layouts', `${name}.json`), 'utf8')) as EepromLayout;
const e01 = load('fireflies-e01');
const fet = load('hank-emisar-2ch-fet');
const d4v2 = load('hank-emisar-d4v2');

/** The build's defaults with one field element set to `n`. */
function withValue(layout: EepromLayout, name: string, index: number, n: number): Values {
  const v = valuesOf(layout, defaultsOf(layout));
  v[layout.fields.findIndex((f) => f.name === name)][index] = n;
  return v;
}
function setting(layout: EepromLayout, name: string, index: number, n: number): Setting {
  return describe(layout, withValue(layout, name, index, n)).find((s) => s.field.name === name && s.index === index)!;
}
const text = (layout: EepromLayout, name: string, index: number, n: number) => valueText(setting(layout, name, index, n).value);

group('describe (3.1)', () => {
  it('shows a ceiling as a level of the ramp size', () => {
    const s = setting(d4v2, 'ramp_ceils', 0, 130);
    expect(s.value).toEqual({ kind: 'level', level: 130, of: 150 });
    expect(s.info).toMatchObject({ name: 'ramp_ceils[0]', label: 'Ceiling, smooth ramp', group: 'ramp', known: true });
    expect(valueText(s.value)).toBe('level 130 of 150');
  });

  it('names strobe_type by the build, whose order differs', () => {
    expect(setting(e01, 'strobe_type', 0, 2).value).toMatchObject({ kind: 'choice', key: 'lightning_storm' });
    expect(setting(fet, 'strobe_type', 0, 3).value).toMatchObject({ kind: 'choice', key: 'lightning_storm' });
    expect(text(fet, 'strobe_type', 0, 2)).toBe('police colour strobe');
    expect(text(e01, 'strobe_type', 0, 3)).toBe('candle');
  });

  it('splits packed aux bytes into pattern and colour', () => {
    expect(setting(d4v2, 'auxrgb_off_mode', 0, 16).value).toMatchObject({ hi: { key: 'aux_low' }, lo: { key: 'aux_rgb_red' } });
    expect(text(d4v2, 'auxrgb_off_mode', 0, 16)).toBe('low, red');
    expect(setting(d4v2, 'auxrgb_off_mode', 0, 15).value).toMatchObject({ hi: { key: 'aux_off' }, lo: { unnamed: 15 } });
    expect(text(d4v2, 'auxrgb_off_mode', 0, 15)).toBe('off');
    expect(text(d4v2, 'auxrgb_off_mode', 0, 0x1f)).toBe('low, 15 (not named by this build)');
    expect(text(d4v2, 'auxrgb_lockout_mode', 0, 57)).toBe('blinking, voltage');
  });

  it('shows channel_modes_enabled as the build’s channel modes', () => {
    const s = setting(fet, 'channel_modes_enabled', 0, 0b1001);
    expect(s.value).toEqual({ kind: 'modes', on: [{ key: 'cm_ch1', label: 'channel 1' }, { key: 'cm_blend', label: 'blend' }], otherBits: 0 });
    expect(valueText(s.value)).toBe('channel 1, blend');
    expect(text(fet, 'channel_modes_enabled', 0, 0b1001 | (1 << 14))).toBe('channel 1, blend, other bits 0x4000');
  });

  it('shows tactical slots as levels, strobes or the last strobe', () => {
    expect(setting(fet, 'tactical_levels', 2, 152).value).toEqual({ kind: 'strobe', key: 'tactical_strobe', label: 'tactical strobe' });
    expect(setting(fet, 'tactical_levels', 2, 153).value).toMatchObject({ key: 'police_color_strobe' });
    expect(setting(fet, 'tactical_levels', 0, 0).value).toEqual({ kind: 'lastStrobe' });
    expect(text(fet, 'tactical_levels', 0, 140)).toBe('level 140 of 150');
    expect(setting(fet, 'tactical_levels', 0, 200).value).toEqual({ kind: 'unnamed', n: 200 });
  });

  it('shows numbers with units and special values', () => {
    expect(text(d4v2, 'therm_ceil', 0, 45)).toBe('45 °C');
    expect(text(d4v2, 'voltage_correction', 0, 20)).toBe('+0.00 V');
    expect(text(d4v2, 'voltage_correction', 0, 13)).toBe('-0.07 V');
    expect(text(d4v2, 'autolock_time', 0, 0)).toBe('off');
    expect(text(d4v2, 'manual_memory', 0, 0)).toBe('off (last level)');
    expect(text(d4v2, 'aux_high_ramp_level', 0, 24)).toBe('above level 24 of 150');
    expect(text(d4v2, 'ramp_style', 0, 1)).toBe('stepped');
    expect(text(d4v2, 'ramp_style', 0, 7)).toBe('7 (not named by this build)');
  });

  it('labels array elements from build facts', () => {
    const s = setting(fet, 'strobe_channels', 3, 1);
    expect(s.info.label).toBe('Channel, lightning storm');
    expect(valueText(s.value)).toBe('channel 2');
    expect(setting(fet, 'channel_mode_args', 3, 128).info.label).toBe('Tint, blend');
  });
});

group('rangeOf', () => {
  const f = (l: EepromLayout, n: string) => l.fields.find((x) => x.name === n)!;
  it('takes levels from the ramp size and raw fields from the type', () => {
    expect(rangeOf(d4v2, f(d4v2, 'ramp_ceils'), 0)).toEqual({ kind: 'numeric', lo: 1, hi: 150, specials: [] });
    expect(rangeOf(fet, f(fet, 'strobe_type'), 0)).toMatchObject({ kind: 'choices', options: { length: 6 } });
    expect(rangeOf(e01, f(e01, 'strobe_type'), 0)).toMatchObject({ kind: 'choices', options: { length: 5 } });
  });
});

group('round trip and fallback (3.2)', () => {
  const layouts = ingestedLayouts();
  const roundTrip = (l: EepromLayout, values: Values) => {
    const back = describe(l, values).map((s) => toRaw(l, s));
    return back;
  };
  const flat = (v: Values) => v.flat();

  it('reproduces the defaults of every ingested layout', () => {
    for (const { entry, layout } of layouts) {
      const v = valuesOf(layout, defaultsOf(layout));
      expect(roundTrip(layout, v), entry).toEqual(flat(v));
    }
  });

  it('reproduces values the build does not name', () => {
    for (const { entry, layout } of layouts) {
      const v = valuesOf(layout, defaultsOf(layout));
      layout.fields.forEach((f, fi) => {
        for (let i = 0; i < f.count; i++) {
          // unnamed nibbles, bits and choices, out-of-range levels: 0xEF / 0xBEEF / -77
          v[fi][i] = f.type === 'u16' ? 0xbeef : f.type === 'i8' ? -77 : 0xef;
        }
      });
      expect(roundTrip(layout, v), entry).toEqual(flat(v));
    }
  });

  it('describes fields without meaning and schema 1 layouts as raw within the type range', () => {
    const extra: EepromLayout = {
      ...d4v2, size: d4v2.size + 1, defaults: `${d4v2.defaults}07`,
      fields: [...d4v2.fields, { name: 'fancy_new_setting', offset: d4v2.size, type: 'u8', count: 1 }],
    };
    const s = describe(extra, valuesOf(extra, defaultsOf(extra))).find((x) => x.field.name === 'fancy_new_setting')!;
    expect(s.info).toMatchObject({ known: false, label: 'fancy_new_setting', group: 'other' });
    expect(s.value).toEqual({ kind: 'raw', n: 7 });
    expect(rangeOf(extra, s.field, 0)).toEqual({ kind: 'numeric', lo: 0, hi: 255, specials: [] });

    const { facts: _facts, ...rest } = d4v2;
    const v1: EepromLayout = { ...rest, schema: 1 };
    const all = describe(v1, valuesOf(v1, defaultsOf(v1)));
    expect(all.every((x) => x.value.kind === 'raw' && !x.info.known)).toBe(true);
    const therm = v1.fields.find((x) => x.name === 'therm_cal_offset')!;
    expect(rangeOf(v1, therm, 0)).toEqual({ kind: 'numeric', lo: -128, hi: 127, specials: [] });
  });

  it('refuses to encode a named value the target build lacks', () => {
    const police = setting(fet, 'strobe_type', 0, 2);
    expect(() => toRaw(e01, police)).toThrow(/no police_color_strobe/);
    expect(toRaw(e01, setting(fet, 'strobe_type', 0, 3))).toBe(2); // lightning storm, other build order
  });
});

group('describeChange', () => {
  it('lists a change by meaning', () => {
    const f = d4v2.fields.find((x) => x.name === 'auxrgb_off_mode')!;
    expect(describeChange(d4v2, { field: f, index: 0, label: 'auxrgb_off_mode', old: 16, new: 15 }))
      .toEqual({ label: 'RGB aux LEDs while off', name: 'auxrgb_off_mode', from: 'low, red', to: 'off' });
    const c = d4v2.fields.find((x) => x.name === 'ramp_ceils')!;
    expect(describeChange(d4v2, { field: c, index: 0, label: 'ramp_ceils[0]', old: 130, new: 120 }))
      .toMatchObject({ name: 'ramp_ceils[0]', from: 'level 130', to: 'level 120' });
  });
});

// ---- favourites (add-favourite-settings 2.2, 2.3) ----

const combined = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'public', 'releases', 'r2026-10-26', 'settings-combined.json'), 'utf8')) as EepromLayout;

group('toFavourite / fromFavourite (2.2)', () => {
  const fav = (layout: EepromLayout, name: string, index: number, n: number) => toFavourite(layout, setting(layout, name, index, n));
  const fi = (layout: EepromLayout, name: string) => layout.fields.findIndex((f) => f.name === name);

  it('carries a strobe mode by name across builds with a different order', () => {
    const f = fav(e01, 'strobe_type', 0, 2);
    expect(f).toEqual({ field: 'strobe_type', element: null, value: { key: 'lightning_storm' } });
    expect(fromFavourite(fet, f as Favourite)).toEqual({ fi: fi(fet, 'strobe_type'), index: 0, raw: 3 });
    expect(fromFavourite(combined, f as Favourite)).toMatchObject({ raw: combined.facts!.strobeModes!.find((s) => s.name === 'lightning_storm_e')!.value });
  });

  it('reports a strobe mode the build lacks, never another one', () => {
    const f = fav(fet, 'strobe_type', 0, 2);
    expect(f).toMatchObject({ value: { key: 'police_color_strobe' } });
    expect(fromFavourite(e01, f as Favourite)).toEqual({ reason: 'not available on this build: no police colour strobe' });
  });

  it('addresses a channel mode element by the mode’s key', () => {
    const f = fav(fet, 'channel_mode_args', 3, 77);
    expect(f).toEqual({ field: 'channel_mode_args', element: { key: 'cm_blend' }, value: { n: 77 } });
    const blend = combined.facts!.channelModes!.find((m) => m.name === 'CM_BLEND')!.value;
    expect(fromFavourite(combined, f as Favourite)).toEqual({ fi: fi(combined, 'channel_mode_args'), index: blend, raw: 77 });
    expect(fromFavourite(fet, f as Favourite)).toEqual({ fi: fi(fet, 'channel_mode_args'), index: 3, raw: 77 });
    expect(fromFavourite(d4v2, f as Favourite)).toEqual({ reason: 'not available on this build' });
    // from the combined layout back to the build
    const back = toFavourite(combined, describe(combined, withValue(combined, 'channel_mode_args', blend, 77)).find((s) => s.field.name === 'channel_mode_args' && s.index === blend)!);
    expect(back).toEqual(f);
  });

  it('keeps a level of the ramp size', () => {
    const f = fav(d4v2, 'ramp_ceils', 0, 130);
    expect(f).toEqual({ field: 'ramp_ceils', element: 0, value: { level: 130, of: 150 } });
    expect(fromFavourite(fet, f as Favourite)).toEqual({ fi: fi(fet, 'ramp_ceils'), index: 0, raw: 130 });
    expect(fromFavourite(e01, f as Favourite)).toMatchObject({ raw: 130 });
    // scales by ramp size, and refuses what falls outside the range
    expect(fromFavourite(d4v2, { field: 'ramp_ceils', element: 0, value: { level: 65, of: 75 } })).toMatchObject({ raw: 130 });
    // the bike flasher holds any level of the ramp from 2 (a 2023 linear-driver light ships 130-150)
    expect(fromFavourite(d4v2, { field: 'bike_flasher_brightness', element: null, value: { level: 140, of: 150 } })).toMatchObject({ raw: 140 });
    expect(fromFavourite(d4v2, { field: 'bike_flasher_brightness', element: null, value: { level: 1, of: 150 } }))
      .toEqual({ reason: expect.stringMatching(/^level 1 of 150 is outside this build’s range \(2 to 150\)$/) });
  });

  it('refuses an unnamed aux colour and calibration settings', () => {
    expect(fav(d4v2, 'auxrgb_off_mode', 0, 0x1f)).toEqual({ reason: 'colour 15 is not named by this build' });
    expect(fav(d4v2, 'voltage_correction', 0, 20)).toEqual({ reason: 'belongs to this light’s hardware' });
    expect(fav(d4v2, 'ramp_style', 0, 7)).toEqual({ reason: '7 is not named by this build' });
    // off needs no colour: the light's colour is kept
    const off = fav(d4v2, 'auxrgb_off_mode', 0, 0x0f);
    expect(off).toEqual({ field: 'auxrgb_off_mode', element: null, value: { hi: 'aux_off' } });
    const cur = withValue(fet, 'auxrgb_off_mode', 0, 0x13);
    expect(fromFavourite(fet, off as Favourite, cur)).toMatchObject({ raw: 0x03 });
    expect(fav(d4v2, 'auxrgb_off_mode', 0, 0x10)).toMatchObject({ value: { hi: 'aux_low', lo: 'aux_rgb_red' } });
  });

  it('applies a channel mode rotation only as a whole', () => {
    const f = fav(fet, 'channel_modes_enabled', 0, 0b1001);
    expect(f).toMatchObject({ value: { modes: ['cm_ch1', 'cm_blend'] } });
    expect(fromFavourite(fet, f as Favourite)).toMatchObject({ raw: 0b1001 });
    expect(fromFavourite(d4v2, f as Favourite)).toEqual({ reason: 'not available on this build: no channel 1, blend' });
    expect(fav(fet, 'channel_modes_enabled', 0, 1 << 14)).toEqual({ reason: 'has channel modes this build does not name' });
  });

  it('carries tactical slots, specials and numbers', () => {
    expect(fav(fet, 'tactical_levels', 2, 153)).toMatchObject({ element: 2, value: { key: 'police_color_strobe' } });
    expect(fromFavourite(d4v2, fav(fet, 'tactical_levels', 2, 154) as Favourite)).toMatchObject({ raw: 154 });
    expect(fromFavourite(e01, fav(fet, 'tactical_levels', 2, 154) as Favourite)).toMatchObject({ raw: 153 });
    expect(fav(fet, 'tactical_levels', 0, 0)).toMatchObject({ value: { lastStrobe: true } });
    expect(fromFavourite(e01, fav(fet, 'manual_memory', 0, 0) as Favourite)).toMatchObject({ raw: 0 });
    expect(fromFavourite(e01, fav(fet, 'autolock_time', 0, 10) as Favourite)).toMatchObject({ raw: 10 });
  });

  it('labels a favourite without a build', () => {
    const show = (f: Favourite) => `${favouriteLabel(f)}: ${favouriteValueText(f)}`;
    expect(show(fav(fet, 'autolock_time', 0, 10) as Favourite)).toBe('Auto lock: 10 min');
    expect(show(fav(fet, 'autolock_time', 0, 0) as Favourite)).toBe('Auto lock: off');
    expect(show(fav(fet, 'ramp_ceils', 0, 120) as Favourite)).toBe('Ceiling, smooth ramp: level 120 of 150');
    expect(show(fav(fet, 'strobe_type', 0, 3) as Favourite)).toBe('Strobe mode: lightning storm');
    expect(show(fav(fet, 'channel_mode_args', 3, 77) as Favourite)).toBe('Tint, blend: 77');
    expect(show(fav(fet, 'auxrgb_off_mode', 0, 0x10) as Favourite)).toBe('RGB aux LEDs while off: low, red');
    expect(show(fav(fet, 'ramp_style', 0, 1) as Favourite)).toBe('Ramp style: stepped');
    expect(show(fav(fet, 'aux_high_ramp_level', 0, 24) as Favourite)).toBe('Aux high while on: above level 24 of 150');
  });
});

group('favourites from the combined layout (2.3)', () => {
  /** Every number a favourite holds, anywhere in it. */
  const numbersIn = (x: unknown): number[] =>
    typeof x === 'number' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(numbersIn) : [];

  it('never holds a combined fact number', () => {
    const values = valuesOf(combined, defaultsOf(combined));
    let made = 0;
    combined.fields.forEach((field, fi) => {
      const r = rangeOf(combined, field, 0);
      // every allowed value of every element: options by number, numeric ranges at their ends
      const candidates = r.kind === 'choices' ? r.options.map((o) => o.value)
        : r.kind === 'packed' ? r.hi.flatMap((h) => r.lo.map((l) => (h.value << 4) | l.value))
          : r.kind === 'tactical' ? Array.from({ length: r.rampSize + r.strobes.length + 1 }, (_, i) => i)
            : r.kind === 'numeric' ? [r.lo, r.hi, ...r.specials.map((s) => s.value)] : [values[fi][0]];
      for (let index = 0; index < field.count; index++) {
        for (const n of candidates) {
          const v = values.map((x) => [...x]);
          v[fi][index] = n;
          const s = describe(combined, v).find((x) => x.field === field && x.index === index)!;
          const f = toFavourite(combined, s);
          if ('reason' in f) continue;
          made++;
          const allowed = 'level' in f.value || 'n' in f.value ? numbersIn(f.value) : [];
          const el = typeof f.element === 'number' ? [f.element] : [];
          expect(numbersIn(f).sort()).toEqual([...allowed, ...el].sort());
          if (f.element !== null && typeof f.element === 'object') expect(typeof f.element.key).toBe('string');
        }
      }
    });
    expect(made).toBeGreaterThan(500);
  });
});

group('ranges that follow the firmware (Reforge, 2026-12-19)', () => {
  it('a 2023 bike flasher default above 120, a −0.20 V correction and a strobe speed of 255 are valid', () => {
    const f = (k: string) => d4v2.fields.find((x) => x.name === k)!;
    expect(validate(d4v2, f('bike_flasher_brightness'), 0, '130')).not.toHaveProperty('error');
    expect(validate(d4v2, f('bike_flasher_brightness'), 0, '1')).toHaveProperty('error');
    expect(validate(d4v2, f('strobe_delays'), 0, '255')).not.toHaveProperty('error');
    expect(validate(d4v2, f('strobe_delays'), 0, '7')).toHaveProperty('error');
    expect(validate(d4v2, f('voltage_correction'), 0, '0')).not.toHaveProperty('error');
    expect(validate(d4v2, f('voltage_correction'), 0, '41')).toHaveProperty('error');
  });
});
