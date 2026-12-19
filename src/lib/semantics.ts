/**
 * What Anduril's config fields mean (change add-settings-semantics, design D3). Keyed by the C
 * member name of `Config`; build-specific names (strobe order, channel modes, aux patterns and
 * colours) are never listed here but read from the layout's build facts.
 *
 * Every entry cites where its meaning comes from in the Anduril source at r2026-10-26. The
 * struct itself is `ui/anduril/load-save-config-fsm.h`, the defaults `ui/anduril/load-save-config.h`.
 * Used by the page and by the ingest report (D6), through `meaningOf`.
 */
import type { BuildFacts } from './manifest';

/** Fact lists of a build that name values. */
export type FactList = 'channelModes' | 'strobeModes' | 'auxPatterns' | 'auxColours';

export type GroupId = 'ramp' | 'simple' | 'thermal' | 'voltage' | 'aux' | 'channels' | 'strobes' | 'lockout' | 'tactical' | 'other';

/** Groups in the order the editor shows them. `other` holds fields without meaning. */
export const GROUPS: { id: GroupId; label: string }[] = [
  { id: 'ramp', label: 'Ramp' },
  { id: 'simple', label: 'Simple UI' },
  { id: 'thermal', label: 'Thermal' },
  { id: 'voltage', label: 'Voltage' },
  { id: 'aux', label: 'Aux LEDs' },
  { id: 'channels', label: 'Channels' },
  { id: 'strobes', label: 'Strobes and blinkies' },
  { id: 'lockout', label: 'Lockout' },
  { id: 'tactical', label: 'Tactical mode' },
  { id: 'other', label: 'Other' },
];

/** Values outside the normal range that have a meaning of their own, e.g. 0 = off. */
export type Specials = Record<number, string>;

export interface ChoiceOption {
  value: number;
  /** Portable key, e.g. `smooth`. */
  key: string;
  label: string;
}

/** One nibble of a packed byte, named by a fact list. */
export interface PackedPart {
  /** Shown before the select, e.g. `pattern`. */
  label: string;
  fact: FactList;
}

export type Kind =
  /**
   * A ramp level, `min` (default 1) to `max` (default the ramp size). `above`: "above level N".
   * `segments: false`: its specials stay typed values, not segments (setting-segments D2).
   */
  | { kind: 'level'; min?: number; max?: number; specials?: Specials; above?: boolean; segments?: false }
  /** 1..ramp size: level; above: strobe `(v − rampSize − 1) mod count`; 0: last used strobe. */
  | { kind: 'tacticalSlot' }
  /** Fixed values from Anduril's own UI. */
  | { kind: 'choice'; options: ChoiceOption[] }
  /** One entry of a fact list. */
  | { kind: 'buildChoice'; fact: FactList }
  /** `(hi << 4) + lo`, each part named by a fact list. `offKey`: when hi has it, lo does not matter. */
  | { kind: 'auxPacked'; hi: PackedPart; lo: PackedPart; offKey?: string; format: 'rgb' | 'aux1' }
  /** Bit m set: channel mode m enabled. */
  | { kind: 'channelMask' }
  /** A number with a unit; `display` turns the raw number into the shown one. */
  | { kind: 'number'; min: number; max: number | 'ramp'; unit?: string; specials?: Specials; display?: { offset: number; step: number; digits: number; signed: boolean }; segments?: false }
  /** Explicitly no meaning beyond the number. */
  | { kind: 'raw' };

export interface ElementMeaning {
  label: string;
  /** Replaces the field's kind for this element. */
  kind?: Kind;
  help?: string;
}

export interface FieldMeaning {
  label: string;
  group: GroupId;
  /** One sentence. */
  help: string;
  kind: Kind;
  /** Per-element labels (and kinds) of an array field, by index. */
  elements?: ElementMeaning[];
  /** Per-element labels of an array field from a fact list, by the fact's value. */
  elementsFrom?: FactList;
  /**
   * `false`: the setting corrects or tunes one light's hardware and is never a favourite
   * (add-favourite-settings D3). `raw` kinds are never portable either.
   */
  portable?: false;
  /**
   * The setting has no effect while `field` (index 0) holds one of `values`: its row is dimmed but
   * stays editable (setting-segments D5).
   */
  inactiveWhen?: { field: string; values: number[] };
}

const choice = (...opts: [number, string, string][]): Kind =>
  ({ kind: 'choice', options: opts.map(([value, key, label]) => ({ value, key, label })) });

