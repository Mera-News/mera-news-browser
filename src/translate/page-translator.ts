// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import type { StallEvent, TextRole, TranslationOptions, TranslationState, TranslationStateEvent } from '../types';

const CACHE_MAX = 5000;
// Native answers a page message with null after 60 s and the walker moves on. A host call is given up before
// that, so host and walker always agree on what was answered.
const REPLY_MS = 55_000;
// On-screen text goes first in both passes, so it is final within one first pass and one second pass: two
// 60 s windows. Past that nothing ends the stage, or new text keeps extending it.
const REFINING_MS = 120_000;
const base = (l: string) => l.toLowerCase().split(/[-_]/)[0];

// Counts seconds in which the app ran: a phone locked mid-page is not a slow page, which a timeout would call it.
function after(ms: number, run: () => void): () => void {
  let left = ms / 1000;
  const t = setInterval(() => { if (--left <= 0) { clearInterval(t); run(); } }, 1000);
  return () => clearInterval(t);
}

const LATE = Symbol('late');
function inTime<T>(p: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const cancel = after(REPLY_MS, () => reject(LATE));
    p.then(resolve, reject).finally(cancel);
  });
}

export function createPageTranslator(
  getOptions: () => TranslationOptions,
  onState: (s: TranslationStateEvent) => void,
  /** Makes the page send its first message again. */
  askAgain: () => void = () => {},
) {
  const cache = new Map<string, string>(); // insertion order doubles as LRU order
  let enabled = getOptions().enabled;
  // source: the page's resolved language (also when skipped); target: what this document is translated into.
  // translating: the host agreed to translate this document; begun: its first batch arrived.
  // drafts: nodes showing a draft that awaits its second pass; while any do, the document is refining.
  // ended: refining is over for this document (what is on screen is final, or the limit hit); the rest goes on quietly.
  // shown: texts answered with a translation or a draft of one. A draft that is only the original is neither.
  // blank: the drafts of batches that showed nothing at all; failed: their second pass brought nothing either.
  // errored: a batch or its second pass came to nothing.
  type Doc = {
    id: string; source: string | null; target: string; translating: boolean; begun: boolean; drafts: Set<number>;
    ended: boolean; stalled: boolean; batches: number; refines: number; shown: number;
    blank: Set<number>; failed: boolean; errored: boolean;
  };
  const newDoc = (d: Pick<Doc, 'id' | 'target'>): Doc =>
    ({ ...d, source: null, translating: false, begun: false, drafts: new Set(), ended: false, stalled: false, batches: 0, refines: 0, shown: 0, blank: new Set(), failed: false, errored: false });
  let doc: Doc | null = null;
  let stopLimit: (() => void) | undefined;
  // A source found after its page stopped waiting: kept for the page's next message, so it is not looked for twice.
  let found: { url: string; source: string } | null = null;
  const emit = (state: TranslationState) => onState({ state, source: doc?.source ?? undefined, target: doc?.target ?? getOptions().target });

  const stopTimer = () => { stopLimit?.(); stopLimit = undefined; };
  const end = (cur: Doc) => {
    cur.ended = true;
    cur.drafts.clear();
    stopTimer();
  };
  const stall = (cur: Doc, stage: StallEvent['stage'], ms: number) => {
    if (cur.stalled || cur.ended) return;
    cur.stalled = true;
    getOptions().onStalled?.({ stage, ms, batches: cur.batches, refines: cur.refines, shown: cur.shown, drafts: cur.drafts.size });
  };
  // What the document is once some of its text is translated.
  const progress = (cur: Doc) => {
    if (!cur.drafts.size) {
      stopTimer();
      return emit('done');
    }
    stopLimit ??= after(REFINING_MS, () => {
      stall(cur, 'refining', REFINING_MS);
      end(cur);
      emit(cur.shown ? 'done' : 'error');
    });
    emit('refining');
  };
  const start = (d: Doc) => { stopTimer(); doc = d; };

  async function page(d: any) {
    const o = getOptions();
    const cur = newDoc({ id: d.docId, target: o.target });
    start(cur);
    if (!enabled) { emit('off'); return { translate: false }; }
    emit('detecting');
    try {
      const kept = found?.url === d.url ? found!.source : null;
      found = null;
      const asked = Date.now();
      const source = kept ?? (await o.resolveSource({ url: d.url, declaredLanguage: d.lang, sample: d.sample, sourceHint: o.sourceHint }));
      if (doc !== cur) return null;
      if (!enabled) return { translate: false }; // turned off meanwhile: turning it on asks again
      if (source) cur.source = source;
      if (!source || base(source) === base(o.target)) { emit('skipped'); return { translate: false }; }
      // The host may have waited for a download, and native answered the page long ago. Wall time: native's clock
      // ran while the app was away too.
      if (Date.now() - asked > REPLY_MS) {
        found = { url: d.url, source };
        askAgain();
        return null;
      }
      cur.translating = true;
      // 'translating' waits for the first batch: a page whose walker finds no text sends none.
      emit('detecting');
      return { translate: true };
    } catch {
      if (doc === cur) emit('error');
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
    cur.batches++;
    if (!cur.begun) {
      cur.begun = true;
      emit('translating');
    }
    const out = new Map<number, { text: string | null; refine?: true }>();
    const misses: { id: number; text: string; role: TextRole }[] = [];
    let kept = false;
    for (const i of d.items as { id: number; text: string; role?: string }[]) {
      const role = roleOf(i);
      const refined = hit(keyOf('r', role, cur, i.text));
      const done = refined ?? hit(keyOf('f', role, cur, i.text));
      kept ||= refined !== undefined || (done !== undefined && role !== 'other');
      const draft = done === undefined && o.refine ? hit(keyOf('d', role, cur, i.text)) : undefined;
      if (done !== undefined) out.set(i.id, { text: done });
      else if (draft !== undefined) out.set(i.id, { text: draft, refine: true });
      else misses.push({ id: i.id, text: i.text, role });
    }
    if (kept) o.onCached?.();
    if (misses.length) {
      try {
        const res = await inTime(o.translate(misses.map((m) => m.text), cur.source!, cur.target, misses.map((m) => m.role)));
        misses.forEach((m, n) => {
          const r = res[n] ?? null;
          if (typeof r === 'string') {
            out.set(m.id, { text: r });
            put(keyOf('f', m.role, cur, m.text), r);
          } else if (r && typeof r.draft === 'string') {
            // A draft from a host with no refine is just its result.
            out.set(m.id, o.refine ? { text: r.draft, refine: true } : { text: r.draft });
            // The original as a draft is no first pass: kept, a revisit would never get one.
            if (r.draft !== m.text) put(keyOf(o.refine ? 'd' : 'f', m.role, cur, m.text), r.draft);
          } else out.set(m.id, { text: null });
        });
      } catch (e) {
        if (doc !== cur || !enabled) return null;
        // Out of time on a page that already shows translations is not a failed page.
        if (e === LATE && cur.shown) {
          if (cur.drafts.size) stall(cur, 'refining', REPLY_MS);
          progress(cur);
        } else {
          if (e === LATE) stall(cur, 'translating', REPLY_MS);
          cur.errored = true;
          emit('error');
        }
        return null;
      }
    }
    if (doc !== cur || cur.target !== getOptions().target) return null; // the page moved on while this batch was away
    // A node sent again (a new role) may now be final. Refining starts with the first draft, not with the
    // walker's refine: on a slow phone the cloud has answered by then and the refine returns at once.
    const items = d.items as { id: number; text: string }[];
    const blank = (i: { id: number; text: string }) => !!out.get(i.id)?.refine && out.get(i.id)!.text === i.text;
    const shown = items.filter((i) => (out.get(i.id)?.text ?? null) !== null && !blank(i)).length;
    cur.shown += shown;
    for (const [id, r] of out) {
      if (r.refine && !cur.ended) cur.drafts.add(id);
      else cur.drafts.delete(id);
    }
    for (const i of items) {
      if (!shown && blank(i)) cur.blank.add(i.id);
      else cur.blank.delete(i.id);
    }
    // After an error, a batch with nothing to show does not make a page that shows nothing done.
    if (enabled && (cur.shown || cur.drafts.size || !cur.errored)) progress(cur);
    return { items: items.map((i) => ({ id: i.id, ...(out.get(i.id) ?? { text: null }) })) };
  }

  // Second passes for drafts. The walker says how many nodes on screen still wait, so 'refining' ends when
  // what the reader sees is final; the rest goes on quietly. A failed pass keeps the drafts.
  async function refine(d: any) {
    const o = getOptions();
    const cur = doc;
    if (!current(cur, d) || !o.refine) return null;
    const items = d.items as { id: number; text: string; role?: string }[];
    if (items.length) cur.refines++;
    const out = new Map<number, string | null>();
    const misses = items.filter((i) => {
      const r = hit(keyOf('r', 'other', cur, i.text));
      if (r !== undefined) out.set(i.id, r);
      return r === undefined;
    });
    if (misses.length) {
      let res: (string | null)[] = [];
      try {
        res = await inTime(o.refine(misses.map((m) => m.text), cur.source!, cur.target, misses.map(roleOf)));
      } catch (e) {
        // the drafts stay
        if (e === LATE && doc === cur && enabled) stall(cur, 'refining', REPLY_MS);
      }
      misses.forEach((m, n) => {
        const r = typeof res[n] === 'string' ? (res[n] as string) : null;
        out.set(m.id, r);
        if (r !== null) put(keyOf('r', 'other', cur, m.text), r);
      });
    }
    // Turned off meanwhile: the walker sends these again once it is back on.
    if (doc !== cur || !enabled || cur.target !== getOptions().target) return null;
    const blank = items.filter((i) => cur.blank.has(i.id));
    if (blank.length) {
      const landed = blank.filter((i) => (out.get(i.id) ?? null) !== null).length;
      cur.shown += landed;
      cur.failed = !landed;
      if (landed) cur.blank.clear();
    }
    // With no draft out there is nothing to end: the state (an error too) stands.
    if (d.left === 0 && (cur.drafts.size || cur.failed)) {
      end(cur);
      // A name reads the same in both languages: its batch coming to nothing is no error on a page that shows text.
      emit(cur.failed && !cur.shown ? 'error' : 'done');
      cur.errored ||= cur.failed && !cur.shown;
      cur.failed = false;
    }
    return { items: items.map((i) => ({ id: i.id, text: out.get(i.id) ?? null })) };
  }

  return {
    handle(d: any): Promise<unknown | null> {
      return d.type === 'page' ? page(d) : d.type === 'batch' ? batch(d) : d.type === 'refine' ? refine(d) : Promise.resolve(null);
    },
    setEnabled(on: boolean) {
      enabled = on;
      // Second passes asked for while off are lost, so what was still a draft is not waited for later.
      if (!on && doc?.begun) end(doc);
      // The walker re-sends 'page' after being enabled, which resolves the source.
      emit(!on ? 'off' : doc?.begun ? 'done' : 'detecting');
    },
    // The host changed the target: the next 'page' message starts a document for it, so results for the old one are dropped.
    retarget() {
      found = null;
      if (doc) start(newDoc({ id: '', target: getOptions().target }));
      emit(enabled ? 'detecting' : 'off');
    },
    // The view closed: no limit runs on and work still out lands nowhere. A new 'page' message starts afresh.
    dispose() {
      stopTimer();
      doc = null;
    },
  };
}
