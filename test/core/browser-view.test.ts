// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
jest.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => null,
  requireNativeViewManager: () => { throw new Error('should not be asked for the view'); },
}));
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));

import { BrowserView, capabilities, isBrowserAvailable, sweep, wipeAll, wipeSite } from '../../src';

test('without the native module the view renders nothing and the functions are no-ops', async () => {
  expect(isBrowserAvailable()).toBe(false);
  const props = { initialUrl: 'https://a.com', container: { kind: 'ephemeral' as const }, consent: 'off' as const };
  expect((BrowserView as any).render(props, null)).toBeNull();
  expect(capabilities()).toEqual({ siteContainers: false, allFramesAtStart: false, isolatedWorld: false });
  expect(await sweep(['a.com'])).toEqual({ deferred: 0 });
  expect(await wipeSite('a.com')).toEqual({ deferred: false });
  await expect(wipeAll()).resolves.toBeUndefined();
});