const RAMPS = ['smooth ramp', 'stepped ramp', 'Simple UI ramp'];

// 0 = no turbo, 1 = Anduril 1 direct to turbo, 2+ = Anduril 2 (ui/anduril/ramp-mode.c, ramp_state 2C
// and ramp_extras_config_save item 4)
const STYLE_2C = choice(
  [0, 'ceiling', 'ceiling only, no turbo'],
  [1, 'turbo', 'turbo (Anduril 1 style)'],
  [2, 'ceiling_then_turbo', 'ceiling, turbo from ceiling (Anduril 2 style)'],
);

const AUX_ON_NOTE = ' Only used when “Aux LEDs while on” turns them on; it also sets how bright the voltage shows after turning off. On the light you click N for “at N and above”.';
const AUX_LOW_HELP = 'Main LED level above which the aux LEDs light at low while on.' + AUX_ON_NOTE;
const AUX_HIGH_HELP = 'Main LED level above which the aux LEDs light at high while on.' + AUX_ON_NOTE;

export const SEMANTICS: Record<string, FieldMeaning> = {
  // ---- ramp ----
  // ui/anduril/ramp-mode.c: `if (cfg.ramp_style) step_size = ramp_discrete_step_size`; config comment 0 = smooth, 1 = discrete
  ramp_style: {
    label: 'Ramp style', group: 'ramp', help: 'Whether holding the button ramps smoothly or in steps.',
    kind: choice([0, 'smooth', 'smooth'], [1, 'stepped', 'stepped']),
  },
  // ui/anduril/ramp-mode.c ramp_config_save: index 0 smooth, 1 stepped, 2 Simple UI (`style = 2`)
  ramp_floors: {
    label: 'Floor', group: 'ramp', help: 'The lowest level of each ramp.',
    kind: { kind: 'level' }, elements: RAMPS.map((label) => ({ label })),
  },
  // ui/anduril/ramp-mode.c ramp_config_save: ceiling stored as `MAX_LEVEL + 1 - clicks`, i.e. a level
  ramp_ceils: {
    label: 'Ceiling', group: 'ramp', help: 'The highest level of each ramp.',
    kind: { kind: 'level' }, elements: RAMPS.map((label) => ({ label })),
  },
  // ui/anduril/ramp-mode.h `#define ramp_speed (cfg.ramp_stepss[0])`, used as `arg % ramp_speed` in ramp_state;
  // [1] and [2] are step counts (nearest_level: `num_steps = cfg.ramp_stepss[1 + simple_ui_active]`)
  ramp_stepss: {
    label: 'Steps', group: 'ramp', help: 'Ramp speed of the smooth ramp, number of steps of the stepped ramps. With 1 step the stepped ramp sits halfway between floor and ceiling; up to 150 steps.',
    kind: { kind: 'number', min: 1, max: 'ramp', unit: 'steps' },
    elements: [
      { label: 'smooth ramp speed', kind: { kind: 'number', min: 1, max: 255, specials: { 1: 'full speed' }, segments: false }, help: '1 is full speed (about 2.5 s from floor to ceiling), 2 half speed (about 5 s), and so on.' },
      { label: 'stepped ramp' },
      { label: 'Simple UI ramp' },
    ],
  },
  // ui/anduril/ramp-mode.c ramp_state: `0 == style_2c` ceiling, `1 ==` MAX_LEVEL, else ceiling then turbo
  ramp_2c_style: {
    label: 'Turbo style', group: 'ramp', help: 'Where 2C goes while on; momentary turbo (2H from off) uses it too.', kind: STYLE_2C,
  },
  // ui/anduril/ramp-mode.c ramp_extras_config_save item 3: 0 = ramp after moon, 1+ = stay at moon; off-mode.c
  dont_ramp_after_moon: {
    label: 'Hold from off', group: 'ramp', help: 'Whether holding from off keeps ramping up after the floor.',
    kind: choice([0, 'ramp_up', 'ramps up after floor'], [1, 'stay_at_moon', 'stays at floor']),
  },
  // ui/anduril/ramp-mode.c manual_memory_save / `cfg.manual_memory = 0` (automatic); off-mode.c uses it as a level
  manual_memory: {
    label: 'Manual memory', group: 'ramp', help: 'The level the light turns on at; off means it uses the last level.',
    kind: { kind: 'level', specials: { 0: 'off (last level)' } },
  },
  // ui/anduril/off-mode.c: restore manual memory when `arg >= manual_memory_timer * SLEEP_TICKS_PER_MINUTE`
  manual_memory_timer: {
    label: 'Manual memory timer', group: 'ramp', help: 'Only used when manual memory is on: 0 means always the manual memory level; N means the last level if the light was off for less than N minutes, else the manual memory level. Keep it at 36 minutes or less: above that the firmware’s count overflows and the timer fires far too early.',
    kind: { kind: 'number', min: 0, max: 255, unit: 'min', specials: { 0: 'always' } },
    inactiveWhen: { field: 'manual_memory', values: [0] },
  },
  // ui/anduril/ramp-mode.c set_level_and_therm_target: animate when `cfg.smooth_steps_style && diff > 1`
  smooth_steps_style: {
    label: 'Smooth steps', group: 'ramp', help: 'Whether level changes fade instead of jumping.',
    kind: choice([0, 'off', 'off'], [1, 'on', 'on']),
  },
  // fsm/ramping.c: from off, a level below JUMP_START_LEVEL (= cfg.jump_start_level) first pulses this level
  jump_start_level: {
    label: 'Jump start level', group: 'ramp', help: 'Level pulsed briefly when turning on at a lower level, to wake the driver. Usually 20 to 50; set on the light with 9H from off.',
    kind: { kind: 'level', specials: { 0: 'off' } }, portable: false,
  },

  // ---- Simple UI ----
  // ui/anduril/off-mode.c, lockout-mode.c, battcheck-mode.c: `if (cfg.simple_ui_active)`
  simple_ui_active: {
    label: 'Interface', group: 'simple', help: 'Which interface is active. 10C from off switches to the Simple UI, 10H from off back to the full UI; a factory reset turns the Simple UI on.',
    kind: choice([0, 'full', 'full UI'], [1, 'simple', 'Simple UI']),
  },
  // ui/anduril/ramp-mode.c: `if (cfg.simple_ui_active) style_2c = cfg.ramp_2c_style_simple`
  ramp_2c_style_simple: {
    label: 'Turbo style in Simple UI', group: 'simple', help: 'Where 2C goes while on in the Simple UI; momentary turbo (2H from off) uses it too.', kind: STYLE_2C,
  },

  // ---- thermal ----
  // ui/anduril/tempcheck-mode.c thermal_config_save: `therm_ceil = 30 + clicks - 1`, capped at MAX_THERM_CEIL (fsm/adc.h, 70)
  therm_ceil: {
    label: 'Temperature limit', group: 'thermal', help: 'The light steps down above this temperature. Default 45 °C, at most 70 °C; on the light: temperature check, 7H, item 2.',
    kind: { kind: 'number', min: 30, max: 70, unit: '°C' },
  },
  // ui/anduril/tempcheck-mode.c thermal_config_save: `therm_cal_offset = value - rawtemp`
  therm_cal_offset: {
    label: 'Temperature calibration', group: 'thermal', help: 'Added to the sensor reading to get the real temperature. On the light: temperature check, 7H, item 1, then click the room temperature in °C. A factory reset at room temperature also calibrates it.',
    kind: { kind: 'number', min: -128, max: 127, unit: '°C' }, portable: false,
  },

  // ---- voltage ----
  // fsm/adc.h: `VOLTAGE_CORRECTION (cfg.voltage_correction - 20)`, "1" is -0.19V, "20" 0.00V, "40" +0.20V
  voltage_correction: {
    label: 'Voltage correction', group: 'voltage', help: 'Corrects the battery voltage the light measures, in 0.01 V steps; 20 clicks means no correction. On the light: battery check, 7H, item 1.',
    // 0 is −0.20 V: the light's UI doesn't set it, but the firmware applies it (a correction carried over from the 0.04 V scale)
    kind: { kind: 'number', min: 0, max: 40, unit: 'V', display: { offset: 20, step: 0.01, digits: 2, signed: true } }, portable: false,
  },

  // ---- aux LEDs ----
  // ui/anduril/aux-leds.h `auxrgb_cfg_byte(mode,color) ((mode << 4) + color)`; off-mode.c rgb_led_update(cfg.auxrgb_off_mode)
  auxrgb_off_mode: {
    label: 'RGB aux LEDs while off', group: 'aux', help: 'Pattern and colour of the aux LEDs when the light is off.',
    kind: { kind: 'auxPacked', hi: { label: 'pattern', fact: 'auxPatterns' }, lo: { label: 'colour', fact: 'auxColours' }, offKey: 'aux_off', format: 'rgb' },
  },
  // ui/anduril/lockout-mode.c rgb_led_update(cfg.auxrgb_lockout_mode); same packing
  auxrgb_lockout_mode: {
    label: 'RGB aux LEDs in lockout', group: 'aux', help: 'Pattern and colour of the aux LEDs when the light is locked.',
    kind: { kind: 'auxPacked', hi: { label: 'pattern', fact: 'auxPatterns' }, lo: { label: 'colour', fact: 'auxColours' }, offKey: 'aux_off', format: 'rgb' },
  },
  // ui/anduril/aux-leds.h `aux1_cfg_byte(off,lockout) ((lockout << 4) + off)`; off-mode.c `aux1_mode & 0x0f`, lockout-mode.c `aux1_mode >> 4`
  aux1_mode: {
    label: 'Single-colour aux LED', group: 'aux', help: 'Pattern of the single-colour aux LED (for example in the button) when off and in lockout.',
    kind: { kind: 'auxPacked', hi: { label: 'lockout', fact: 'auxPatterns' }, lo: { label: 'off', fact: 'auxPatterns' }, format: 'aux1' },
  },
  // fsm/ramping.c set_level_aux_leds: bit 0 single-colour aux, bit 1 RGB aux follow the main LEDs
  aux_while_on: {
    label: 'Aux LEDs while on', group: 'aux', help: 'Whether the aux LEDs stay on while the main LEDs are on.',
    kind: choice([0, 'none', 'off'], [1, 'aux1', 'single-colour aux on'], [2, 'rgb', 'RGB aux on'], [3, 'both', 'all aux on']),
  },
  // fsm/ramping.c: aux low when `level > aux_low_ramp_level`; battcheck-mode.c stores `clicks - 1`, 0 clicks = 255 = never
  aux_low_ramp_level: {
    label: 'Aux low while on', group: 'aux', help: AUX_LOW_HELP,
    kind: { kind: 'level', min: 0, above: true, specials: { 255: 'never' } },
    inactiveWhen: { field: 'aux_while_on', values: [0] },
  },
  // fsm/ramping.c: aux high when `level > aux_high_ramp_level`; stored like aux_low_ramp_level
  aux_high_ramp_level: {
    label: 'Aux high while on', group: 'aux', help: AUX_HIGH_HELP,
    kind: { kind: 'level', min: 0, above: true, specials: { 255: 'never' } },
    inactiveWhen: { field: 'aux_while_on', values: [0] },
  },
  // Older name (r2025-07-07 ui/anduril/load-save-config-fsm.h): fsm/ramping.c `level > cfg.button_led_low_ramp_level`,
  // battcheck-mode.c `cfg.button_led_low_ramp_level = value - 1`; same meaning as aux_low_ramp_level
  button_led_low_ramp_level: {
    label: 'Aux low while on', group: 'aux', help: AUX_LOW_HELP,
    kind: { kind: 'level', min: 0, above: true, specials: { 255: 'never' } },
    inactiveWhen: { field: 'aux_while_on', values: [0] },
  },
  // Older name (r2025-07-07): fsm/ramping.c `<< (level > cfg.button_led_high_ramp_level)`, battcheck-mode.c `value - 1`;
  // same meaning as aux_high_ramp_level
  button_led_high_ramp_level: {
    label: 'Aux high while on', group: 'aux', help: AUX_HIGH_HELP,
    kind: { kind: 'level', min: 0, above: true, specials: { 255: 'never' } },
    inactiveWhen: { field: 'aux_while_on', values: [0] },
  },
  // ui/anduril/aux-leds.c: voltage shown while `arg < post_off_voltage * SLEEP_TICKS_PER_SECOND`; 0 skips it (off-mode.c)
  post_off_voltage: {
    label: 'Voltage after off', group: 'aux', help: 'How long the aux LEDs show the battery voltage after turning off. Default 4 s; 0 turns it off.',
    kind: { kind: 'number', min: 0, max: 255, unit: 's', specials: { 0: 'off' } },
  },
  // ui/anduril/off-mode.c, channel-modes.c, battcheck-mode.c: rows of the AW2016 current table (aw2016_next_ramp_row)
  aw2016_level_lo: { label: 'Aux low brightness', group: 'aux', help: 'Brightness of the aux “low” pattern. On the light: set that pattern while off, then 8H.', kind: { kind: 'raw' }, portable: false },
  aw2016_level_hi: { label: 'Aux high brightness', group: 'aux', help: 'Brightness of the aux “high” pattern. On the light: set that pattern while off, then 8H.', kind: { kind: 'raw' }, portable: false },
  aw2016_level_on: { label: 'Aux brightness as channel', group: 'aux', help: 'Brightness of the aux LEDs when they are the light source; set with 8H in an aux channel mode.', kind: { kind: 'raw' }, portable: false },
  aw2016_level_povd: { label: 'Aux brightness for voltage', group: 'aux', help: 'Brightness of the aux LEDs while they show the voltage after turning off.', kind: { kind: 'raw' }, portable: false },
  // Older names (r2025-07-07), shown as raw numbers: the source fixes patterns and colours as numbers, not as
  // enums the build facts can carry. ui/anduril/aux-leds.c rgb_led_update: `pattern = (mode>>4)` (0 off, 1 low,
  // 2 high, 3 blinking; aux-leds.h RGB_LED_NUM_PATTERNS 4), `color = mode & 0x0f` (0-6 red, yellow, green, cyan,
  // blue, purple, white per rgb_led_colors; 7 disco; 8 rainbow; 9-10 voltage; RGB_LED_NUM_COLORS 11);
  // off-mode.c rgb_led_update(cfg.rgb_led_off_mode), lockout-mode.c rgb_led_update(cfg.rgb_led_lockout_mode)
  rgb_led_off_mode: {
    label: 'RGB aux LEDs while off', group: 'aux',
    help: 'Pattern × 16 + colour. Patterns: 0 off, 1 low, 2 high, 3 blinking. Colours: 0 red, 1 yellow, 2 green, 3 cyan, 4 blue, 5 purple, 6 white, 7 disco, 8 rainbow, 9 voltage.',
    kind: { kind: 'raw' }, portable: false,
  },
  rgb_led_lockout_mode: {
    label: 'RGB aux LEDs in lockout', group: 'aux',
    help: 'Pattern × 16 + colour. Patterns: 0 off, 1 low, 2 high, 3 blinking. Colours: 0 red, 1 yellow, 2 green, 3 cyan, 4 blue, 5 purple, 6 white, 7 disco, 8 rainbow, 9 voltage.',
    kind: { kind: 'raw' }, portable: false,
  },
  // Older name (r2025-07-07): aux-leds.h "bits 2-3 control lockout mode, bits 0-1 control off mode; modes are:
  // 0=off, 1=low, 2=high, 3=blinking"; off-mode.c `indicator_led_mode & 0x03`, lockout-mode.c `indicator_led_mode >> 2`
  indicator_led_mode: {
    label: 'Single-colour aux LED', group: 'aux',
    help: 'Lockout mode × 4 + off mode. Modes: 0 off, 1 low, 2 high, 3 blinking.',
    kind: { kind: 'raw' }, portable: false,
  },

  // ---- channels ----
  // ui/anduril/channel-modes.c: current channel mode, an entry of enum channel_modes_e
  channel_mode: {
    label: 'Channel mode', group: 'channels', help: 'The channel mode the light uses now.', kind: { kind: 'buildChoice', fact: 'channelModes' },
  },
  // ui/anduril/channel-modes.c channel_mode_enabled: bit m set means mode m is in the rotation
  channel_modes_enabled: {
    label: 'Channel modes in rotation', group: 'channels', help: 'Which channel modes 3C cycles through. On the light: 9H while on, one blink per mode.', kind: { kind: 'channelMask' },
  },
  // ui/anduril/ramp-mode.c manual_memory_save / manual_memory_restore: channel mode restored with manual memory
  manual_memory_channel_mode: {
    label: 'Manual memory channel mode', group: 'channels', help: 'The channel mode restored with the manual memory level.', kind: { kind: 'buildChoice', fact: 'channelModes' },
  },
  // fsm/misc.h `#define BLINK_CHANNEL cfg.blink_channel`; battcheck-mode.c cycles it with 3 clicks
  blink_channel: {
    label: 'Number blinks channel', group: 'channels', help: 'The channel mode used to blink out numbers; chosen with 3C in battery check.', kind: { kind: 'buildChoice', fact: 'channelModes' },
  },
  // ui/anduril/channel-modes.c: `tint = cfg.channel_mode_args[channel_mode]`, one byte per channel mode
  channel_mode_args: {
    label: 'Tint', group: 'channels', help: 'Extra value per channel mode, such as the tint of a blend mode.',
    kind: { kind: 'number', min: 0, max: 255 }, elementsFrom: 'channelModes',
  },
  // ui/anduril/ramp-mode.c manual_memory_restore: copies these into channel_mode_args
  manual_memory_channel_args: {
    label: 'Manual memory tint', group: 'channels', help: 'The tint each channel mode returns to with manual memory; 10C in ramp mode saves it together with the level and the channel mode.',
    kind: { kind: 'number', min: 0, max: 255 }, elementsFrom: 'channelModes',
  },
  // ui/anduril/channel-modes.c: 0 smooth, 1 middle only, N >= 2 steps of `254 / (N - 1)`
  tint_ramp_style: {
    label: 'Tint ramp', group: 'channels', help: 'Whether tint ramps smoothly or in this many steps; 2 means only one channel at a time. Set on the light with 9H from off.',
    kind: { kind: 'number', min: 0, max: 255, unit: 'steps', specials: { 0: 'smooth', 1: 'middle only' } },
  },

  // ---- strobes and blinkies ----
  // ui/anduril/strobe-modes.c: current strobe, an entry of the strobe enum (order differs per build)
  strobe_type: {
    label: 'Strobe mode', group: 'strobes', help: 'The strobe mode 3H from off goes to: the one used last. Tactical slots set to a strobe use it too.', kind: { kind: 'buildChoice', fact: 'strobeModes' },
  },
  // ui/anduril/load-save-config-fsm.h `strobe_channels[NUM_STROBES]`: channel mode per strobe mode
  strobe_channels: {
    label: 'Channel', group: 'strobes', help: 'The channel mode each strobe mode uses; chosen with 3C inside that strobe mode.',
    kind: { kind: 'buildChoice', fact: 'channelModes' }, elementsFrom: 'strobeModes',
  },
  // ui/anduril/strobe-modes.c: `nice_delay_ms(del)` per flash, adjusted between 8 and 254
  strobe_delays: {
    label: 'Strobe speed', group: 'strobes', help: 'Time between flashes; lower is faster.',
    // ui/anduril/strobe-modes.c: holding keeps it between 8 and 254, but the slower step goes up to 255
    kind: { kind: 'number', min: 8, max: 255, unit: 'ms' },
    elements: [{ label: 'party strobe' }, { label: 'tactical strobe' }],
  },
  // ui/anduril/strobe-modes.c: the UI keeps it between 2 and MAX_BIKING_LEVEL (strobe-modes.h, 120), but until "saner
  // defaults for the default biking level" its factory default was MAX_1x7135, 130-150 on lights with a linear driver
  // (the 2023 releases): any level of the ramp is a value a light can hold
  bike_flasher_brightness: {
    label: 'Bike flasher level', group: 'strobes', help: 'Brightness of the bike flasher.', kind: { kind: 'level', min: 2 },
  },
  // ui/anduril/beacon-mode.c: `nice_delay_ms(beacon_seconds * 1000 ...)`, set as `1 + hold seconds`
  beacon_seconds: {
    label: 'Beacon interval', group: 'strobes', help: 'Time between beacon flashes. On the light: hold 1H in beacon mode for that many seconds.', kind: { kind: 'number', min: 1, max: 255, unit: 's' },
  },

  // ---- lockout ----
  // ui/anduril/off-mode.c: lock after `autolock_time` minutes off when `autolock_time > 0`
  autolock_time: {
    label: 'Auto lock', group: 'lockout', help: 'The light locks itself after this long off. On the light: 10H in lockout.',
    kind: { kind: 'number', min: 0, max: 255, unit: 'min', specials: { 0: 'off' } },
  },

  // ---- tactical ----
  // ui/anduril/tactical-mode.c: slot `click - 1`; 1..RAMP_SIZE level, above a strobe, else the last strobe
  tactical_levels: {
    label: 'Tactical slot', group: 'tactical', help: 'What 1H, 2H or 3H turn on in tactical mode, only while held. Set on the light with 7H in tactical mode.',
    kind: { kind: 'tacticalSlot' }, elements: [{ label: '1H' }, { label: '2H' }, { label: '3H' }],
  },
};

