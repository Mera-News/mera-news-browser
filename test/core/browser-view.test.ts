// Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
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
