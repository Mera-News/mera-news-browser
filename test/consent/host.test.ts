// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createConsentHost } from '../../src/consent/host';
import type { ConsentEvent } from '../../src/types';

const main = { url: 'https://example.com/', isMainFrame: true };
const frame = { url: 'https://consent.example.net/frame', isMainFrame: false };
type Resp = { config: any; rules: { autoconsent: any[]; compact?: { s: string[]; r: any[] } } };
const init = async (mode: 'reject' | 'accept', f = main) =>
  (await createConsentHost({ mode }).handle({ type: 'init', url: f.url }, f)) as Resp;

test('init answers with the config for the mode', async () => {
  for (const [mode, action] of [['reject', 'optOut'], ['accept', 'optIn']] as const) {
    const r = await init(mode);
    expect(r).toMatchObject({ type: 'initResp', config: { enabled: true, autoAction: action, isMainWorld: true, enablePrehide: false, enableCosmeticRules: false } });
  }
});

test('reject mode sends compact rules filtered by frame', async () => {
  const top = await init('reject');
  const sub = await init('reject', frame);
  expect(top.rules.compact!.r.length).toBeGreaterThan(sub.rules.compact!.r.length);
  expect(sub.rules.compact!.r.every((r) => ![20, 22, 10, 12].includes(r[4]))).toBe(true); // none is main-frame only
});

test('accept mode sends only rules that click, for this frame', async () => {
  const top = (await init('accept')).rules.autoconsent;
  const sub = (await init('accept', frame)).rules.autoconsent;
  expect(top.length).toBeGreaterThan(100);
  expect(top.every((r) => JSON.stringify(r.optIn).match(/"(click|waitForThenClick)"/))).toBe(true);
  expect(top.some((r) => r.name === 'didomi')).toBe(true);
  expect(sub.every((r) => r.runContext?.frame === true)).toBe(true);
  // rules that only hide or never click on opt-in are gone
  expect(top.map((r) => r.name)).not.toContain('bing.com-notice-cosmetic');
  expect(top.map((r) => r.name)).not.toContain('Tealium');
  expect(top.map((r) => r.name)).not.toContain('samsung.com');
  expect(top.map((r) => r.name)).not.toContain('dfactory-cookie-notice');
});

test('cosmetic rules are never sent', async () => {
  const reject = await init('reject');
  expect(reject.rules.compact!.r.every((r) => r[2] !== 1)).toBe(true);
  const accept = await init('accept');
  expect(accept.rules.autoconsent.every((r) => !r.cosmetic)).toBe(true);
});

test('onConsent fires once per CMP', async () => {
  const events: ConsentEvent[] = [];
  const host = createConsentHost({ mode: 'reject', onConsent: (e) => events.push(e) });
  const result = { type: 'optOutResult', cmp: 'didomi', result: true, url: main.url };
  expect(await host.handle(result, main)).toBeNull();
  await host.handle(result, main);
  await host.handle({ type: 'autoconsentDone', cmp: 'didomi', url: main.url }, main);
  await host.handle({ type: 'optOutResult', cmp: 'Onetrust', result: false, url: main.url }, main);
  expect(events).toEqual([
    { action: 'optOut', cmp: 'didomi', result: 'done' },
    { action: 'optOut', cmp: 'Onetrust', result: 'failed' },
  ]);
});

test('accept mode reports optIn', async () => {
  const events: ConsentEvent[] = [];
  const host = createConsentHost({ mode: 'accept', onConsent: (e) => events.push(e) });
  await host.handle({ type: 'autoconsentDone', cmp: 'didomi', url: main.url }, main);
  expect(events).toEqual([{ action: 'optIn', cmp: 'didomi', result: 'done' }]);
});

test('eval, unknown and garbage messages get no reply', async () => {
  const onConsent = jest.fn();
  const host = createConsentHost({ mode: 'reject', onConsent });
  for (const m of [{ type: 'eval', id: '1', code: 'alert(1)' }, { type: 'nope' }, { type: 'optOutResult' }, {}, null, undefined, 'init', 42, []]) {
    expect(await host.handle(m, main)).toBeNull();
  }
  expect(onConsent).not.toHaveBeenCalled();
});

test('an iframe known only by its origin still gets url-pattern rules', async () => {
  const origin = { url: 'https://www.dropbox.com', isMainFrame: false };
  const r = (await createConsentHost({ mode: 'reject' }).handle({ type: 'init', url: 'https://www.dropbox.com/x' }, origin)) as Resp;
  const names = r.rules.compact!.s; // compact rules index names in s
  expect(JSON.stringify(r.rules.compact)).toContain('dropbox');
  expect(names.length).toBeGreaterThan(0);
});

test('a stopped host answers nothing, so autoconsent on a new page stays idle', async () => {
  const host = createConsentHost({ mode: 'reject' });
  host.stop();
  expect(await host.handle({ type: 'init', url: main.url }, main)).toBeNull();
});