// ---- matrices (change add-settings-views, design D1) ----

/** Where the rows of a matrix come from. */
export type MatrixRows =
  /** One row per element of an array field, labelled like its elements (`ramp_floors`: smooth, stepped, Simple UI). */
  | { elementsOf: string }
  /** One row per entry of a build fact list; the row's index is the entry's value. */
  | { fact: 'channelModes' | 'strobeModes' }
  /** Fixed rows; the row's index is its position. */
  | { fixed: { key: string; label: string }[] };

/** One part of a packed byte shown in a cell: which field holds it for a row, and which nibble. */
export interface PackedCell {
  field: string;
  part: 'hi' | 'lo';
}

/** `help: null`: the label says it all, the field's help is not repeated (quiet-explanations 9.1). */
export type MatrixColumn = { label: string; help?: null } & (
  /** The row's element of an array field (element index = row index). */
  | { cell: 'element'; field: string }
  /** A scalar field whose value names a row: a radio per row. */
  | { cell: 'choice'; field: string }
  /** One bit of a scalar mask per row (bit = row index): a checkbox per row. */
  | { cell: 'bit'; field: string }
  /** One nibble of a packed scalar field, the field chosen per row key (aux off / lockout). */
  | { cell: 'packed'; byRow: Record<string, PackedCell> }
);

