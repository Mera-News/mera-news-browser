// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import type { TranslationOptions, TranslationState } from '../types';

const CACHE_MAX = 5000;
const base = (l: string) => l.toLowerCase().split(/[-_]/)[0];

export function createPageTranslator(
  getOptions: () => TranslationOptions,
  onState: (s: { state: TranslationState; source?: string }) => void,
) {
  const cache = new Map<string, string>(); // insertion order doubles as LRU order
  let enabled = getOptions().enabled;
  let doc: { id: string; source: string | null } | null = null;
  let lastPage: any = null;
  const emit = (state: TranslationState) => onState({ state, source: doc?.source ?? undefined });

  async function page(d: any) {
    const o = getOptions();
    lastPage = d;
    if (!enabled) { doc = { id: d.docId, source: null }; emit('off'); return { translate: false }; }
    doc = { id: d.docId, source: null };
    emit('detecting');
    try {
      const source = await o.resolveSource({ url: d.url, declaredLanguage: d.lang, sample: d.sample, sourceHint: o.sourceHint });
      if (doc?.id !== d.docId) return null;
      if (!source || base(source) === base(o.target)) { emit('skipped'); return { translate: false }; }
      doc.source = source;
      emit('translating');
      return { translate: true };
    } catch {
      if (doc?.id === d.docId) emit('error');
      return { translate: false };
    }
  }

  async function batch(d: any) {
    const o = getOptions();
    const cur = doc;
    if (!enabled || !cur || cur.id !== d.docId || !cur.source) return null;
    const { source } = cur;
    const key = (t: string) => `${source}|${o.target}|${t}`;
    const out = new Map<number, string | null>();
    const misses: { id: number; text: string }[] = [];
    for (const i of d.items as { id: number; text: string }[]) {
      const hit = cache.get(key(i.text));
      if (hit === undefined) misses.push(i);
      else { cache.delete(key(i.text)); cache.set(key(i.text), hit); out.set(i.id, hit); }
    }
    if (misses.length) {
      try {
        const res = await o.translate(misses.map((m) => m.text), source, o.target);
        misses.forEach((m, n) => {
          const r = res[n] ?? null;
          out.set(m.id, r);
          if (r !== null) {
            cache.set(key(m.text), r);
            if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
          }
        });
      } catch {
        if (doc === cur) emit('error');
        return null;
      }
    }
    if (doc !== cur) return null; // the page moved on while this batch was away
    emit('done');
    return { items: (d.items as { id: number }[]).map((i) => ({ id: i.id, text: out.get(i.id) ?? null })) };
  }

  return {
    handle(d: any): Promise<unknown | null> {
      return d.type === 'page' ? page(d) : d.type === 'batch' ? batch(d) : Promise.resolve(null);
    },
    setEnabled(on: boolean) {
      enabled = on;
      if (on && lastPage && !doc?.source) void page(lastPage); // enabled after a page that was skipped as off
      else emit(!on ? 'off' : doc?.source ? 'translating' : 'detecting');
    },
  };
}
