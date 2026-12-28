// Without an adapter, a select-only host's user must always find the keys to choose one
import { describe, expect, it } from 'vitest';
import { view, type ViewInput } from '../src/widget/view';
import { Session, type SessionState } from '../src/core/session';

const idle = new Session({ open: async () => { throw new Error('unused'); }, catalog: {} as never }).state;
const ch340 = { kind: 'updi' as const, chip: 'CH340', status: 'plugged in' as const, handle: {} as never };
const show = (state: Partial<SessionState>, v: Partial<ViewInput> = {}) => {
  const h = view({ state: { ...idle, ...state } as SessionState, apis: { serial: true, usb: true }, waitingForConnect: false, busy: false, selectOnly: true, adapters: [], ...v }).html;
  return { keys: h.includes('connect-updi') && h.includes('connect-usbasp'), none: h.includes('Not selected'), box: h.includes('CH340') };
};
const ready = { phase: { name: 'ready' } } as Partial<SessionState>;
const lost = { phase: { name: 'failed', code: 'connection', message: '' } } as unknown as Partial<SessionState>;

describe('the adapter keys without an adapter', () => {
  it('are shown idle, after a read, and after a lost connection', () => {
    expect(show({})).toMatchObject({ keys: true, none: true });
    expect(show(ready)).toMatchObject({ keys: true, none: true });
    expect(show(lost)).toMatchObject({ keys: true, none: true });
  });
  it('go away after a read once an adapter is chosen', () => {
    expect(show(ready, { adapters: [ch340] })).toEqual({ keys: false, none: false, box: true });
    expect(show(lost, { adapters: [ch340] }).keys).toBe(false);
  });
  it('are left out for other hosts, and while a failed flash waits for its retry', () => {
    expect(show(ready, { selectOnly: false })).toMatchObject({ keys: false, none: true });
    expect(show({ ...ready, retry: { stage: 'flash' } } as unknown as Partial<SessionState>).keys).toBe(false);
  });
});
