// Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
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

/** Native reports a page it gave up on after repeated crashes as a load error with these texts. */
export function isCrash(e: { code: number; description: string }): boolean {
  return (e.code === 0 && e.description === 'The page stopped responding.') || (e.code === -1 && e.description === 'The page stopped working');
}

export function getNativeView(): ComponentType<any> {
  return (view ??= requireNativeViewManager('MeraBrowser'));
}
