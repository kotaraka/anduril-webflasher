// @vitest-environment jsdom
// The adapter box, one adapter at a time (Reforge, 2026-12-19): the one chosen or plugged in stays, the others are forgotten
import { describe, expect, it } from 'vitest';
import '../src/widget/index';

type Port = EventTarget & { name: string; getInfo: () => object; forget: () => Promise<void> };

function setup() {
  const ports: Port[] = [];
  const forgot: string[] = [];
  const port = (name: string, usbVendorId?: number, usbProductId?: number): Port => {
    const p = Object.assign(new EventTarget(), {
      name, getInfo: () => ({ usbVendorId, usbProductId }),
      forget: async () => { forgot.push(name); ports.splice(ports.indexOf(p), 1); },
    });
    return p;
  };
  const serial = Object.assign(new EventTarget(), { getPorts: async () => [...ports], requestPort: async () => ports[0] });
  const el = document.createElement('anduril-light') as unknown as HTMLElement & {
    nav: () => unknown; keepOnly: (h: unknown) => Promise<void>; adapters?: { chip: string }[];
  };
  el.nav = () => ({ serial });
  return { ports, forgot, port, serial, el };
}

const boxes = (el: HTMLElement) => [...el.shadowRoot!.querySelectorAll('.adapter-box')].map((b) => b.textContent);

describe('adapter box: one adapter at a time', () => {
  it('a newly plugged-in adapter makes the widget forget the old one', async () => {
    const { ports, forgot, port, serial, el } = setup();
    const com1 = port('COM1');           // a system serial port chosen by mistake
    ports.push(com1);
    document.body.append(el);
    await new Promise((r) => setTimeout(r, 0));
    expect(boxes(el)).toEqual(['UPDI adapter: serial port, plugged in']);
    const ch340 = port('CH340', 0x1a86, 0x7523);
    ports.push(ch340);
    // fired at the new port, bubbling to navigator.serial: the listener there sees the port as the target
    const ev = new Event('connect');
    Object.defineProperty(ev, 'target', { value: ch340 });
    serial.dispatchEvent(ev);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(forgot).toEqual(['COM1']);
    expect(boxes(el)).toEqual(['UPDI adapter: CH340, plugged in']);
    el.remove();
  });

  it('also when the event does not say which adapter: the one new in the list', async () => {
    const { ports, forgot, port, serial, el } = setup();
    ports.push(port('COM1'));
    document.body.append(el);
    await new Promise((r) => setTimeout(r, 0));
    ports.push(port('CH340', 0x1a86, 0x7523));
    serial.dispatchEvent(new Event('connect'));     // target: navigator.serial itself
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
    expect(forgot).toEqual(['COM1']);
    expect(boxes(el)).toEqual(['UPDI adapter: CH340, plugged in']);
    el.remove();
  });

  it('select-only: the key opens the chooser and keeps the adapter picked, without reading the light', async () => {
    const { ports, forgot, port, serial, el } = setup();
    const com1 = port('COM1'), ch340 = port('CH340', 0x1a86, 0x7523);
    ports.push(com1);
    let asked = 0;
    serial.requestPort = async () => { asked++; ports.push(ch340); return ch340 as never; };
    el.setAttribute('select-only', '');
    document.body.append(el);
    await new Promise((r) => setTimeout(r, 0));
    (el.shadowRoot!.querySelector('[data-action="connect-updi"]') as HTMLButtonElement).click();
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
    expect(asked).toBe(1);
    expect(forgot).toEqual(['COM1']);
    expect(boxes(el)).toEqual(['UPDI adapter: CH340, plugged in']);
    const session = (el as unknown as { session: { state: { phase: { name: string }; device: unknown } } }).session;
    expect(session.state.phase.name).toBe('idle');      // nothing read
    expect(session.state.device).toBeNull();
    el.remove();
  });

  it('select-only: a closed chooser changes nothing', async () => {
    const { ports, forgot, port, serial, el } = setup();
    ports.push(port('CH340', 0x1a86, 0x7523));
    serial.requestPort = async () => { throw Object.assign(new Error('No port selected by the user.'), { name: 'NotFoundError' }); };
    el.setAttribute('select-only', '');
    document.body.append(el);
    await new Promise((r) => setTimeout(r, 0));
    (el.shadowRoot!.querySelector('[data-action="connect-updi"]') as HTMLButtonElement).click();
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
    expect(forgot).toEqual([]);
    expect(boxes(el)).toEqual(['UPDI adapter: CH340, plugged in']);
    el.remove();
  });

  it('tells the host when an adapter is there and when it is gone', async () => {
    const { ports, port, serial, el } = setup();
    const w = el as unknown as { adapterSelected: boolean };
    const seen: boolean[] = [];
    el.addEventListener('adapter', (e) => seen.push((e as CustomEvent<{ selected: boolean }>).detail.selected));
    expect(w.adapterSelected).toBe(false);
    document.body.append(el);
    await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([false]);
    ports.push(port('CH340', 0x1a86, 0x7523));
    serial.dispatchEvent(new Event('connect'));
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
    expect(w.adapterSelected).toBe(true);
    serial.dispatchEvent(new Event('connect'));          // no change, no event
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
    ports.length = 0;
    serial.dispatchEvent(new Event('disconnect'));
    for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0));
    expect(seen).toEqual([false, true, false]);
    expect(w.adapterSelected).toBe(false);
    el.remove();
  });

  it('says "Not selected" when there is no adapter', async () => {
    const { el } = setup();
    document.body.append(el);
    await new Promise((r) => setTimeout(r, 0));
    expect(boxes(el)).toEqual(['Not selected']);
    el.remove();
  });
});

describe('the flasher page link', () => {
  it('goes to the `flasher` address, else to the catalog', () => {
    const el = document.createElement('anduril-light') as unknown as HTMLElement & { flasherUrl: () => string };
    el.setAttribute('catalog', 'https://host.example/catalog/');
    expect(el.flasherUrl()).toBe('https://host.example/catalog/');
    el.setAttribute('flasher', 'https://zeroflow.github.io/anduril-webflasher/');
    expect(el.flasherUrl()).toBe('https://zeroflow.github.io/anduril-webflasher/');
  });
});