export interface MatrixDecl {
  id: string;
  group: GroupId;
  /** Caption of the table. */
  label: string;
  /** Explanation in the caption's [?], only where the caption and columns do not say it; per-column help comes from the fields. */
  help?: string;
  rows: MatrixRows;
  columns: MatrixColumn[];
  /** `aux`: drawn as a block per row with pattern segments and colour lamps, not as a table (aux-led-editor D1). */
  display?: 'aux';
}

const AUX_ROWS = { fixed: [{ key: 'off', label: 'while off' }, { key: 'lockout', label: 'in lockout' }] };

/**
 * Settings that share rows, shown as one table each (design D1). A matrix is shown when the build has
 * its rows and at least one of its columns; columns whose field the build lacks are left out, and a
 * cell whose element does not exist (`strobe_delays` of a lightning row) is empty.
 */
export const MATRICES: MatrixDecl[] = [
  {
    id: 'ramps', group: 'ramp', label: 'Per ramp',
    rows: { elementsOf: 'ramp_floors' },
    columns: [
      { label: 'floor', cell: 'element', field: 'ramp_floors', help: null },
      { label: 'ceiling', cell: 'element', field: 'ramp_ceils', help: null },
      { label: 'steps', cell: 'element', field: 'ramp_stepss' },
    ],
  },
  {
    id: 'aux-rgb', group: 'aux', label: 'RGB aux LEDs', display: 'aux',
    help: 'The coloured aux LEDs next to the main LEDs. Some lights also have a single-colour aux LED, for example in the button: it is set under its own heading, “Single-colour aux LED”.',
    rows: AUX_ROWS,
    columns: [
      { label: 'pattern', cell: 'packed', byRow: { off: { field: 'auxrgb_off_mode', part: 'hi' }, lockout: { field: 'auxrgb_lockout_mode', part: 'hi' } } },
      { label: 'colour', cell: 'packed', byRow: { off: { field: 'auxrgb_off_mode', part: 'lo' }, lockout: { field: 'auxrgb_lockout_mode', part: 'lo' } } },
    ],
  },
  {
    // aux1_mode packs both rows into one byte: off in the low nibble, lockout in the high one
    id: 'aux1', group: 'aux', label: 'Single-colour aux LED', display: 'aux',
    help: 'An aux LED with one colour, for example in the button, set apart from the RGB aux LEDs. It has patterns only, no colours.',
    rows: AUX_ROWS,
    columns: [
      { label: 'pattern', cell: 'packed', byRow: { off: { field: 'aux1_mode', part: 'lo' }, lockout: { field: 'aux1_mode', part: 'hi' } } },
    ],
  },
  {
    id: 'channels', group: 'channels', label: 'Per channel mode',
    help: 'Lights with more than one set of LEDs (for example two tints, or main LEDs plus RGB aux LEDs as a light source) have channel modes: each row is one way to drive them, such as only one set, both, or a blend between them. While the light is on, 3C switches to the next channel mode that is in rotation (in lockout: 3H), and 9H opens a menu that turns each mode on or off for the rotation, one blink per mode. “now” is the channel mode the light uses, “manual memory” the one it returns to with manual memory, and “tint” the mix of a blend mode or the hue of an HSV mode (adjusted with 3H while on).',
    rows: { fact: 'channelModes' },
    columns: [
      { label: 'now', cell: 'choice', field: 'channel_mode' },
      { label: 'manual memory', cell: 'choice', field: 'manual_memory_channel_mode' },
      { label: 'in rotation', cell: 'bit', field: 'channel_modes_enabled' },
      { label: 'tint', cell: 'element', field: 'channel_mode_args' },
      { label: 'manual memory tint', cell: 'element', field: 'manual_memory_channel_args' },
    ],
  },
  {
    id: 'strobes', group: 'strobes', label: 'Per strobe mode',
    rows: { fact: 'strobeModes' },
    columns: [
      { label: 'start mode', cell: 'choice', field: 'strobe_type' },
      { label: 'channel', cell: 'element', field: 'strobe_channels' },
      { label: 'speed', cell: 'element', field: 'strobe_delays' },
    ],
  },
];

