// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createPageTranslator } from '../../src/translate/page-translator';
import type { TextRole, TranslationOptions, TranslationState } from '../../src/types';

// A host that drafts article text and refines it: drafts are lower case "d:", refined text "R:".
function setup(over: Partial<TranslationOptions> = {}) {
  const translate = jest.fn(async (t: string[], _s: string, _t: string, roles: TextRole[]) =>
    t.map((x, i) => (roles[i] === 'other' ? `f:${x}` : { draft: `d:${x}` })));
  const refine = jest.fn(async (t: string[]) => t.map((x) => `R:${x}`));
  const opts: TranslationOptions = { target: 'en', enabled: true, resolveSource: async () => 'de', translate, refine, ...over };
  const states: TranslationState[] = [];
  const t = createPageTranslator(() => opts, (s) => states.push(s.state));
  const page = (docId = 'd1') => t.handle({ type: 'page', docId, url: 'https://a.de/', lang: 'de', sample: 'hallo' });
  const batch = (items: [string, TextRole][], docId = 'd1') =>
    t.handle({ type: 'batch', docId, items: items.map(([text, role], id) => ({ id, text, role })) }) as Promise<any>;
  const ref = (items: [string, TextRole][], left: number, docId = 'd1') =>
    t.handle({ type: 'refine', docId, left, items: items.map(([text, role], id) => ({ id, text, role })) }) as Promise<any>;
  return { t, opts, translate, refine, states, page, batch, ref };
}

test('roles reach the host; drafts come back flagged for a second pass; refine replaces them', async () => {
  const s = setup();
  await s.page();
  expect(await s.batch([['titel', 'article'], ['menü', 'other']])).toEqual({
    items: [{ id: 0, text: 'd:titel', refine: true }, { id: 1, text: 'f:menü' }],
  });
  expect(s.translate).toHaveBeenCalledWith(['titel', 'menü'], 'de', 'en', ['article', 'other']);
  expect(await s.ref([['titel', 'article']], 1)).toEqual({ items: [{ id: 0, text: 'R:titel' }] });
  expect(s.refine).toHaveBeenCalledWith(['titel'], 'de', 'en', ['article']);
  expect(s.states.at(-1)).toBe('refining');
  expect(await s.ref([], 0)).toEqual({ items: [] });
  expect(s.states.at(-1)).toBe('done');
});

test('a batch while second passes are out keeps saying refining', async () => {
  const s = setup();
  await s.page();
  await s.batch([['titel', 'article']]);
  await s.ref([['titel', 'article']], 2);
  await s.batch([['neu', 'other']]);
  expect(s.states.at(-1)).toBe('refining');
});

test('a failed refine keeps the drafts silently: no error state', async () => {
  const s = setup({ refine: jest.fn(async () => { throw new Error('down'); }) });
  await s.page();
  await s.batch([['titel', 'article']]);
  expect(await s.ref([['titel', 'article']], 0)).toEqual({ items: [{ id: 0, text: null }] });
  expect(s.states).not.toContain('error');
  expect(s.states.at(-1)).toBe('done');
});

test('a refined text is served at once on a revisit, with no second pass and no refining', async () => {
  const s = setup();
  await s.page();
  await s.batch([['titel', 'article']]);
  await s.ref([['titel', 'article']], 0);
  await s.page('d2');
  s.states.length = 0;
  s.translate.mockClear();
  expect(await s.batch([['titel', 'article']], 'd2')).toEqual({ items: [{ id: 0, text: 'R:titel' }] });
  expect(s.translate).not.toHaveBeenCalled();
  expect(s.states).not.toContain('refining');
});

test('a cached draft is flagged again so it still gets its second pass', async () => {
  const s = setup({ refine: jest.fn(async (t: string[]) => t.map(() => null)) });
  await s.page();
  await s.batch([['titel', 'article']]);
  await s.ref([['titel', 'article']], 0);
  await s.page('d2');
  expect(await s.batch([['titel', 'article']], 'd2')).toEqual({ items: [{ id: 0, text: 'd:titel', refine: true }] });
});

test('the cache is split by role: text translated as other is not served for the article', async () => {
  const s = setup();
  await s.page();
  await s.batch([['nachrichten', 'other']]);
  expect(await s.batch([['nachrichten', 'article']])).toEqual({ items: [{ id: 0, text: 'd:nachrichten', refine: true }] });
});

test('the cache is split by cacheTag', async () => {
  const s = setup({ translate: jest.fn(async (t: string[]) => t.map((x) => `${s.opts.cacheTag}:${x}`)), cacheTag: 'device' });
  await s.page();
  await s.batch([['titel', 'article']]);
  s.opts.cacheTag = 'hybrid';
  expect(await s.batch([['titel', 'article']])).toEqual({ items: [{ id: 0, text: 'hybrid:titel' }] });
});

test('a host without refine gets no second pass: a draft is its result', async () => {
  const s = setup({ refine: undefined });
  await s.page();
  expect(await s.batch([['titel', 'article']])).toEqual({ items: [{ id: 0, text: 'd:titel' }] });
  expect(await s.ref([['titel', 'article']], 0)).toBeNull();
});

test('a refine for an old document is dropped', async () => {
  const s = setup();
  await s.page();
  await s.page('d2');
  expect(await s.ref([['titel', 'article']], 0, 'd1')).toBeNull();
  expect(s.refine).not.toHaveBeenCalled();
});
