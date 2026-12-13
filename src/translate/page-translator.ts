// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import type { TranslationOptions, TranslationState, TranslationStateEvent } from '../types';

const CACHE_MAX = 5000;
const base = (l: string) => l.toLowerCase().split(/[-_]/)[0];

export function createPageTranslator(
  getOptions: () => TranslationOptions,
  onState: (s: TranslationStateEvent) => void,
) {
  const cache = new Map<string, string>(); // insertion order doubles as LRU order
  let enabled = getOptions().enabled;
  // source: the page's resolved language (also when skipped); target: what this document is translated into.
  // translating: the host agreed to translate this document; begun: its first batch arrived.
  let doc: { id: string; source: string | null; target: string; translating: boolean; begun: boolean } | null = null;
  const emit = (state: TranslationState) => onState({ state, source: doc?.source ?? undefined, target: doc?.target ?? getOptions().target });

  async function page(d: any) {
    const o = getOptions();
    doc = { id: d.docId, source: null, target: o.target, translating: false, begun: false };
    if (!enabled) { emit('off'); return { translate: false }; }
    emit('detecting');
    try {
      const source = await o.resolveSource({ url: d.url, declaredLanguage: d.lang, sample: d.sample, sourceHint: o.sourceHint });
      if (doc?.id !== d.docId) return null;
      if (source) doc.source = source;
      if (!source || base(source) === base(o.target)) { emit('skipped'); return { translate: false }; }
      doc.translating = true;
      // 'translating' waits for the first batch: a page whose walker finds no text sends none.
      emit('detecting');
      return { translate: true };
    } catch {
      if (doc?.id === d.docId) emit('error');
      return { translate: false };
    }
  }

  async function batch(d: any) {
    const o = getOptions();
    const cur = doc;
    // a target changed since this document was set up: its results belong to the old target
    if (!enabled || !cur || cur.id !== d.docId || !cur.translating || cur.target !== o.target) return null;
    if (!cur.begun) {
      cur.begun = true;
      emit('translating');
    }
    const source = cur.source!;
    const key = (t: string) => `${source}|${cur.target}|${t}`;
    const out = new Map<number, string | null>();
    const misses: { id: number; text: string }[] = [];
    for (const i of d.items as { id: number; text: string }[]) {
      const hit = cache.get(key(i.text));
      if (hit === undefined) misses.push(i);
      else { cache.delete(key(i.text)); cache.set(key(i.text), hit); out.set(i.id, hit); }
    }
    if (misses.length) {
      try {
        const res = await o.translate(misses.map((m) => m.text), source, cur.target);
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
    if (doc !== cur || cur.target !== getOptions().target) return null; // the page moved on while this batch was away
    emit('done');
    return { items: (d.items as { id: number }[]).map((i) => ({ id: i.id, text: out.get(i.id) ?? null })) };
  }

  return {
    handle(d: any): Promise<unknown | null> {
      return d.type === 'page' ? page(d) : d.type === 'batch' ? batch(d) : Promise.resolve(null);
    },
    setEnabled(on: boolean) {
      enabled = on;
      // The walker re-sends 'page' after being enabled, which resolves the source.
      emit(!on ? 'off' : doc?.begun ? 'done' : 'detecting');
    },
    // The host changed the target: the next 'page' message starts a document for it, so results for the old one are dropped.
    retarget() {
      doc = doc && { ...doc, id: '', translating: false, begun: false, source: null, target: getOptions().target };
      emit(enabled ? 'detecting' : 'off');
    },
  };
}