/** Meaning of a field name, or undefined. The single lookup used by the page, the test and the ingest. */
export function meaningOf(name: string): FieldMeaning | undefined {
  return Object.prototype.hasOwnProperty.call(SEMANTICS, name) ? SEMANTICS[name] : undefined;
}

/**
 * Whether element `index` of field `name` can be a favourite (add-favourite-settings D3): the page
 * knows it, it is not marked `portable: false`, and its kind is not `raw`.
 */
export function isPortable(name: string, index = 0): boolean {
  const m = meaningOf(name);
  if (!m || m.portable === false) return false;
  return (m.elements?.[index]?.kind ?? m.kind).kind !== 'raw';
}

/** Field names of `layouts` without a meaning, each with the entries that have it. */
export function fieldsWithoutMeaning(layouts: { entry: string; fields: { name: string }[] }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const l of layouts) {
    for (const f of l.fields) {
      if (meaningOf(f.name)) continue;
      const list = out.get(f.name) ?? [];
      if (!list.includes(l.entry)) list.push(l.entry);
      out.set(f.name, list);
    }
  }
  return out;
}

// ---- names from build facts ----

/** Portable key of a fact name: `lightning_storm_e` → `lightning_storm`, `CM_BLEND` → `cm_blend`. */
export function factKey(name: string): string {
  return name.replace(/_e$/, '').toLowerCase();
}

