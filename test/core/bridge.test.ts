// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createBridge } from '../../src/bridge';
import type { NativeMessage } from '../../src/types';

const wrap = (channel: string, data: unknown) => JSON.stringify({ seq: 1, channel, data });
const msg = (channel: 'page' | 'consent', data: unknown, over: Partial<NativeMessage> = {}): NativeMessage =>
  ({ channel, data: wrap(channel, data), origin: 'https://a.com', isMainFrame: true, replyId: 'r', ...over });
const page = { type: 'page', docId: 'd', url: 'https://a.com/', lang: 'en', sample: 'x' };
const batch = (n: number, len = 5, docId = 'd') =>
  ({ type: 'batch', docId, items: Array.from({ length: n }, (_, id) => ({ id, text: 'x'.repeat(len) })) });
const ios = () => createBridge({ android: false });

test.each([
  ['valid page', page, true],
  ['valid batch of 40', batch(40), true],
  ['41 items', batch(41), false],
  ['text of 2000', batch(1, 2000), true],
  ['text of 2001', batch(1, 2001), false],
  ['missing docId', { ...page, docId: 5 }, false],
  ['bad item', { type: 'batch', docId: 'd', items: [{ id: 'a', text: 'x' }] }, false],
  ['unknown type', { type: 'zap', docId: 'd' }, false],
  ['sample too long', { ...page, sample: 'x'.repeat(2001) }, false],
  ['batch with roles', { type: 'batch', docId: 'd', items: [{ id: 0, text: 'x', role: 'article' }, { id: 1, text: 'y', role: 'headline' }, { id: 2, text: 'z', role: 'other' }] }, true],
  ['unknown role', { type: 'batch', docId: 'd', items: [{ id: 0, text: 'x', role: 'nav' }] }, false],
  ['refine with left', { type: 'refine', docId: 'd', left: 3, items: [{ id: 0, text: 'x', role: 'article' }] }, true],
  ['empty refine that ends the queue', { type: 'refine', docId: 'd', left: 0, items: [] }, true],
  ['refine without left', { type: 'refine', docId: 'd', items: [] }, false],
  ['refine with a negative left', { type: 'refine', docId: 'd', left: -1, items: [] }, false],
])('page message: %s', (_n, data, ok) => {
  expect(ios().accept(msg('page', data), null) !== null).toBe(ok);
});

test('node ids must be integers in [0, 5000); re-sent ids never exhaust a budget', () => {
  let t = 0;
  const b = createBridge({ android: false, now: () => (t += 1000) });
  for (let i = 0; i < 200; i++) expect(b.accept(msg('page', batch(40)), null)).not.toBeNull();
  for (const id of [5000, -1, 1.5, NaN]) {
    expect(b.accept(msg('page', { type: 'batch', docId: 'd', items: [{ id, text: 'x' }] }), null)).toBeNull();
  }
});

test('rate cap per second', () => {
  let t = 0;
  const b = createBridge({ android: false, now: () => t });
  for (let i = 0; i < 100; i++) expect(b.accept(msg('consent', {}), null)).not.toBeNull();
  expect(b.accept(msg('consent', {}), null)).toBeNull();
  t = 1000;
  expect(b.accept(msg('consent', {}), null)).not.toBeNull();
});

test('consent traffic does not use up the page budget', () => {
  const b = createBridge({ android: false, now: () => 0 });
  for (let i = 0; i < 150; i++) b.accept(msg('consent', {}), null);
  expect(b.accept(msg('page', page), null)).not.toBeNull();
});

test('the exact string the iOS shim posts is accepted', () => {
  const data = JSON.stringify({ seq: 3, channel: 'page', data: page });
  expect(ios().accept({ channel: 'page', data, origin: 'https://a.com', isMainFrame: true, replyId: 'r' }, null))
    .toEqual({ channel: 'page', seq: 3, data: page, replyId: 'r' });
});

test('unparseable, unknown channel and bad shapes are dropped', () => {
  const b = ios();
  expect(b.accept({ ...msg('page', page), data: 'nope' }, null)).toBeNull();
  expect(b.accept({ ...msg('page', page), channel: 'x' as any }, null)).toBeNull();
  expect(b.accept(null as any, null)).toBeNull();
});

test('consent messages pass through with seq and reply id', () => {
  expect(ios().accept(msg('consent', { type: 'init' }), null)).toEqual({ channel: 'consent', seq: 1, data: { type: 'init' }, replyId: 'r' });
});

describe('android', () => {
  const a = () => createBridge({ android: true });
  test('page from the top document is accepted', () => {
    expect(a().accept(msg('page', page), 'https://a.com')).not.toBeNull();
  });
  test('cross-origin page message is dropped', () => {
    expect(a().accept(msg('page', page, { origin: 'https://ads.example' }), 'https://a.com')).toBeNull();
  });
  test('sub-frame page message is dropped', () => {
    expect(a().accept(msg('page', page, { isMainFrame: false }), 'https://a.com')).toBeNull();
  });
  test('no navigation seen yet drops page messages', () => {
    expect(a().accept(msg('page', page), null)).toBeNull();
  });
  test('consent from a sub-frame is allowed', () => {
    expect(a().accept(msg('consent', {}, { isMainFrame: false, origin: 'https://cmp.example' }), 'https://a.com')).not.toBeNull();
  });
});
