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
  await s.t.handle({ type: 'batch', docId: 'd1', items: [{ id: 1, text: 'neu', role: 'other' }] });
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

// A slow phone finishes its last first pass after the cloud answered, so the walker's refine comes
// back at once: 'refining' must start with the first draft, or the host never shows it.
test('a first pass that hands out drafts says refining at once, through later batches', async () => {
  const s = setup();
  await s.page();
  await s.batch([['titel', 'article']]);
  expect(s.states.slice(-2)).toEqual(['translating', 'refining']);
  await s.t.handle({ type: 'batch', docId: 'd1', items: [{ id: 1, text: 'menü', role: 'other' }] });
  expect(s.states.at(-1)).toBe('refining');
  await s.ref([['titel', 'article']], 0);
  expect(s.states.at(-1)).toBe('done');
});

test('a draft sent again as a batch and answered in full ends refining', async () => {
  const s = setup();
  await s.page();
  await s.batch([['titel', 'article']]);
  expect(await s.batch([['titel', 'other']])).toEqual({ items: [{ id: 0, text: 'f:titel' }] });
  expect(s.states.at(-1)).toBe('done');
});

test('a first pass with no drafts says done', async () => {
  const s = setup();
  await s.page();
  await s.batch([['menü', 'other']]);
  expect(s.states.slice(-2)).toEqual(['translating', 'done']);
});

// A host with no first pass for a text hands out the original as its draft, to have it asked again.
const blank = () => {
  const translate = jest.fn(async (t: string[], _s: string, _t: string, roles: TextRole[]): Promise<any[]> =>
    t.map((x, i) => (roles[i] === 'other' ? `f:${x}` : { draft: x })));
  return { translate, refine: jest.fn(async (t: string[]): Promise<(string | null)[]> => t.map(() => null)) };
};

test('a draft that is only the original is not kept: a revisit gets a first pass again', async () => {
  const host = blank();
  const s = setup(host);
  await s.page();
  await s.batch([['titel', 'article']]);
  await s.ref([['titel', 'article']], 0);
  host.translate.mockResolvedValueOnce([{ draft: 'd:titel' }]);
  await s.page('d2');
  expect(await s.batch([['titel', 'article']], 'd2')).toEqual({ items: [{ id: 0, text: 'd:titel', refine: true }] });
  await s.page('d3');
  await s.batch([['titel', 'article']], 'd3');
  expect(host.translate).toHaveBeenCalledTimes(2); // a real draft is kept
});

test('a batch that got nothing from either pass ends in error, not done', async () => {
  const s = setup(blank());
  await s.page();
  await s.batch([['titel', 'article'], ['tekst', 'article']]);
  expect(s.states.at(-1)).toBe('refining');
  await s.ref([['titel', 'article'], ['tekst', 'article']], 0);
  expect(s.states.at(-1)).toBe('error');
  // Also when its second pass was not the last on screen, and for text that came once refining was over.
  const t = setup(blank());
  await t.page();
  await t.batch([['titel', 'article']]);
  await t.ref([['titel', 'article']], 1);
  await t.ref([], 0);
  expect(t.states.at(-1)).toBe('error');
  await t.batch([['tekst', 'article']]);
  await t.ref([['tekst', 'article']], 0);
  expect(t.states.at(-1)).toBe('error');
});

test('one text with words is enough for done: a draft that stayed, or a later pass that landed', async () => {
  const host = blank();
  const s = setup(host);
  host.translate.mockResolvedValueOnce([{ draft: 'd:titel' }, { draft: 'tekst' }]);
  await s.page();
  await s.batch([['titel', 'article'], ['tekst', 'article']]);
  await s.ref([['titel', 'article'], ['tekst', 'article']], 0);
  expect(s.states.at(-1)).toBe('done');
  const later = blank();
  const t = setup(later);
  await t.page();
  await t.batch([['titel', 'article'], ['tekst', 'article']]);
  await t.ref([['titel', 'article']], 1);
  later.refine.mockResolvedValueOnce(['R:tekst']);
  await t.t.handle({ type: 'refine', docId: 'd1', left: 0, items: [{ id: 1, text: 'tekst', role: 'article' }] });
  expect(t.states.at(-1)).toBe('done');
});

// A name reads the same in both languages: the first pass gives it back unchanged, the second gives nothing.
const names = () => {
  const translate = jest.fn(async (t: string[]): Promise<any[]> => t.map((x) => ({ draft: x === 'Merkel' ? x : `d:${x}` })));
  const s = setup({ translate, refine: jest.fn(async (t: string[]): Promise<any[]> => t.map((x) => (x === 'Merkel' ? null : `R:${x}`))) });
  const send = (type: 'batch' | 'refine', items: [number, string][], left?: number) =>
    s.t.handle({ type, docId: 'd1', left, items: items.map(([id, text]) => ({ id, text, role: 'headline' })) });
  return { ...s, send };
};

test('a live page that was done stays done when it adds a headline that is only a name', async () => {
  const s = names();
  await s.page();
  await s.send('batch', [[0, 'titel']]);
  await s.send('refine', [[0, 'titel']], 0);
  expect(s.states.at(-1)).toBe('done');
  await s.send('batch', [[1, 'Merkel']]);
  await s.send('refine', [[1, 'Merkel']], 0);
  expect(s.states.at(-1)).toBe('done');
  expect(s.states).not.toContain('error');
});

test('a headline that is only a name, arriving while drafts still wait, does not end the page in error', async () => {
  const s = names();
  await s.page();
  await s.send('batch', [[0, 'titel']]);
  await s.send('batch', [[1, 'Merkel']]);
  await s.send('refine', [[0, 'titel']], 1);
  expect(s.states.at(-1)).toBe('refining');
  await s.send('refine', [[1, 'Merkel']], 0);
  expect(s.states.at(-1)).toBe('done');
  expect(s.states).not.toContain('error');
});

test('a batch with only a name fails first, then the article translates: the page ends done', async () => {
  const s = names();
  await s.page();
  await s.send('batch', [[0, 'Merkel']]);
  await s.send('refine', [[0, 'Merkel']], 0);
  expect(s.states.at(-1)).toBe('error');
  await s.send('batch', [[1, 'titel']]);
  await s.send('refine', [[1, 'titel']], 0);
  expect(s.states.at(-1)).toBe('done');
});

test('the host hears when article text comes from the cache', async () => {
  const onCached = jest.fn();
  const s = setup({ onCached });
  await s.page();
  await s.batch([['titel', 'article'], ['menü', 'other']]);
  await s.ref([['titel', 'article']], 0);
  await s.page('d2');
  await s.batch([['menü', 'other']], 'd2');
  expect(onCached).not.toHaveBeenCalled();
  await s.batch([['titel', 'article'], ['menü', 'other']], 'd2');
  expect(onCached).toHaveBeenCalledTimes(1);
});
