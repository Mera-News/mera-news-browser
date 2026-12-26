// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
// Page translator: runs in the main frame, swaps leaf text nodes for the host's translations.
export {}; // a module, so its names stay out of the global scope
declare const __meraPost: (channel: 'page', data: unknown) => Promise<any>;

// Never translated or sent: code, form fields and anything the reader can type into.
const SKIP = 'script,style,noscript,template,code,pre,svg,math,textarea,input,select,option,datalist,output,' +
  '[contenteditable]:not([contenteditable=false]),[role=textbox],[role=combobox],[role=searchbox],[role=spinbutton],' +
  '[translate=no],.notranslate';
const PAYMENT = 'input[type=password],input[autocomplete^=cc-],input[autocomplete*=card i],input[autocomplete*=payment i],input[name*=card i],input[name*=payment i]';
const MAX_BATCH = 40, MAX_CHARS = 2000, MAX_NODES = 5000, DEBOUNCE_MS = 300, MAX_UNDONE = 3;

type Role = 'article' | 'headline' | 'other';
// refine: the host showed a draft and wants a second pass for this node. undone: times the page put the original back.
interface Entry { node: Text; orig: string; core: string; lead: string; trail: string; role: Role; out?: string; refine?: boolean; undone?: number }

let docId = '';
let entries = new Map<number, Entry>();
const apart = new WeakSet<Text>(); // text a tap revealed that is not one of the article's own paragraphs
let byNode = new WeakMap<Text, number>();
let pending = new Set<number>();
let refineQ = new Set<number>();
let visible = new Set<Element>();
let nextId = 0;
let approved = false; // the host agreed to translate this document
let enabled = true;
let timesOff = 0;
// One call of each kind at a time. Second passes do not wait for the first pass to finish: a live page adds
// text for as long as it is open, so it may never finish.
const inflight = { batch: false, refine: false };
let sending: number[] = []; // the nodes of the batch that is out
let owing = false; // the host may be waiting for a refine that says nothing on screen is left
let ioReady = false;
let io: IntersectionObserver | undefined;
let mo: MutationObserver | undefined;
let roots = new Set<Node>();
let timer: ReturnType<typeof setTimeout> | undefined;

const active = () => approved && enabled;

function skipped(el: Element): boolean {
  return el.matches(SKIP) || (el as HTMLElement).isContentEditable === true;
}

function blocked(el: Element): boolean {
  if (skipped(el)) return true;
  if (el.tagName === 'FORM' && el.querySelector(PAYMENT)) return true;
  const s = getComputedStyle(el);
  return s.display === 'none' || s.visibility === 'hidden';
}

// Which text is the article. Read-only queries on the live page, no layout: a wrong guess only
// changes which engine the host picks, never what may be sent.
const ART_TYPE = /Article$|BlogPosting$/;
const NOT_BODY = 'aside,nav,footer,form,figure';
const BODY_SKIP = 'aside,nav,footer,form,[role=complementary]';
const ASIDE_CLASS = /related|share|newsletter|promo|teaser/i;
const MIN_ARTICLE = 250, MIN_DENSE = 500, MIN_PARA = 80;
const BLOCK = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,figcaption,td,div,section,article,main';
const MIN_QUOTE = 30, MIN_TITLE = 10;
// told: the article's title, description and full text as the page's own metadata gives them, reduced by key().
// name: og:title the same way, which often ends in the site's name.
let art: { signal: boolean; root: Element | null; title: Element | null; told: string[]; name: string } = { signal: false, root: null, title: null, told: [], name: '' };

