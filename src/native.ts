// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { requireNativeViewManager, requireOptionalNativeModule } from 'expo-modules-core';
import type { ComponentType } from 'react';

export interface MeraBrowserModule {
  capabilities(): { siteContainers: boolean; allFramesAtStart: boolean; isolatedWorld: boolean };
  sweep(keepSiteKeys: string[]): Promise<{ deferred: number }>;
  wipeSite(siteKey: string): Promise<{ deferred: boolean }>;
  wipeAll(): Promise<void>;
}

let mod: MeraBrowserModule | null | undefined;
let view: ComponentType<any> | undefined;

export function getModule(): MeraBrowserModule | null {
  if (mod === undefined) mod = requireOptionalNativeModule<MeraBrowserModule>('MeraBrowser') ?? null;
  return mod;
}

export function isBrowserAvailable(): boolean {
  return getModule() !== null;
}

export function getNativeView(): ComponentType<any> {
  return (view ??= requireNativeViewManager('MeraBrowser'));
}
