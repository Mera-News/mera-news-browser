// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
/** Safety protections; a missing field means on. Read when the view is built. */
export interface Protections { permissions?: boolean; motionSensors?: boolean; dialogLimit?: boolean; httpsUpgrade?: boolean }
export type CookieMode = 'off' | 'reject' | 'accept';
export type Container = { kind: 'site'; key: string } | { kind: 'ephemeral' };
// refining: drafts are shown and second passes are still out.
export type TranslationState = 'off' | 'detecting' | 'skipped' | 'translating' | 'refining' | 'done' | 'error';
export interface TranslationStateEvent {
  state: TranslationState;
  source?: string; // the page's resolved language, set once known (also when state is 'skipped')
  target: string;  // the target the state applies to
}
export interface PageInfo { url: string; declaredLanguage: string | null; sample: string; sourceHint?: string }
/** What a text node is on its page: the article's title or body, a headline link on a page with no article, or anything else. */
export type TextRole = 'article' | 'headline' | 'other';
/** Shown now; the node is then sent to refine() once every node has its first pass. */
export interface Draft { draft: string }
export interface TranslationOptions {
  target: string; enabled: boolean; sourceHint?: string;
  /** Part of every cache key: results made under one tag are never served under another. */
  cacheTag?: string;
  resolveSource(page: PageInfo): Promise<string | null>;             // null = do not translate
  translate(texts: string[], source: string, target: string, roles: TextRole[]): Promise<(string | Draft | null)[]>; // null = keep original
  /** Second pass for drafts, called with the original texts. A string replaces the draft; null keeps it. */
  refine?(texts: string[], source: string, target: string, roles: TextRole[]): Promise<(string | null)[]>;
  /** Article text of the page being shown came from the cache, with no call to translate() or refine(). */
  onCached?(): void;
  /** A stage ran into its time limit and was ended. At most once per page. */
  onStalled?(e: StallEvent): void;
}
/** Counts and a duration only: nothing here says which page it was. */
export interface StallEvent {
  stage: 'translating' | 'refining';
  ms: number;      // how long the stage, or the call that ended it, had run
  batches: number; // first-pass calls the page made
  refines: number; // second-pass calls the page made
  shown: number;   // texts answered with a translation or a draft of one
  drafts: number;  // drafts still waiting for a second pass
}
/** 'wall': a reject sent the page away (a "consent or pay" banner); the view went back and stopped handling banners. */
export interface ConsentEvent { action: 'optOut' | 'optIn'; cmp: string; result: 'done' | 'failed' | 'wall' }
export interface NativeMessage { channel: 'page' | 'consent'; data: string; origin: string; isMainFrame: boolean; replyId: string }