const norm = (t: string | null | undefined) => (t ?? '').replace(/\s+/g, ' ').trim();
// Letters and digits only: the metadata's copy of a text differs from the page's in tags, entities, quotes and spaces.
const key = (t: string) => t.replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
const metaKey = (t: unknown) => typeof t === 'string' ? key(t.replace(/<[^>]*>|&(amp;)*#?\w+;/g, ' ')) : '';

// The root path with no query is a home page; a query holding another address is a stop on the way (consent, sign-in).
const mayBeArticle = () => !(location.pathname === '/' && !location.search)
  && ![...new URLSearchParams(location.search).values()].some((v) => /^https?:/i.test(v));
const isArticle = (meta: string) => norm(document.querySelector(meta)?.getAttribute('content')).toLowerCase() === 'article';

function articleSignal(told: string[]): boolean {
  const types: unknown[] = [];
  const read = (n: any): void => {
    if (Array.isArray(n)) n.forEach(read);
    else if (n && typeof n === 'object') {
      const own: unknown[] = [].concat(n['@type'] ?? []);
      types.push(...own);
      if (own.some((t) => ART_TYPE.test(String(t)))) told.push(metaKey(n.headline), metaKey(n.description), metaKey(n.articleBody));
      read(n['@graph']);
    }
  };
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    try { read(JSON.parse(s.textContent ?? '')); } catch {}
  }
  if (types.some((t) => ART_TYPE.test(String(t)))) return true;
  if (document.querySelector('[itemtype*="schema.org/"][itemtype$="Article"]')) return true;
  return isArticle('meta[property="og:type"]');
}

function lifted(el: Element): boolean {
  for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
    if (getComputedStyle(n).position === 'fixed') return true;
    try { if (n.matches(':modal')) return true; } catch {}
  }
  return false;
}

// Paragraphs of the element, not counting asides, navigation, footers, forms and figures inside it.
function paras(el: Element): HTMLElement[] {
  return [...el.querySelectorAll('p')].filter((p) => {
    const out = p.closest(NOT_BODY);
    return !out || out === el || !el.contains(out);
  }) as HTMLElement[];
}
const chars = (ps: HTMLElement[]) => ps.reduce((n, p) => n + norm(p.textContent).length, 0);
const linkShare = (el: Element) => {
  const all = norm(el.textContent).length;
  return all ? [...el.querySelectorAll('a')].reduce((n, a) => n + norm(a.textContent).length, 0) / all : 1;
};

function densest(): Element | null {
  const score = new Map<Element, number>();
  for (const p of document.body.querySelectorAll('p')) {
    if (p.closest(NOT_BODY)) continue;
    const n = norm(p.textContent).length;
    if (n < MIN_PARA || !p.parentElement) continue;
    score.set(p.parentElement, (score.get(p.parentElement) ?? 0) + n);
    const g = p.parentElement.parentElement;
    if (g && g !== document.documentElement) score.set(g, (score.get(g) ?? 0) + n / 2);
  }
  let best: Element | null = null, top = 0;
  for (const [el, n] of score) if (n > top) { best = el; top = n; }
  return best;
}

function findRoot(signal: boolean): Element | null {
  const articles = [...document.querySelectorAll('article')].sort((a, b) => chars(paras(b)) - chars(paras(a)));
  const candidates = [...document.querySelectorAll('[itemprop="articleBody"]'), ...articles, densest()];
  return candidates.find((el): el is Element => {
    if (!el || el.closest('footer') || lifted(el)) return false;
    const ps = paras(el);
    const n = chars(ps);
    // Without a page-level signal, only a block of prose counts (home pages also use <article> and <main>).
    return signal ? n >= MIN_ARTICLE : n >= MIN_DENSE && ps.length >= 3 && linkShare(el) < 0.5;
  }) ?? null;
}

function findTitle(root: Element | null): Element | null {
  const ok = (h: Element) => norm(h.textContent) && !h.closest('header,nav') && !h.closest('a[href="/"]') && !h.querySelector('a[href="/"]');
  const h1s = [...document.querySelectorAll('h1')].filter(ok);
  if (root) {
    return h1s.find((h) => root.contains(h))
      ?? h1s.filter((h) => h.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING).pop() ?? null;
  }
  const og = norm(document.querySelector('meta[property="og:title"]')?.getAttribute('content'));
  return (og && h1s.find((h) => og.startsWith(norm(h.textContent)))) || null;
}

