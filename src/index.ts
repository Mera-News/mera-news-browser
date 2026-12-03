// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { getModule } from './native';

export { BrowserView } from './BrowserView';
export type { BrowserViewProps, BrowserViewHandle } from './BrowserView';
export { isBrowserAvailable } from './native';
export { siteKeyOf } from './site-key';
export type * from './types';

export const capabilities = () =>
  getModule()?.capabilities() ?? { siteContainers: false, allFramesAtStart: false, isolatedWorld: false };
export const sweep = async (keepSiteKeys: string[]) => (await getModule()?.sweep(keepSiteKeys)) ?? { deferred: 0 };
export const wipeSite = async (key: string) => (await getModule()?.wipeSite(key)) ?? { deferred: false };
export const wipeAll = async () => { await getModule()?.wipeAll(); };
