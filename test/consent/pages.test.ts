/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://example.com/"}
 */
// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
declare const require: (m: string) => any;
declare const __dirname: string;
const { readFileSync } = require('fs');
const { join } = require('path');
import { createConsentHost } from '../../src/consent/host';
import type { ConsentEvent } from '../../src/types';

jest.setTimeout(30000);

// jsdom has no layout: say that every element still in the page is laid out.
Object.defineProperty(HTMLElement.prototype, 'offsetParent', { get() { return this.isConnected ? document.body : null; } });

// Runs the real glue and real autoconsent against a banner; the page's buttons record the click and remove the banner, as a CMP does.
async function run(fixture: string, mode: 'reject' | 'accept', buttons: Record<string, string>) {
  document.body.innerHTML = readFileSync(join(__dirname, '../fixtures/consent', fixture), 'utf8').replace(/^[\s\S]*<body>|<\/body>[\s\S]*$/g, '');
  const clicked: string[] = [];
  const hidden: string[] = [];
  for (const [id, label] of Object.entries(buttons)) {
    document.getElementById(id)!.addEventListener('click', () => {
      clicked.push(label);
      const banner = document.querySelector<HTMLElement>('[style*="position:fixed"]')!;
      if (banner.style.display === 'none' || banner.hidden) hidden.push(label);
      banner.remove();
    });
  }
  const events: ConsentEvent[] = [];
  const host = createConsentHost({ mode, onConsent: (e) => events.push(e) });
  (globalThis as any).__meraPost = (_c: string, data: unknown) => host.handle(data, { url: location.href, isMainFrame: true });
  jest.isolateModules(() => { require('../../src/injected/consent-glue'); });
  const t = Date.now();
  while (!events.length && Date.now() - t < 20000) await new Promise((r) => setTimeout(r, 100));
  return { clicked, hidden, events };
}

const cases = [
  ['onetrust.html', 'Onetrust', { 'onetrust-reject-all-handler': 'reject', 'onetrust-accept-btn-handler': 'accept' }],
  ['didomi.html', 'didomi', { 'didomi-notice-disagree-button': 'reject', 'didomi-notice-agree-button': 'accept' }],
] as const;

describe.each(cases)('%s', (fixture, cmp, buttons) => {
  test.each([['reject', 'optOut'], ['accept', 'optIn']] as const)('%s mode clicks the %s button', async (mode, action) => {
    const { clicked, hidden, events } = await run(fixture, mode, buttons);
    expect(clicked).toEqual([mode]);
    expect(hidden).toEqual([]);
    expect(events).toEqual([{ action, cmp, result: 'done' }]);
  });
});