const PREFIXES = ['cm_aux', 'cm_', 'aux_rgb_', 'aux_aw2016_', 'aux_'];

/** Nicer wording for some keys; anything else gets a label derived from the key. */
export const LABEL_OVERRIDES: Record<string, string> = {
  cm_ch1: 'channel 1',
  cm_ch2: 'channel 2',
  cm_ch3: 'channel 3',
  cm_both: 'both channels',
  cm_all: 'all channels',
  cm_hsv: 'HSV',
  cm_auxred: 'aux red',
  cm_auxyel: 'aux yellow',
  cm_auxgrn: 'aux green',
  cm_auxcyn: 'aux cyan',
  cm_auxblu: 'aux blue',
  cm_auxprp: 'aux purple',
  cm_auxwht: 'aux white',
  police_color_strobe: 'police colour strobe',
  candle_mode: 'candle',
  aux_rgb_voltage_again: 'voltage (again)',
  aux_aw2016_breathing: 'breathing',
  aux_aw2016_breathing_fast: 'breathing fast',
  aux_aw2016_breathing_heavy: 'breathing heavy',
};

/** Readable label of a portable key: override, else known prefixes dropped and `_` → space. */
export function factLabel(key: string): string {
  if (LABEL_OVERRIDES[key]) return LABEL_OVERRIDES[key];
  let k = key;
  for (const p of PREFIXES) {
    if (k.startsWith(p) && k.length > p.length) { k = p === 'cm_aux' ? `aux ${k.slice(p.length)}` : k.slice(p.length); break; }
  }
  return k.replace(/_/g, ' ').trim();
}

/** The entries of a fact list as choice options, or undefined when the build lacks the list. */
export function factOptions(facts: BuildFacts | undefined, fact: FactList): ChoiceOption[] | undefined {
  const list = facts?.[fact];
  return list?.map((i) => ({ value: i.value, key: factKey(i.name), label: factLabel(factKey(i.name)) }));
}
