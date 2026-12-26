/** @jest-environment jsdom */
/** @jest-environment-options {"url": "https://news.example/live-1"} */
// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
// The walker and the page translator together, on a long live page: a fake host with a slow second engine.
import { createPageTranslator } from '../../src/translate/page-translator';
import type { StallEvent } from '../../src/types';

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const LONG = 'Een lang stuk tekst over de ontwikkelingen van vandaag, met genoeg woorden om als alinea te tellen.';
const post = (n: number) => `<p id="p${n}">${LONG} ${n}</p>`;

let stop: (() => void)[] = [];
afterEach(() => { stop.forEach((f) => f()); stop = []; jest.useRealTimers(); });

async function open(o: { nodes: number; onScreen: number; draftMs: number; refineMs: number; lose?: (m: any) => boolean; fail?: boolean; refine?: (t: string[]) => (string | null)[] }) {
  jest.useFakeTimers();
  jest.resetModules();
  document.body.innerHTML = `<article>${Array.from({ length: o.nodes }, (_, i) => post(i)).join('')}</article>`;
  const log: { at: number; state: string }[] = [];
  const stalls: StallEvent[] = [];
  const t0 = Date.now();
  const sent: any[] = [];
  const host = createPageTranslator(
    () => ({
      target: 'en', enabled: true, resolveSource: async () => 'nl',
      translate: async (t) => { await wait(o.draftMs); if (o.fail) throw new Error('down'); return t.map((x) => ({ draft: `d:${x}` })); },
      refine: async (t) => { await wait(o.refineMs); return o.refine?.(t) ?? t.map((x) => `R:${x}`); },
      onStalled: (e) => stalls.push(e),
    }),
    (e) => log.push({ at: Date.now() - t0, state: e.state }),
  );
  let io: (l: any[]) => void = () => {};
  (globalThis as any).IntersectionObserver = class { constructor(cb: any) { io = cb; } observe() {} disconnect() {} };
  const observers: MutationObserver[] = [];
  const Real = MutationObserver;
  (globalThis as any).MutationObserver = class extends Real { constructor(cb: any) { super(cb); observers.push(this); } };
  (globalThis as any).__meraPost = async (_c: string, m: any) => { sent.push(m); const r = await host.handle(m); return o.lose?.(m) ? null : r; };
  require('../../src/injected/walker');
  (globalThis as any).MutationObserver = Real;
  stop.push(() => observers.forEach((x) => x.disconnect()));
  io(Array.from({ length: o.onScreen }, (_, i) => ({ target: document.getElementById(`p${i}`), isIntersecting: true })));
  const text = (i: number) => document.getElementById(`p${i}`)!.textContent!;
  const refiningMs = () => {
    let total = 0, from: number | null = null;
    for (const e of [...log, { at: Date.now() - t0, state: 'end' }]) {
      if (from !== null) { total += e.at - from; from = null; }
      if (e.state === 'refining') from = e.at;
    }
    return total;
  };
  // As the view does it: the host first, then the page.
  const turn = (on: boolean) => { host.setEnabled(on); (window as any).__meraTranslate.setEnabled(on); };
  return { log, stalls, sent, text, refiningMs, turn, host };
}

// Adds a line to the page every 200 ms for as long as the test runs.
function ticker() {
  const el = document.querySelector('article')!;
  let n = 10_000;
  const t = setInterval(() => el.insertAdjacentHTML('beforeend', post(n++)), 200);
  stop.push(() => clearInterval(t));
}

test('a page that keeps adding text still gets its second passes, and the label ends', async () => {
  const p = await open({ nodes: 60, onScreen: 5, draftMs: 1500, refineMs: 4000 });
  ticker();
  await jest.advanceTimersByTimeAsync(60_000);
  expect(p.sent.some((m) => m.type === 'refine')).toBe(true);
  expect(p.text(0)).toMatch(/^R:/);
  expect(p.log.at(-1)!.state).toBe('done');
  expect(p.refiningMs()).toBeLessThan(10_000);
  expect(p.stalls).toEqual([]);
});

