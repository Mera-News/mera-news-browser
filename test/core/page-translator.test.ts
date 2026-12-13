// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createPageTranslator } from '../../src/translate/page-translator';
import type { TranslationOptions, TranslationState } from '../../src/types';

function setup(over: Partial<TranslationOptions> = {}) {
  const translate = jest.fn(async (t: string[]) => t.map((x) => x.toUpperCase()));
  const resolveSource = jest.fn(async () => 'de' as string | null);
  const opts: TranslationOptions = { target: 'en', enabled: true, resolveSource, translate, ...over };
  const states: TranslationState[] = [];
  const events: any[] = [];
  const t = createPageTranslator(() => opts, (s) => { events.push(s); states.push(s.state); });
  const page = (docId = 'd1', lang: string | null = 'de') => t.handle({ type: 'page', docId, url: 'https://a.de/', lang, sample: 'hallo' });
  const batch = (texts: string[], docId = 'd1') => t.handle({ type: 'batch', docId, items: texts.map((text, id) => ({ id, text })) });
  return { t, opts, events, translate, resolveSource, states, page, batch };
}

test('resolves the source, then translates a batch', async () => {
  const s = setup();
  expect(await s.page()).toEqual({ translate: true });
  expect(s.resolveSource).toHaveBeenCalledWith({ url: 'https://a.de/', declaredLanguage: 'de', sample: 'hallo', sourceHint: undefined });
  expect(await s.batch(['a', 'b'])).toEqual({ items: [{ id: 0, text: 'A' }, { id: 1, text: 'B' }] });
  expect(s.translate).toHaveBeenCalledWith(['a', 'b'], 'de', 'en', ['other', 'other']);
  expect(s.states).toEqual(['detecting', 'detecting', 'translating', 'done']);
});

test('an approved page that never sends a batch is not left translating', async () => {
  const s = setup();
  expect(await s.page()).toEqual({ translate: true });
  expect(s.states).not.toContain('translating');
  expect(s.events.at(-1)).toEqual({ state: 'detecting', source: 'de', target: 'en' });
  s.t.setEnabled(false);
  s.t.setEnabled(true);
  expect(s.states.at(-1)).toBe('detecting');
});

test('only the first batch of a page says translating', async () => {
  const s = setup();
  await s.page();
  await s.batch(['a']);
  await s.batch(['b']);
  expect(s.states).toEqual(['detecting', 'detecting', 'translating', 'done', 'done']);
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
  expect(s.translate).toHaveBeenLastCalledWith(['b'], 'de', 'en', ['other']);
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

test('state events carry the page source and the target they apply to', async () => {
  const s = setup();
  await s.page();
  await s.batch(['a']);
  expect(s.events.at(-1)).toEqual({ state: 'done', source: 'de', target: 'en' });
  const same = setup({ resolveSource: async () => 'nl', target: 'nl' });
  await same.page();
  expect(same.events.at(-1)).toEqual({ state: 'skipped', source: 'nl', target: 'nl' });
});

test('a target switch drops old-target results, translates anew and reuses the cache on switch back', async () => {
  let release!: () => void;
  const s = setup({ translate: jest.fn(async (t: string[], _s: string, to: string) => {
    if (to === 'en' && t[0] === 'slow') await new Promise<void>((r) => { release = r; });
    return t.map((x) => `${to}:${x}`);
  }) });
  await s.page('d1');
  expect(await s.batch(['a'], 'd1')).toEqual({ items: [{ id: 0, text: 'en:a' }] });
  const late = s.batch(['slow'], 'd1');
  s.opts.target = 'hi';
  s.t.retarget();
  expect(s.events.at(-1)).toEqual({ state: 'detecting', source: undefined, target: 'hi' });
  release();
  expect(await late).toBeNull();
  expect(await s.batch(['a'], 'd1')).toBeNull(); // the old document is gone
  await s.page('d2');
  expect(await s.batch(['a'], 'd2')).toEqual({ items: [{ id: 0, text: 'hi:a' }] });
  expect(s.events.at(-1)).toEqual({ state: 'done', source: 'de', target: 'hi' });
  s.opts.target = 'en';
  s.t.retarget();
  await s.page('d3');
  const calls = (s.opts.translate as jest.Mock).mock.calls.length;
  expect(await s.batch(['a'], 'd3')).toEqual({ items: [{ id: 0, text: 'en:a' }] });
  expect((s.opts.translate as jest.Mock).mock.calls.length).toBe(calls); // served from the cache
});

test('disable then enable reuses the cache', async () => {
  const s = setup();
  await s.page();
  await s.batch(['a']);
  s.t.setEnabled(false);
  s.t.setEnabled(true);
  expect(s.events.at(-1)).toMatchObject({ state: 'done', source: 'de', target: 'en' });
  await s.batch(['a']);
  expect(s.translate).toHaveBeenCalledTimes(1);
});

test('a target change without a new document drops the batch', async () => {
  const s = setup();
  await s.page();
  s.opts.target = 'fr';
  expect(await s.batch(['a'])).toBeNull();
  expect(s.translate).not.toHaveBeenCalled();
});
