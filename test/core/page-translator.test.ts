// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createPageTranslator } from '../../src/translate/page-translator';
import type { TranslationOptions, TranslationState } from '../../src/types';

function setup(over: Partial<TranslationOptions> = {}) {
  const translate = jest.fn(async (t: string[]) => t.map((x) => x.toUpperCase()));
  const resolveSource = jest.fn(async () => 'de' as string | null);
  const opts: TranslationOptions = { target: 'en', enabled: true, resolveSource, translate, ...over };
  const states: TranslationState[] = [];
  const t = createPageTranslator(() => opts, (s) => states.push(s.state));
  const page = (docId = 'd1', lang: string | null = 'de') => t.handle({ type: 'page', docId, url: 'https://a.de/', lang, sample: 'hallo' });
  const batch = (texts: string[], docId = 'd1') => t.handle({ type: 'batch', docId, items: texts.map((text, id) => ({ id, text })) });
  return { t, translate, resolveSource, states, page, batch };
}

test('resolves the source, then translates a batch', async () => {
  const s = setup();
  expect(await s.page()).toEqual({ translate: true });
  expect(s.resolveSource).toHaveBeenCalledWith({ url: 'https://a.de/', declaredLanguage: 'de', sample: 'hallo', sourceHint: undefined });
  expect(await s.batch(['a', 'b'])).toEqual({ items: [{ id: 0, text: 'A' }, { id: 1, text: 'B' }] });
  expect(s.translate).toHaveBeenCalledWith(['a', 'b'], 'de', 'en');
  expect(s.states).toEqual(['detecting', 'translating', 'done']);
});

test('null source and same base language skip', async () => {
  const a = setup({ resolveSource: async () => null });
  expect(await a.page()).toEqual({ translate: false });
  expect(a.states.at(-1)).toBe('skipped');
  const b = setup({ resolveSource: async () => 'en-GB' });
  expect(await b.page()).toEqual({ translate: false });
  expect(b.states.at(-1)).toBe('skipped');
  expect(await b.batch(['x'])).toBeNull();
});

test('a batch for an old docId is dropped', async () => {
  const s = setup();
  await s.page('d1');
  await s.page('d2');
  expect(await s.batch(['a'], 'd1')).toBeNull();
  expect(s.translate).not.toHaveBeenCalled();
});

test('a result that lands after navigation is dropped', async () => {
  let release!: () => void;
  const s = setup({ translate: () => new Promise<string[]>((r) => { release = () => r(['A']); }) });
  await s.page('d1');
  const pending = s.batch(['a']);
  await s.page('d2');
  release();
  expect(await pending).toBeNull();
});

test('a repeated text is served from the cache', async () => {
  const s = setup();
  await s.page();
  await s.batch(['a']);
  expect(await s.batch(['a', 'b'])).toEqual({ items: [{ id: 0, text: 'A' }, { id: 1, text: 'B' }] });
  expect(s.translate).toHaveBeenCalledTimes(2);
  expect(s.translate).toHaveBeenLastCalledWith(['b'], 'de', 'en');
});

test('null results keep the original and are not cached', async () => {
  const tr = jest.fn(async () => [null]);
  const s = setup({ translate: tr });
  await s.page();
  expect(await s.batch(['a'])).toEqual({ items: [{ id: 0, text: null }] });
  await s.batch(['a']);
  expect(tr).toHaveBeenCalledTimes(2);
});

test('translate throwing sets the error state', async () => {
  const s = setup({ translate: async () => { throw new Error('x'); } });
  await s.page();
  expect(await s.batch(['a'])).toBeNull();
  expect(s.states.at(-1)).toBe('error');
});

test('disabled translates nothing and reports off; enabling resolves the page', async () => {
  const s = setup({ enabled: false });
  expect(await s.page()).toEqual({ translate: false });
  expect(s.states).toEqual(['off']);
  expect(await s.batch(['a'])).toBeNull();
  s.t.setEnabled(true);
  expect(s.states.at(-1)).toBe('detecting');
  expect(await s.page()).toEqual({ translate: true }); // the walker re-sends 'page' after being enabled
  expect(await s.batch(['a'])).toEqual({ items: [{ id: 0, text: 'A' }] });
});
