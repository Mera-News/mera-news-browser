// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
/** Safety protections; a missing field means on. Read when the view is built. */
export interface Protections { permissions?: boolean; motionSensors?: boolean; dialogLimit?: boolean; httpsUpgrade?: boolean }
export type CookieMode = 'off' | 'reject' | 'accept';
export type Container = { kind: 'site'; key: string } | { kind: 'ephemeral' };
export type TranslationState = 'off' | 'detecting' | 'skipped' | 'translating' | 'done' | 'error';
export interface TranslationStateEvent {
  state: TranslationState;
  source?: string; // the page's resolved language, set once known (also when state is 'skipped')
  target: string;  // the target the state applies to
}
export interface PageInfo { url: string; declaredLanguage: string | null; sample: string; sourceHint?: string }
export interface TranslationOptions {
  target: string; enabled: boolean; sourceHint?: string;
  resolveSource(page: PageInfo): Promise<string | null>;             // null = do not translate
  translate(texts: string[], source: string, target: string): Promise<(string | null)[]>; // null = keep original
}
/** 'wall': a reject sent the page away (a "consent or pay" banner); the view went back and stopped handling banners. */
export interface ConsentEvent { action: 'optOut' | 'optIn'; cmp: string; result: 'done' | 'failed' | 'wall' }
export interface NativeMessage { channel: 'page' | 'consent'; data: string; origin: string; isMainFrame: boolean; replyId: string }
