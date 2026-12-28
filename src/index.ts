// Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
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
