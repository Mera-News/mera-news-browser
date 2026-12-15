// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import type { TextRole, TranslationOptions, TranslationState, TranslationStateEvent } from '../types';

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
  // drafts: nodes showing a draft that awaits its second pass; while any do, the document is refining.
  type Doc = { id: string; source: string | null; target: string; translating: boolean; begun: boolean; drafts: Set<number> };
  let doc: Doc | null = null;
  const emit = (state: TranslationState) => onState({ state, source: doc?.source ?? undefined, target: doc?.target ?? getOptions().target });

  async function page(d: any) {
    const o = getOptions();
    doc = { id: d.docId, source: null, target: o.target, translating: false, begun: false, drafts: new Set() };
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

  // Cache entries: f = a final first pass, d = a draft, r = a refined result. A refined text is served
  // straight away, so a revisit shows it with no second pass.
  const keyOf = (kind: 'f' | 'd' | 'r', role: TextRole, cur: Doc, text: string) =>
    `${getOptions().cacheTag ?? ''}|${kind}|${kind === 'r' ? '' : role}|${cur.source}|${cur.target}|${text}`;
  const hit = (k: string) => {
    const v = cache.get(k);
    if (v !== undefined) { cache.delete(k); cache.set(k, v); }
    return v;
  };
  const put = (k: string, v: string) => {
    cache.set(k, v);
    if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
  };
  const current = (cur: Doc | null, d: any): cur is Doc =>
    enabled && !!cur && cur.id === d.docId && cur.translating && cur.target === getOptions().target;
  const roleOf = (i: { role?: unknown }): TextRole => (i.role === 'article' || i.role === 'headline' ? i.role : 'other');

  async function batch(d: any) {
    const o = getOptions();
    const cur = doc;
    // a target changed since this document was set up: its results belong to the old target
    if (!current(cur, d)) return null;
    if (!cur.begun) {
      cur.begun = true;
      emit('translating');
    }
    const out = new Map<number, { text: string | null; refine?: true }>();
    const misses: { id: number; text: string; role: TextRole }[] = [];
    for (const i of d.items as { id: number; text: string; role?: string }[]) {
      const role = roleOf(i);
      const done = hit(keyOf('r', role, cur, i.text)) ?? hit(keyOf('f', role, cur, i.text));
      const draft = done === undefined && o.refine ? hit(keyOf('d', role, cur, i.text)) : undefined;
      if (done !== undefined) out.set(i.id, { text: done });
      else if (draft !== undefined) out.set(i.id, { text: draft, refine: true });
      else misses.push({ id: i.id, text: i.text, role });
    }
    if (misses.length) {
      try {
        const res = await o.translate(misses.map((m) => m.text), cur.source!, cur.target, misses.map((m) => m.role));
        misses.forEach((m, n) => {
          const r = res[n] ?? null;
          if (typeof r === 'string') {
            out.set(m.id, { text: r });
            put(keyOf('f', m.role, cur, m.text), r);
          } else if (r && typeof r.draft === 'string') {
            // A draft from a host with no refine is just its result.
            out.set(m.id, o.refine ? { text: r.draft, refine: true } : { text: r.draft });
            put(keyOf(o.refine ? 'd' : 'f', m.role, cur, m.text), r.draft);
          } else out.set(m.id, { text: null });
        });
      } catch {
        if (doc === cur) emit('error');
        return null;
      }
    }
    if (doc !== cur || cur.target !== getOptions().target) return null; // the page moved on while this batch was away
    // A node sent again (a new role) may now be final. Refining starts with the first draft, not with the
    // walker's refine: on a slow phone the cloud has answered by then and the refine returns at once.
    for (const [id, r] of out) r.refine ? cur.drafts.add(id) : cur.drafts.delete(id);
    emit(cur.drafts.size ? 'refining' : 'done');
    return { items: (d.items as { id: number }[]).map((i) => ({ id: i.id, ...(out.get(i.id) ?? { text: null }) })) };
  }

  // Second passes for drafts. The walker sends these only once every node has its first pass, and says
  // how many are left, so 'refining' ends when its queue does. A failed pass keeps the drafts.
  async function refine(d: any) {
    const o = getOptions();
    const cur = doc;
    if (!current(cur, d) || !o.refine) return null;
    const items = d.items as { id: number; text: string; role?: string }[];
    if (d.left > 0 || items.length > 0) emit('refining');
    const out = new Map<number, string | null>();
    const misses = items.filter((i) => {
      const r = hit(keyOf('r', 'other', cur, i.text));
      if (r !== undefined) out.set(i.id, r);
      return r === undefined;
    });
    if (misses.length) {
      let res: (string | null)[] = [];
      try {
        res = await o.refine(misses.map((m) => m.text), cur.source!, cur.target, misses.map(roleOf));
      } catch {
        // the drafts stay
      }
      misses.forEach((m, n) => {
        const r = typeof res[n] === 'string' ? (res[n] as string) : null;
        out.set(m.id, r);
        if (r !== null) put(keyOf('r', 'other', cur, m.text), r);
      });
    }
    if (doc !== cur || cur.target !== getOptions().target) return null;
    if (d.left === 0) {
      cur.drafts.clear();
      emit('done');
    }
    return { items: items.map((i) => ({ id: i.id, text: out.get(i.id) ?? null })) };
  }

  return {
    handle(d: any): Promise<unknown | null> {
      return d.type === 'page' ? page(d) : d.type === 'batch' ? batch(d) : d.type === 'refine' ? refine(d) : Promise.resolve(null);
    },
    setEnabled(on: boolean) {
      enabled = on;
      // The walker re-sends 'page' after being enabled, which resolves the source.
      emit(!on ? 'off' : doc?.begun ? (doc.drafts.size ? 'refining' : 'done') : 'detecting');
    },
    // The host changed the target: the next 'page' message starts a document for it, so results for the old one are dropped.
    retarget() {
      doc = doc && { ...doc, id: '', translating: false, begun: false, drafts: new Set(), source: null, target: getOptions().target };
      emit(enabled ? 'detecting' : 'off');
    },
  };
}
