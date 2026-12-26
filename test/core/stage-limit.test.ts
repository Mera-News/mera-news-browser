// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createPageTranslator } from '../../src/translate/page-translator';
import type { StallEvent, TranslationOptions, TranslationState } from '../../src/types';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const never = () => new Promise<never>(() => {});
const after = <T>(ms: number, v: T) => new Promise<T>((r) => setTimeout(() => r(v), ms));

function setup(over: Partial<TranslationOptions> = {}) {
  const stalls: StallEvent[] = [];
  const opts: TranslationOptions = {
    target: 'en', enabled: true, resolveSource: async () => 'de',
    translate: async (t) => t.map((x) => ({ draft: `d:${x}` })),
    refine: async (t) => t.map((x) => `R:${x}`),
    onStalled: (e) => stalls.push(e),
    ...over,
  };
  const states: TranslationState[] = [];
  const t = createPageTranslator(() => opts, (s) => states.push(s.state));
  const page = (docId = 'd1') => t.handle({ type: 'page', docId, url: 'https://a.de/', lang: 'de', sample: 'hallo' });
  const batch = (ids: number[], docId = 'd1') =>
    t.handle({ type: 'batch', docId, items: ids.map((id) => ({ id, text: `t${id}`, role: 'article' })) }) as Promise<any>;
  const refine = (ids: number[], left: number, docId = 'd1') =>
    t.handle({ type: 'refine', docId, left, items: ids.map((id) => ({ id, text: `t${id}`, role: 'article' })) }) as Promise<any>;
  return { t, opts, states, stalls, page, batch, refine };
}

test('a batch slower than the page will wait is answered in time, and its late drafts start no refining', async () => {
  const s = setup({ translate: (t) => after(70_000, t.map((x) => ({ draft: `d:${x}` }))) });
  await s.page();
  const reply = s.batch([0]);
  await jest.advanceTimersByTimeAsync(56_000);
  expect(await reply).toBeNull(); // before the native 60 s window closes
  expect(s.states.at(-1)).toBe('error'); // nothing on this page was translated
  await jest.advanceTimersByTimeAsync(600_000);
  expect(s.states).not.toContain('refining');
  expect(s.stalls).toEqual([{ stage: 'translating', ms: 55_000, batches: 1, refines: 0, shown: 0, drafts: 0 }]);
});

test('a hung batch on a page that already shows translations ends quietly, with no error', async () => {
  let n = 0;
  const s = setup({ translate: (t) => (n++ ? never() : Promise.resolve(t.map((x) => `f:${x}`))) });
  await s.page();
  await s.batch([0]);
  void s.batch([1]);
  await jest.advanceTimersByTimeAsync(56_000);
  expect(s.states).not.toContain('error');
  expect(s.states.at(-1)).toBe('done');
});

test('a hung second pass keeps the drafts and ends refining', async () => {
  const s = setup({ refine: never });
  await s.page();
  await s.batch([0]);
  const reply = s.refine([0], 0);
  await jest.advanceTimersByTimeAsync(56_000);
  expect(await reply).toEqual({ items: [{ id: 0, text: null }] });
  expect(s.states.at(-1)).toBe('done');
  expect(s.states).not.toContain('error');
  expect(s.stalls).toHaveLength(1);
});

test('drafts whose second pass is never asked for: the limit ends refining as done and says so once', async () => {
  const s = setup();
  await s.page();
  await s.batch([0, 1]);
  await jest.advanceTimersByTimeAsync(119_000);
  expect(s.states.at(-1)).toBe('refining');
  await jest.advanceTimersByTimeAsync(2_000);
  expect(s.states.at(-1)).toBe('done');
  expect(s.states).not.toContain('error');
  expect(s.stalls).toEqual([{ stage: 'refining', ms: 120_000, batches: 1, refines: 0, shown: 2, drafts: 2 }]);
});

test('after the limit the work goes on, and nothing brings the label back or reports twice', async () => {
  const s = setup();
  await s.page();
  await s.batch([0]);
  await jest.advanceTimersByTimeAsync(121_000);
  const from = s.states.length;
  expect(await s.refine([0], 3)).toEqual({ items: [{ id: 0, text: 'R:t0' }] });
  expect(await s.batch([1])).toEqual({ items: [{ id: 1, text: 'd:t1', refine: true }] });
  await jest.advanceTimersByTimeAsync(600_000);
  expect(new Set(s.states.slice(from))).toEqual(new Set(['done']));
  expect(s.stalls).toHaveLength(1);
});

test('once the second passes on screen are in, text added later is translated quietly', async () => {
  const s = setup();
  await s.page();
  await s.batch([0]);
  await s.refine([0], 0);
  expect(s.states.at(-1)).toBe('done');
  const from = s.states.length;
  await s.batch([1]);
  await s.refine([1], 0);
  expect(s.states.slice(from)).not.toContain('refining');
});

test('a new document gets its own time and its own report', async () => {
  const s = setup();
  await s.page();
  await s.batch([0]);
  await jest.advanceTimersByTimeAsync(100_000);
  await s.page('d2');
  await s.batch([1], 'd2');
  await jest.advanceTimersByTimeAsync(100_000);
  expect(s.states.at(-1)).toBe('refining');
  expect(s.stalls).toEqual([]);
  await jest.advanceTimersByTimeAsync(21_000);
  expect(s.states.at(-1)).toBe('done');
  expect(s.stalls).toHaveLength(1);
});

test('turning translation off while work is out stays off, and on again never sits in refining', async () => {
  const s = setup({ refine: (t) => after(5_000, t.map((x) => `R:${x}`)) });
  await s.page();
  await s.batch([0]);
  void s.refine([0], 0);
  s.t.setEnabled(false);
  await jest.advanceTimersByTimeAsync(200_000);
  expect(s.states.at(-1)).toBe('off');
  expect(s.stalls).toEqual([]);
  s.t.setEnabled(true);
  expect(s.states.at(-1)).toBe('done');
});

test('turned off before the walker\'s second pass arrives, then on: the drafts do not hold refining', async () => {
  const s = setup();
  await s.page();
  await s.batch([0]);
  s.t.setEnabled(false);
  expect(await s.refine([0], 0)).toBeNull();
  s.t.setEnabled(true);
  expect(s.states.at(-1)).toBe('done');
});

test('drafts that were all replaced by final text leave no limit running', async () => {
  let n = 0;
  const s = setup({ translate: async (t) => t.map((x) => (n++ ? `f:${x}` : { draft: `d:${x}` })) });
  await s.page();
  await s.batch([0]);
  await s.t.handle({ type: 'batch', docId: 'd1', items: [{ id: 0, text: 't0', role: 'other' }] });
  expect(s.states.at(-1)).toBe('done');
  await jest.advanceTimersByTimeAsync(300_000);
  expect(s.stalls).toEqual([]);
});

test('the limit on a page where nothing was translated ends it in error', async () => {
  const s = setup({ translate: async (t) => t.map((x) => ({ draft: x })) });
  await s.page();
  await s.batch([0]);
  await jest.advanceTimersByTimeAsync(121_000);
  expect(s.states.at(-1)).toBe('error');
});

test('an error stands while the page shows nothing, and a batch that brings text ends it', async () => {
  const answers = [() => Promise.reject(new Error('x')), async () => [null], async () => ['f:t2']];
  const s = setup({ translate: () => answers.shift()!() });
  await s.page();
  await s.batch([0]);
  await s.batch([1]);
  expect(s.states.at(-1)).toBe('error');
  await s.batch([2]);
  expect(s.states.at(-1)).toBe('done');
});