function classify(): void {
  if (!document.body) return;
  const told = [...document.querySelectorAll('meta[name=description],meta[property="og:description"]')].map((m) => metaKey(m.getAttribute('content')));
  const page = mayBeArticle();
  const signal = page && articleSignal(told);
  const root = findRoot(signal);
  // Some sites give the type by name=. That only lets the metadata speak: as a full signal it would take the
  // 'headline' role from the links of a list page that says article.
  const dated = !!document.querySelector('meta[property="article:published_time"]');
  const speaks = signal || (page && dated && isArticle('meta[name="og:type"]'));
  art = {
    signal, root, title: findTitle(root), told: speaks ? told.filter(Boolean) : [],
    // The date tells an article from a section page that calls itself one.
    name: speaks && dated ? metaKey(document.querySelector('meta[property="og:title"]')?.getAttribute('content')) : '',
  };
}

// Text outside the block found (an article cut into cards, a standfirst, a body with no <p>) is the article only
// when the page's own metadata holds its whole paragraph, word for word. A comment, a name or a greeting never is.
function quoted(el: Element): boolean {
  const box = el.closest(BLOCK);
  if (!box || !(art.told.length || art.name)) return false;
  // One answer per box while this pass runs: a box can hold thousands of text nodes. The page may change after it.
  if (!verdicts) { verdicts = new Map(); void Promise.resolve().then(() => { verdicts = undefined; }); }
  let yes = verdicts.get(box);
  if (yes === undefined) verdicts.set(box, yes = holds(box));
  return yes;
}
let verdicts: Map<Element, boolean> | undefined;

function holds(box: Element): boolean {
  let all = '';
  const texts = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  for (let n = texts.nextNode() as Text | null; n; n = texts.nextNode() as Text | null) {
    const e = entries.get(byNode.get(n) ?? -1);
    all += e && n.data === e.out ? e.orig : n.data;
  }
  all = key(all);
  // A title in a header, where the site's own name also stands: it must be most of og:title, from its start.
  if (box.tagName === 'H1' && all.length >= MIN_TITLE && all.length * 2 >= art.name.length && art.name.startsWith(all)) return true;
  return all.length >= MIN_QUOTE ? art.told.some((s) => s.includes(all)) : box.tagName === 'H1' && art.told.includes(all);
}

// A link that reads as a headline: one sentence of text in a heading, list item or teaser, not in navigation.
// The text node's own text is measured, not the link's: a teaser link also holds labels and a screen-reader copy.
function headlineLink(el: Element, text: string): boolean {
  const a = el.closest('a[href]');
  if (!a || a.closest('nav,header,footer,[role=navigation],[role=menu],[role=menubar]')) return false;
  const t = norm(text);
  if (t.length < 25 || t.length > 200) return false;
  if (t.split(' ').length < 4 && /\s/.test(t)) return false;
  return !!a.closest('h1,h2,h3,h4,li,article,[class*=teaser],[class*=card],[class*=story]');
}

// Tags and classes from the element up to the article block.
function path(el: Element): string {
  let s = '';
  for (let p: Element | null = el; p && p !== art.root; p = p.parentElement) s += `${p.tagName}.${p.getAttribute('class') ?? ''}>`;
  return s;
}

function roleOf(node: Text): Role {
  const el = up(node);
  if (!el) return 'other';
  const role = apart.has(node) ? 'other' : placed(node, el);
  return role === 'other' && quoted(el) ? 'article' : role;
}

// The role a text's place in the page gives it.
function placed(node: Text, el: Element): Role {
  if (art.title?.contains(el)) return 'article';
  if (art.root?.contains(el)) {
    for (let p: Element | null = el; p && p !== art.root; p = p.parentElement) {
      if (p.matches(BODY_SKIP) || ASIDE_CLASS.test(typeof p.className === 'string' ? p.className : '')) return 'other';
    }
    return 'article';
  }
  // On an article page whose body is not found yet, links are probably related stories: they stay 'other'.
  if (!art.root && !art.signal && headlineLink(el, node.data)) return 'headline';
  return 'other';
}

// aria-hidden hides from screen readers, not from the eye: news sites draw visible titles in
// aria-hidden wrappers beside a screen-reader copy. Only a single word there is skipped, as an icon
// font's ligature ("play_arrow") would stop drawing its glyph if translated.
function iconLike(node: Text, core: string): boolean {
  if (/\s/.test(core)) return false;
  for (let p = up(node); p; p = up(p)) if (p.getAttribute('aria-hidden') === 'true') return true;
  return false;
}