test('a long page ends the label when the text on screen is final, and finishes the rest quietly', async () => {
  const p = await open({ nodes: 440, onScreen: 10, draftMs: 1500, refineMs: 8000 });
  await jest.advanceTimersByTimeAsync(12_000);
  expect(p.log.at(-1)!.state).toBe('done');
  expect(p.text(9)).toMatch(/^R:/);
  expect(p.text(439)).not.toMatch(/^R:/);
  await jest.advanceTimersByTimeAsync(120_000);
  expect(p.text(439)).toMatch(/^R:/);
  expect(p.refiningMs()).toBeLessThan(10_000);
  expect(p.stalls).toEqual([]);
});

test('a batch reply the page never got does not hold refining', async () => {
  // The host answered with drafts; the page heard nothing, so it has no second pass to ask for.
  const p = await open({ nodes: 20, onScreen: 20, draftMs: 100, refineMs: 100, lose: (m) => m.type === 'batch' });
  await jest.advanceTimersByTimeAsync(5_000);
  expect(p.log.map((e) => e.state)).toContain('refining');
  expect(p.log.at(-1)!.state).toBe('done');
  expect(p.stalls).toEqual([]);
});

test('an old answer is not written over text the page changed while it was out', async () => {
  const p = await open({ nodes: 3, onScreen: 3, draftMs: 100, refineMs: 5000 });
  await jest.advanceTimersByTimeAsync(1_000); // drafts shown, second pass out
  document.getElementById('p0')!.firstChild!.nodeValue = `${LONG} nieuw`;
  await jest.advanceTimersByTimeAsync(20_000);
  expect(p.text(0)).toBe(`R:${LONG} nieuw`);
});

test('a page whose translations all failed stays an error', async () => {
  const p = await open({ nodes: 3, onScreen: 3, draftMs: 100, refineMs: 100, fail: true });
  await jest.advanceTimersByTimeAsync(200_000);
  expect(p.log.at(-1)!.state).toBe('error');
  expect(p.stalls).toEqual([]);
});

// The host is off when the second pass reaches it, so it answers nothing; the page took those nodes off its queue.
test.each([
  ['after the answer came', 1_000],
  ['before the answer came', 0],
])('drafts whose second pass was refused while off are refined once translation is on again, %s', async (_name, gap) => {
  let refused = 0;
  const p = await open({ nodes: 3, onScreen: 3, draftMs: 100, refineMs: 100 });
  const real = (globalThis as any).__meraPost;
  (globalThis as any).__meraPost = async (c: string, m: any) => {
    if (m.type !== 'refine' || refused++) return real(c, m);
    p.turn(false);
    const reply = await real(c, m);
    await wait(500);
    return reply;
  };
  await jest.advanceTimersByTimeAsync(200);
  expect(refused).toBe(1);
  await jest.advanceTimersByTimeAsync(gap);
  p.turn(true);
  await jest.advanceTimersByTimeAsync(5_000);
  expect([0, 1, 2].map((i) => p.text(i)[0])).toEqual(['R', 'R', 'R']);
  expect(p.log.at(-1)!.state).toBe('done');
});

test('drafts whose second pass gave nothing as the reader had turned translation off are asked again once it is on', async () => {
  let back = false;
  const p = await open({ nodes: 3, onScreen: 3, draftMs: 100, refineMs: 500, refine: (t) => t.map((x) => (back ? `R:${x}` : null)) });
  await jest.advanceTimersByTimeAsync(300);
  p.turn(false);
  await jest.advanceTimersByTimeAsync(1_000);
  back = true;
  p.turn(true);
  await jest.advanceTimersByTimeAsync(5_000);
  expect([0, 1, 2].map((i) => p.text(i)[0])).toEqual(['R', 'R', 'R']);
});
