// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
// The view closing with a page half translated. Hooks are stood in by hand: the package has no renderer to test with.
const mockEffects: (() => void | (() => void))[] = [];
jest.mock('react', () => ({
  ...jest.requireActual('react'),
  useRef: (v: unknown) => ({ current: v }),
  useEffect: (f: () => void) => void mockEffects.push(f),
  useImperativeHandle: () => {},
}));
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => ({}), requireNativeViewManager: () => 'NativeBrowser' }));

import { BrowserView } from '../../src';

beforeEach(() => { jest.useFakeTimers(); mockEffects.length = 0; });
afterEach(() => jest.useRealTimers());

function mount() {
  const onStalled = jest.fn();
  const onTranslationState = jest.fn();
  const native = { reply: jest.fn(), evaluateInPage: jest.fn() };
  const outer = (BrowserView as any).render({
    initialUrl: 'https://a.de/', container: { kind: 'ephemeral' }, consent: 'off', onTranslationState,
    translation: {
      target: 'en', enabled: true, onStalled, resolveSource: async () => 'de',
      translate: async (t: string[]) => t.map((x) => ({ draft: `d:${x}` })), refine: async (t: string[]) => t.map(() => null),
    },
  }, null);
  const view = outer.type.render(outer.props, null);
  view.props.ref.current = native;
  const run = () => mockEffects.map((f) => f()).filter((c): c is () => void => typeof c === 'function');
  let seq = 0;
  const say = async (data: object) => {
    view.props.onMessage({ nativeEvent: { channel: 'page', data: JSON.stringify({ seq: ++seq, data }), origin: 'https://a.de', isMainFrame: true, replyId: `${seq}` } });
    await jest.advanceTimersByTimeAsync(0);
    return JSON.parse(native.reply.mock.calls.at(-1)[1]).data;
  };
  const page = (docId: string) => say({ type: 'page', docId, url: 'https://a.de/', lang: 'de', sample: 'hallo' });
  const batch = (docId: string) => say({ type: 'batch', docId, items: [{ id: 0, text: 'hallo', role: 'article' }] });
  return { run, page, batch, native, onStalled, onTranslationState };
}

test('closing the view while a page is refining ends its time limit: nothing is reported or said later', async () => {
  const v = mount();
  const cleanups = v.run();
  await v.page('d1');
  await v.batch('d1');
  expect(v.onTranslationState).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'refining' }));
  v.onTranslationState.mockClear();
  cleanups.forEach((c) => c());
  await jest.advanceTimersByTimeAsync(300_000);
  expect(v.onStalled).not.toHaveBeenCalled();
  expect(v.onTranslationState).not.toHaveBeenCalled();
  expect(jest.getTimerCount()).toBe(0);
});

test('effects that run again on a live view make the page ask again, and it translates', async () => {
  const v = mount();
  const cleanups = v.run();
  await v.page('d1');
  await v.batch('d1');
  expect(v.native.evaluateInPage).not.toHaveBeenCalled();
  cleanups.forEach((c) => c());
  v.run();
  expect(v.native.evaluateInPage).toHaveBeenCalledWith(expect.stringContaining('reload()'));
  expect(await v.page('d2')).toEqual({ translate: true });
  expect(await v.batch('d2')).toEqual({ items: [{ id: 0, text: 'd:hallo', refine: true }] });
});