function register(node: Text): void {
  const data = node.data;
  const core = data.trim();
  if (!core || core.length > MAX_CHARS || !/\p{L}/u.test(core) || iconLike(node, core)) return;
  let id = byNode.get(node);
  if (id === undefined && nextId >= MAX_NODES) return;
  const i = data.indexOf(core);
  const entry: Entry = { node, orig: data, core, lead: data.slice(0, i), trail: data.slice(i + core.length), role: roleOf(node) };
  const prev = id === undefined ? undefined : entries.get(id);
  // A node still showing its original or our translation keeps its entry (re-collect, DOM move).
  if (id !== undefined && prev && (data === prev.orig || data === prev.out)) {
    if (prev.out === undefined) pending.add(id);
    return;
  }
  if (id === undefined) {
    id = nextId++;
    byNode.set(node, id);
    if (node.parentElement) io?.observe(node.parentElement);
  }
  entries.set(id, entry);
  refineQ.delete(id); // new text needs its first pass again
  pending.add(id);
}

// The parent element, crossing out of an open shadow root to its host.
function up(n: Node): Element | null {
  return n.parentElement ?? (n.parentNode?.nodeType === 11 ? (n.parentNode as ShadowRoot).host ?? null : null);
}

// Banners and widgets draw into open shadow roots, which a TreeWalker and a body observer never enter.
function watch(root: ShadowRoot): void {
  mo?.observe(root, { childList: true, subtree: true, characterData: true });
}

function* inside(root: Node): Generator<Text> {
  const shadow = root.nodeType === 1 ? (root as Element).shadowRoot : null;
  if (shadow) { watch(shadow); yield* inside(shadow); }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => n.nodeType === 3 || !blocked(n as Element) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.nodeType === 3) yield n as Text;
    else if ((n as Element).shadowRoot) { watch((n as Element).shadowRoot!); yield* inside((n as Element).shadowRoot!); }
  }
}

function* textNodes(root: Node): Generator<Text> {
  const start = root.nodeType === 1 ? (root as Element) : root.nodeType === 11 ? (root as ShadowRoot).host ?? null : up(root);
  for (let p = start; p; p = up(p)) {
    if (blocked(p)) return;
  }
  if (root.nodeType === 3) return yield root as Text;
  yield* inside(root);
}

function collect(root: Node): void {
  for (const t of textNodes(root)) register(t);
}

// A node collected earlier may sit in an element that became editable since (focus, a rich editor).
function editableNow(node: Text): boolean {
  for (let p = up(node); p; p = up(p)) if (skipped(p)) return true;
  return false;
}

function restore(): void {
  for (const e of entries.values()) if (e.out !== undefined && e.node.data === e.out) e.node.data = e.orig;
}

function reapply(): void {
  for (const e of entries.values()) if (e.out !== undefined && e.node.data === e.orig) e.node.data = e.out;
}

// Without an IntersectionObserver every node counts as on screen.
const onScreen = (id: number) => !io || visible.has(entries.get(id)!.node.parentElement!);

// Visible first, then the article and its headlines, then document order. Nodes gone or now editable drop out.
function next(q: Set<number>): number[] {
  const rank = (id: number) => (onScreen(id) ? 0 : 2) + (entries.get(id)!.role === 'other' ? 1 : 0);
  return [...q]
    .filter((id) => entries.get(id)!.node.isConnected || q.delete(id) === false)
    .sort((a, b) => rank(a) - rank(b) || a - b)
    .slice(0, MAX_BATCH)
    .filter((id) => !editableNow(entries.get(id)!.node) || q.delete(id) === false);
}

const stillReduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// Writes a result over the original or over the node's earlier result; a node the page changed is left alone.
function write(id: number, text: string, fade: boolean): void {
  const e = entries.get(id);
  if (!e) return;
  const prev = e.out;
  e.out = e.lead + text + e.trail;
  if (!active() || (e.node.data !== e.orig && e.node.data !== prev)) return;
  e.node.data = e.out;
  const el = e.node.parentElement as (HTMLElement & { animate?: Function }) | null;
  if (fade && el && typeof el.animate === 'function' && onScreen(id) && !stillReduced()) {
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'ease-out' });
  }
}

