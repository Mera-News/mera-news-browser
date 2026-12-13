// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
// Page translator: runs in the main frame, swaps leaf text nodes for the host's translations.
export {}; // a module, so its names stay out of the global scope
declare const __meraPost: (channel: 'page', data: unknown) => Promise<any>;

// Never translated or sent: code, form fields and anything the reader can type into.
const SKIP = 'script,style,noscript,template,code,pre,svg,math,textarea,input,select,option,datalist,output,' +
  '[contenteditable]:not([contenteditable=false]),[role=textbox],[role=combobox],[role=searchbox],[role=spinbutton],' +
  '[translate=no],.notranslate,[aria-hidden=true]';
const PAYMENT = 'input[type=password],input[autocomplete^=cc-],input[autocomplete*=card i],input[autocomplete*=payment i],input[name*=card i],input[name*=payment i]';
const MAX_BATCH = 40, MAX_CHARS = 2000, MAX_NODES = 5000, DEBOUNCE_MS = 300;

interface Entry { node: Text; orig: string; core: string; lead: string; trail: string; out?: string }

let docId = '';
let entries = new Map<number, Entry>();
let byNode = new WeakMap<Text, number>();
let pending = new Set<number>();
let visible = new Set<Element>();
let nextId = 0;
let approved = false; // the host agreed to translate this document
let enabled = true;
let inflight = false;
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

function register(node: Text): void {
  const data = node.data;
  const core = data.trim();
  if (!core || core.length > MAX_CHARS || !/\p{L}/u.test(core)) return;
  const i = data.indexOf(core);
  const entry: Entry = { node, orig: data, core, lead: data.slice(0, i), trail: data.slice(i + core.length) };
  let id = byNode.get(node);
  const prev = id === undefined ? undefined : entries.get(id);
  // A node still showing its original or our translation keeps its entry (re-collect, DOM move).
  if (id !== undefined && prev && (data === prev.orig || data === prev.out)) {
    if (prev.out === undefined) pending.add(id);
    return;
  }
  if (id === undefined) {
    if (nextId >= MAX_NODES) return;
    id = nextId++;
    byNode.set(node, id);
    if (node.parentElement) io?.observe(node.parentElement);
  }
  entries.set(id, entry);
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

async function pump(): Promise<void> {
  if (inflight || !active() || !ioReady) return;
  const ids = [...pending]
    .filter((id) => entries.get(id)!.node.isConnected || pending.delete(id) === false)
    .sort((a, b) => {
      const va = visible.has(entries.get(a)!.node.parentElement!) ? 0 : 1;
      const vb = visible.has(entries.get(b)!.node.parentElement!) ? 0 : 1;
      return va - vb || a - b;
    })
    .slice(0, MAX_BATCH)
    .filter((id) => !editableNow(entries.get(id)!.node) || pending.delete(id) === false);
  if (!ids.length) return void (pending.size && pump());
  inflight = true;
  const sent = docId;
  ids.forEach((id) => pending.delete(id));
  let items: { id: number; text: string | null }[] = [];
  try {
    const reply = await __meraPost('page', { type: 'batch', docId: sent, items: ids.map((id) => ({ id, text: entries.get(id)!.core })) });
    if (Array.isArray(reply?.items)) items = reply.items;
  } catch {
    // keep the originals
  }
  inflight = false;
  // A reply for an older document is dropped, but the new document's queue must still run.
  if (sent === docId) {
    for (const { id, text } of items) {
      const e = entries.get(id);
      if (!e || typeof text !== 'string' || !ids.includes(id)) continue;
      e.out = e.lead + text + e.trail;
      // Only write if the page has not changed the node meanwhile.
      if (active() && e.node.data === e.orig) e.node.data = e.out;
    }
  }
  void pump();
}

function flush(): void {
  timer = undefined;
  const r = [...roots];
  roots = new Set();
  for (const n of r) if (n.isConnected) collect(n);
  void pump();
}

function onMutations(records: MutationRecord[]): void {
  // Needed on iOS, where the patched pushState in this isolated world never sees the page's calls.
  const was = url;
  urlChanged();
  if (url !== was || !active()) return;
  for (const r of records) {
    if (r.type === 'characterData') {
      const e = entries.get(byNode.get(r.target as Text) ?? -1);
      if (e && (e.node.data === e.out || e.node.data === e.orig)) continue; // our own write
      roots.add(r.target);
    } else r.addedNodes.forEach((n) => roots.add(n));
  }
  if (roots.size && !timer) timer = setTimeout(flush, DEBOUNCE_MS);
}

function start(): void {
  if (!active() || !document.body) return;
  collect(document.body);
  reapply();
  void pump();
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
          void pump();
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
  if (body) for (const t of textNodes(body)) if (t.data.trim() && (sample += t.data.trim() + ' ').length >= MAX_CHARS) break;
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

let url = '';
function urlChanged(): void {
  if (location.href !== url) newDoc();
}

(window as any).__meraTranslate = {
  reload() { newDoc(); }, // restore the originals and ask the host again (target changed)
  setEnabled(on: boolean) {
    enabled = on;
    if (!on) restore();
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
