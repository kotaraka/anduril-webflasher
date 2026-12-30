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

describe('a failed flash with a host that has its own Retry', () => {
  const failed = { ...lost, retry: { stage: 'flash' } } as unknown as Partial<SessionState>;
  const html = (state: Partial<SessionState>, v: Partial<ViewInput> = {}) =>
    view({ state: { ...idle, ...state } as SessionState, apis: { serial: true, usb: true }, waitingForConnect: false, busy: false, selectOnly: true, adapters: [ch340], flasherUrl: 'https://flasher.example/', ...v }).html;
  it('leaves the retry key out, and keeps it for others', () => {
    expect(html(failed)).toContain('data-action="retry-flash"');
    expect(html(failed)).toContain('press "reconnect and retry"');
    expect(html(failed, { hostRetry: true })).not.toContain('retry-flash');
    expect(html(failed, { hostRetry: true })).toContain('press the page\'s "Retry" button');
    expect(html(failed, { hostRetry: true })).toContain('href="https://flasher.example/"');
  });
  it('still asks for the press that confirms it', () => {
    const asking = { phase: { name: 'confirming', changes: [], retry: { stage: 'flash' } }, retry: { stage: 'flash' } } as unknown as Partial<SessionState>;
    expect(html(asking, { hostRetry: true, armed: true })).toContain('data-action="confirm-write"');
  });
});