// Nodes on screen whose text is not final yet.
const waiting = () => new Set([...pending, ...sending, ...refineQ].filter((id) => entries.get(id)?.node.isConnected && onScreen(id))).size;

async function send(type: 'batch' | 'refine', ids: number[], q: Set<number>): Promise<void> {
  inflight[type] = true;
  const sent = docId, offs = timesOff;
  ids.forEach((id) => q.delete(id));
  const asked = new Map(ids.map((id) => [id, entries.get(id)!]));
  const items = ids.map((id) => ({ id, text: entries.get(id)!.core, role: entries.get(id)!.role }));
  let got: { id: number; text: string | null; refine?: boolean }[] | undefined;
  try {
    let msg: object = { type, docId: sent, items };
    if (type === 'batch') sending = ids;
    else {
      const left = waiting();
      owing = left > 0;
      msg = { ...msg, left };
    }
    const reply = await __meraPost('page', msg);
    if (Array.isArray(reply?.items)) got = reply.items;
  } catch {
    // keep what the page shows
  }
  inflight[type] = false;
  // A reply for an older document is dropped, but the new document's queue must still run.
  if (sent !== docId) return;
  if (type === 'batch') {
    sending = [];
    // No answer: the host may still have counted drafts for these nodes.
    if (!got || got.some((x) => x.refine)) owing = true;
  } else if (!got && offs !== timesOff) {
    // Turned off while this was out, so the host refused it: these drafts ask again once translation is back on.
    for (const [id, e] of asked) if (entries.get(id) === e) refineQ.add(id);
  }
  for (const { id, text, refine } of got ?? []) {
    const e = asked.get(id);
    // A node whose text changed meanwhile has a new entry, queued on its own.
    if (typeof text !== 'string' || !e || entries.get(id) !== e) continue;
    write(id, text, type === 'refine');
    if (type === 'batch') {
      e.refine = refine === true;
      if (e.refine) refineQ.add(id);
    }
  }
}

async function run(type: 'batch' | 'refine'): Promise<void> {
  const q = type === 'batch' ? pending : refineQ;
  if (inflight[type]) return;
  const ids = next(q);
  // An empty refine still goes once nothing on screen waits, so the host hears it.
  if (!ids.length && q.size) return void run(type);
  if (!ids.length && !(type === 'refine' && owing && !waiting())) return;
  await send(type, ids, q);
  pump();
}

function pump(): void {
  if (!active() || !ioReady) return;
  void run('batch');
  void run('refine');
}

// The article was found after its nodes were sent: they go again under their new role, over what they show.
function reclassify(): void {
  // A site may swap its article or title for a new copy while loading: a detached one no longer counts.
  if ((art.root?.isConnected && art.title?.isConnected !== false) || !document.body) return;
  classify();
  if (!art.root) return;
  for (const [id, e] of entries) {
    const role = roleOf(e.node);
    if (role === e.role) continue;
    e.role = role;
    // A node gone from the page stays queued, so the refine queue still ends and the host hears it.
    if (e.node.isConnected) { refineQ.delete(id); pending.add(id); }
  }
}

function flush(): void {
  timer = undefined;
  const r = [...roots];
  roots = new Set();
  reclassify();
  for (const n of r) if (n.isConnected) collect(n);
  pump();
}

function onMutations(records: MutationRecord[]): void {
  // Needed on iOS, where the patched pushState in this isolated world never sees the page's calls.
  const was = url;
  urlChanged();
  if (url !== was || !active()) return;
  for (const r of records) {
    if (r.type === 'characterData') {
      const e = entries.get(byNode.get(r.target as Text) ?? -1);
      if (e && e.node.data === e.out) continue; // our own write
      if (e && e.node.data === e.orig) {
        // The page put its own text back, as a site's script does when it takes over the server's page.
        if (e.out !== undefined && (e.undone = (e.undone ?? 0) + 1) <= MAX_UNDONE && !editableNow(e.node)) e.node.data = e.out;
        continue;
      }
      roots.add(r.target);
    } else r.addedNodes.forEach((n) => roots.add(n));
  }
  if (roots.size && !timer) timer = setTimeout(flush, DEBOUNCE_MS);
}

