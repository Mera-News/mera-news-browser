// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
// A host whose resolveSource waits for a model download: the page stops waiting for the answer at 60 s.
import { createPageTranslator } from '../../src/translate/page-translator';
import type { TranslationState } from '../../src/types';

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function setup(ms: number, source: string | null = 'de') {
  const states: TranslationState[] = [];
  const askAgain = jest.fn();
  const resolveSource = jest.fn(() => new Promise<string | null>((r) => setTimeout(() => r(source), ms)));
  const opts = { target: 'en', enabled: true, resolveSource, translate: async (t: string[]) => t.map((x) => `T:${x}`) };
  const t = createPageTranslator(() => opts, (s) => states.push(s.state), askAgain);
  const page = (docId: string, url = 'https://a.de/') => t.handle({ type: 'page', docId, url, lang: 'de', sample: 'hallo' });
  return { t, states, askAgain, resolveSource, page };
}

test('a source that comes after the page stopped waiting: the page is asked again, once, and translates', async () => {
  const s = setup(90_000);
  const first = s.page('d1');
  await jest.advanceTimersByTimeAsync(90_000);
  expect(await first).toBeNull();
  expect(s.askAgain).toHaveBeenCalledTimes(1);
  // The page's second message gets the answer already found: no second wait, so no loop.
  expect(await s.page('d2')).toEqual({ translate: true });
  expect(s.resolveSource).toHaveBeenCalledTimes(1);
  expect(await s.t.handle({ type: 'batch', docId: 'd2', items: [{ id: 0, text: 'a' }] })).toEqual({ items: [{ id: 0, text: 'T:a' }] });
  expect(s.states.at(-1)).toBe('done');
  expect(s.askAgain).toHaveBeenCalledTimes(1);
});

test('the kept answer is for that page only, and used once', async () => {
  const s = setup(90_000);
  void s.page('d1');
  await jest.advanceTimersByTimeAsync(90_000);
  void s.page('d2', 'https://a.de/other');
  expect(s.resolveSource).toHaveBeenCalledTimes(2);
  void s.page('d3');
  expect(s.resolveSource).toHaveBeenCalledTimes(3);
});

test('an answer in time, a page left meanwhile, a null source and a page turned off ask nothing', async () => {
  const quick = setup(30_000);
  const p = quick.page('d1');
  await jest.advanceTimersByTimeAsync(30_000);
  expect(await p).toEqual({ translate: true });
  const left = setup(90_000);
  void left.page('d1');
  await jest.advanceTimersByTimeAsync(50_000);
  void left.page('d2', 'https://a.de/next');
  await jest.advanceTimersByTimeAsync(45_000); // the first page's answer lands
  expect(left.askAgain).not.toHaveBeenCalled();
  const none = setup(90_000, null);
  void none.page('d1');
  await jest.advanceTimersByTimeAsync(90_000);
  expect(none.states.at(-1)).toBe('skipped');
  const off = setup(90_000);
  void off.page('d1');
  off.t.setEnabled(false);
  await jest.advanceTimersByTimeAsync(90_000);
  for (const x of [quick, none, off]) expect(x.askAgain).not.toHaveBeenCalled();
  expect(off.states.at(-1)).toBe('off');
});