function start(): void {
  if (!active() || !document.body) return;
  reclassify();
  collect(document.body);
  reapply();
  pump();
}

function newDoc(): void {
  restore();
  mo?.disconnect();
  io?.disconnect();
  clearTimeout(timer);
  timer = undefined;
  roots = new Set();
  entries = new Map();
  byNode = new WeakMap();
  pending = new Set();
  refineQ = new Set();
  sending = [];
  owing = false;
  art = { signal: false, root: null, title: null, told: [], name: '' };
  visible = new Set();
  nextId = 0;
  approved = false;
  ioReady = typeof IntersectionObserver === 'undefined';
  io =
    typeof IntersectionObserver === 'undefined'
      ? undefined
      : new IntersectionObserver((list) => {
          for (const x of list) x.isIntersecting ? visible.add(x.target) : visible.delete(x.target);
          ioReady = true;
          pump();
        });
  docId = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  url = location.href;
  const mine = docId;
  const body = document.body;
  if (body) {
    mo ??= new MutationObserver(onMutations);
    mo.observe(body, { childList: true, subtree: true, characterData: true });
  }
  let sample = '';
  if (body) for (const t of textNodes(body)) {
    const c = t.data.trim();
    if (c && !iconLike(t, c) && (sample += c + ' ').length >= MAX_CHARS) break;
  }
  sample = sample.trim().slice(0, MAX_CHARS);
  const lang = document.documentElement.lang || document.querySelector('meta[property="og:locale"]')?.getAttribute('content') || null;
  __meraPost('page', { type: 'page', docId: mine, url, lang, sample })
    .then((reply) => {
      if (mine !== docId) return;
      approved = reply?.translate === true;
      start();
    })
    .catch(() => {});
}

// A tap can reveal text already in the page ("Continue reading"), which adds no node: look once more after it.
// Inside the article block it can be an account box too, so only a paragraph with the tags and classes of those
// already read takes its role from its place, and bare tags prove nothing.
let tapped: ReturnType<typeof setTimeout> | undefined;
window.addEventListener('click', () => {
  tapped ??= setTimeout(() => {
    tapped = undefined;
    if (!active() || !document.body || nextId >= MAX_NODES) return;
    if (timer) { clearTimeout(timer); flush(); } // text the tap added is read as any new text
    const shown = [...textNodes(document.body)].filter((t) => !byNode.has(t) && t.data.trim());
    const place = (t: Text) => { const p = up(t)?.closest('p'); return p && art.root?.contains(p) ? path(p) : ''; };
    const read = new Set(shown.length ? [...entries.values()].filter((e) => e.role === 'article' && e.core.length >= MIN_PARA).map((e) => place(e.node)) : []);
    for (const t of shown) {
      const at = place(t);
      if (!/\.[^>]/.test(at) || !read.has(at)) apart.add(t);
      register(t);
    }
    pump();
  }, 500);
}, true); // capture: a page's handler may stop the event

let url = '';
function urlChanged(): void {
  if (location.href !== url) newDoc();
}

(window as any).__meraTranslate = {
  reload() { newDoc(); }, // restore the originals and ask the host again (target changed)
  // Re-queue the nodes of these roles that have no translation (a model the host needed has landed).
  retry(roles: unknown) {
    if (!Array.isArray(roles)) return;
    for (const [id, e] of entries) if (e.out === undefined && roles.includes(e.role) && e.node.isConnected) pending.add(id);
    pump();
  },
  setEnabled(on: boolean) {
    enabled = on;
    if (!on) { timesOff++; restore(); }
    else if (approved) start();
    else newDoc(); // the host declined earlier: ask again
  },
};

for (const k of ['pushState', 'replaceState'] as const) {
  const orig = history[k];
  history[k] = function (this: History, ...a: Parameters<History['pushState']>) {
    orig.apply(this, a);
    urlChanged();
  };
}
window.addEventListener('popstate', newDoc);
window.addEventListener('pagehide', newDoc);
window.addEventListener('pageshow', (e) => { if (e.persisted) newDoc(); }); // bfcache restore: pagehide dropped the docId

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', newDoc, { once: true });
else newDoc();
