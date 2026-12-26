/** @jest-environment jsdom */
// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

export {};
type Msg = any;
let posts: Msg[];
let reply: (m: Msg) => any;
let ioCallback: ((l: any[]) => void) | undefined;

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const upper = (m: Msg) => m.type === 'page' ? { translate: true } : { items: m.items.map((i: Msg) => ({ id: i.id, text: i.text.toUpperCase() })) };

// Each load re-runs the script in the same window: undo what the previous run installed.
const realPush = history.pushState, realReplace = history.replaceState;
const listeners: [string, any, any][] = [];
const realAdd = window.addEventListener.bind(window);
window.addEventListener = ((t: string, l: any, o?: any) => { listeners.push([t, l, o]); realAdd(t, l, o); }) as any;
const observers: MutationObserver[] = [];
const RealMO = window.MutationObserver;
(window as any).MutationObserver = (globalThis as any).MutationObserver = class extends RealMO { constructor(cb: any) { super(cb); observers.push(this); } };
function reset() {
  listeners.splice(0).forEach(([t, l, o]) => window.removeEventListener(t, l, o));
  observers.splice(0).forEach((o) => o.disconnect());
  history.pushState = realPush; history.replaceState = realReplace;
}

async function load(html: string, opts: { io?: boolean; reply?: (m: Msg) => any } = {}) {
  reset();
  jest.resetModules();
  jest.useFakeTimers();
  document.documentElement.lang = 'de';
  document.body.innerHTML = html;
  posts = [];
  reply = opts.reply ?? upper;
  ioCallback = undefined;
  (window as any).__meraPost = (_c: string, m: Msg) => { posts.push(m); return Promise.resolve(reply(m)); };
  (globalThis as any).__meraPost = (window as any).__meraPost;
  if (opts.io) (globalThis as any).IntersectionObserver = class { constructor(cb: any) { ioCallback = cb; } observe() {} disconnect() {} };
  else delete (globalThis as any).IntersectionObserver;
  require('../../src/injected/walker');
  await flush();
}
const batches = () => posts.filter((p) => p.type === 'batch');
const texts = () => [...document.body.querySelectorAll('p, span, div')].map((e) => e.textContent);

afterEach(() => { reset(); jest.useRealTimers(); });

test('sends the page message with language and sample, then translates preserving whitespace', async () => {
  await load('<p> hallo welt </p>');
  expect(posts[0]).toMatchObject({ type: 'page', lang: 'de', url: location.href });
  expect(posts[0].sample).toContain('hallo welt');
  expect(document.querySelector('p')!.textContent).toBe(' HALLO WELT ');
});

test('aria-hidden text that reads as words is translated; a single word there (an icon ligature) is not', async () => {
  await load('<a href="/x"><span class="sr-only">Titel kurz</span><div aria-hidden="true"><i>chevron_right</i><b>Titel kurz</b></div></a>');
  expect(batches()[0].items.map((i: Msg) => i.text)).toEqual(['Titel kurz', 'Titel kurz']);
  expect(posts[0].sample).not.toContain('chevron_right');
});

test('skips the listed elements, hidden ones and payment forms', async () => {
  await load(`<p>ok text</p><script>var a='script text'</script><style>.a{}</style><noscript>noscript text</noscript>
    <code>code text</code><pre>pre text</pre><svg><text>svg text</text></svg><math>math text</math>
    <textarea>textarea text</textarea><select><option>option text</option></select>
    <div contenteditable>editable text</div><div translate="no">no text</div><div class="notranslate">cls text</div>
    <div aria-hidden="true">expand_more</div><div style="display:none">hidden text</div><div style="visibility:hidden">invis text</div>
    <form><input type="password"><span>pw text</span></form><form><input autocomplete="cc-number"><span>cc text</span></form>
    <form><input name="cardnumber"><span>card text</span></form><span>12 - 3</span><span>   </span>`);
  expect(batches()[0].items.map((i: Msg) => i.text)).toEqual(['ok text']);
});

test('sends visible nodes first, then the rest in document order', async () => {
  await load('<p id="a">first</p><p id="b">second</p><p id="c">third</p>', { io: true });
  expect(batches()).toHaveLength(0); // waits for the first intersection report
  ioCallback!([{ target: document.getElementById('c'), isIntersecting: true }]);
  await flush();
  expect(batches()[0].items.map((i: Msg) => i.text)).toEqual(['third', 'first', 'second']);
});

test('queues text added later after the debounce', async () => {
  await load('<p>eins</p>');
  const p = document.createElement('p');
  p.textContent = 'zwei';
  document.body.append(p);
  await flush();
  jest.advanceTimersByTime(299);
  await flush();
  expect(batches()).toHaveLength(1);
  jest.advanceTimersByTime(2);
  await flush();
  expect(batches()[1].items.map((i: Msg) => i.text)).toEqual(['zwei']);
  expect(p.textContent).toBe('ZWEI');
});

test('a reply for an older document is dropped and the new document still translates', async () => {
  let release!: (v: any) => void;
  let hang = true;
  await load('<p>hallo</p>', { reply: (m) => m.type === 'batch' ? (hang ? new Promise((r) => { release = r; }) : upper(m)) : { translate: true } });
  const first = release;
  history.pushState({}, '', '/other');
  document.body.innerHTML = '<p>hallo</p>';
  await flush();
  jest.advanceTimersByTime(400);
  await flush();
  expect(posts.filter((p) => p.type === 'page')[0].docId).not.toBe(posts.filter((p) => p.type === 'page')[1].docId);
  hang = false;
  first({ items: [{ id: 0, text: 'LATE' }] });
  await flush();
  jest.advanceTimersByTime(400);
  await flush();
  expect(document.querySelector('p')!.textContent).toBe('HALLO');
});

test('the stale guard keeps a late reply out of the new document', async () => {
  const resolvers: ((v: any) => void)[] = [];
  await load('<p>hallo</p>', { reply: (m) => m.type === 'batch' ? new Promise((r) => { resolvers.push(r); }) : { translate: true } });
  history.pushState({}, '', '/other2');
  document.body.innerHTML = '<p>hallo</p>';
  await flush();
  jest.advanceTimersByTime(400);
  await flush();
  resolvers[0]({ items: [{ id: 0, text: 'LATE' }] });
  await flush();
  expect(document.querySelector('p')!.textContent).toBe('hallo');
});

test('translating twice then turning off restores the originals', async () => {
  await load('<p>hallo</p>');
  const w = (window as any).__meraTranslate;
  w.setEnabled(true);
  await flush();
  w.setEnabled(true);
  await flush();
  expect(document.querySelector('p')!.textContent).toBe('HALLO');
  w.setEnabled(false);
  expect(document.querySelector('p')!.textContent).toBe('hallo');
});

test('turning translation on after the host declined asks the host again', async () => {
  await load('<p>hallo</p>', { reply: () => ({ translate: false }) });
  expect(batches()).toHaveLength(0);
  reply = upper;
  (window as any).__meraTranslate.setEnabled(true);
  await flush();
  expect(document.querySelector('p')!.textContent).toBe('HALLO');
});

test('notices a URL change from a mutation when pushState was not patched', async () => {
  await load('<p>hallo</p>', { reply: () => ({ translate: false }) });
  realPush.call(history, {}, '', '/spa'); // a page call this world cannot see
  document.body.append(document.createElement('div'));
  await flush();
  expect(posts.filter((p) => p.type === 'page')).toHaveLength(2);
});

test('setEnabled(false) restores originals and setEnabled(true) re-applies', async () => {
  await load('<p>hallo</p>');
  const w = (window as any).__meraTranslate;
  w.setEnabled(false);
  expect(document.querySelector('p')!.textContent).toBe('hallo');
  w.setEnabled(true);
  await flush();
  expect(document.querySelector('p')!.textContent).toBe('HALLO');
});

test('does not overwrite a node the page changed while a batch was in flight', async () => {
  let release!: (v: any) => void;
  await load('<p>hallo</p>', { reply: (m) => m.type === 'batch' ? new Promise((r) => { release = r; }) : { translate: true } });
  const p = document.querySelector('p')!;
  p.firstChild!.nodeValue = 'neu';
  release({ items: [{ id: 0, text: 'HALLO' }] });
  await flush();
  expect(p.textContent).toBe('neu');
});

test('a page whose script puts its own text back gets the translation again, three times at most, and typed text is left alone', async () => {
  await load('<h1>titel</h1><p>alinea</p><div id="box"><b>notitie</b></div>');
  const node = (q: string) => document.querySelector(q)!.firstChild as Text;
  const back = async (q: string, text: string) => { node(q).data = text; await flush(); return node(q).data; };
  for (let i = 0; i < 3; i++) expect(await back('h1', 'titel')).toBe('TITEL');
  expect(await back('h1', 'titel')).toBe('titel');
  expect(await back('p', 'alinea')).toBe('ALINEA'); // counted per text
  const box = document.getElementById('box')!;
  box.setAttribute('contenteditable', '');
  for (let i = 0; i < 3; i++) expect(await back('b', 'notitie')).toBe('notitie');
  box.removeAttribute('contenteditable');
  expect(await back('b', 'notitie')).toBe('notitie'); // those three counted
  (window as any).__meraTranslate.setEnabled(false);
  await flush();
  expect(node('p').data).toBe('alinea');
  jest.advanceTimersByTime(300);
  await flush();
  expect(batches()).toHaveLength(1); // nothing is asked again
});

test('respects batch limits: 40 items, 2000 chars, one batch in flight', async () => {
  const html = Array.from({ length: 100 }, (_, i) => `<p>wort ${i}</p>`).join('') + `<p>${'a'.repeat(2001)}</p>`;
  await load(html);
  const b = batches();
  expect(b.map((x) => x.items.length)).toEqual([40, 40, 20]);
  expect(posts.some((p) => p.items?.some((i: Msg) => i.text.length > 2000))).toBe(false);
  let inflight = 0, max = 0;
  await load(html);
  reply = (m) => m.type === 'page' ? { translate: true } : (inflight++, max = Math.max(max, inflight), Promise.resolve({ items: [] }).then((r) => (inflight--, r)));
  window.dispatchEvent(new Event('popstate'));
  await flush();
  expect(max).toBe(1);
});

test('does nothing when the host declines', async () => {
  await load('<p>hallo</p>');
  reply = () => ({ translate: false });
  window.dispatchEvent(new Event('popstate'));
  await flush();
  expect(batches()).toHaveLength(1);
});

test('a bfcache restore starts a fresh page and translates again', async () => {
  await load('<p>hallo</p>');
  window.dispatchEvent(new Event('pagehide'));
  await flush();
  const before = posts.filter((p) => p.type === 'page').length;
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  await flush();
  expect(posts.filter((p) => p.type === 'page')).toHaveLength(before + 1);
  expect(document.querySelector('p')!.textContent).toBe('HALLO');
});

test('sends the page message when the document has no body', async () => {
  await load('<p>hallo</p>');
  const body = document.body;
  body.remove();
  window.dispatchEvent(new Event('popstate'));
  await flush();
  document.documentElement.appendChild(body);
  expect(posts.filter((p) => p.type === 'page')).toHaveLength(2);
  expect(posts[posts.length - 1].sample).toBe('');
});

test('reload restores the originals and asks the host again with a new document', async () => {
  await load('<p>hallo</p>');
  expect(document.querySelector('p')!.textContent).toBe('HALLO');
  const first = posts[0].docId;
  reply = (m) => m.type === 'page' ? { translate: true } : { items: m.items.map((i: Msg) => ({ id: i.id, text: [...i.text].reverse().join('') })) };
  (window as any).__meraTranslate.reload();
  expect(document.querySelector('p')!.textContent).toBe('hallo');
  await flush();
  const pages = posts.filter((p) => p.type === 'page');
  expect(pages).toHaveLength(2);
  expect(pages[1].docId).not.toBe(first);
  expect(document.querySelector('p')!.textContent).toBe('ollah');
});

test('never sends typed or editable text, fields or translate=no blocks, in batches or the sample', async () => {
  await load(`<p>erster absatz</p>
    <textarea>mein entwurf</textarea><input value="meine eingabe"><input type="email" value="a@b.de"><input type="password" value="geheim">
    <div contenteditable="true"><p>getippter text</p><span>noch mehr</span></div><div contenteditable="plaintext-only">roh getippt</div>
    <div role="searchbox">suche hier</div><div role="textbox">feld text</div><div role="combobox">auswahl</div><div role="spinbutton">zahl</div>
    <output>ergebnis</output><datalist><option>vorschlag</option></datalist><template><p>vorlage</p></template>
    <div translate="no"><p>nicht uebersetzen</p></div><p class="notranslate">auch nicht</p>
    <div contenteditable="false"><p>zweiter absatz</p></div>`);
  document.querySelector('textarea')!.value = 'neu getippt';
  const sent = batches().flatMap((b) => b.items.map((i: Msg) => i.text));
  expect(sent).toEqual(['erster absatz', 'zweiter absatz']);
  expect(posts[0].sample).toBe('erster absatz zweiter absatz');
});

test('a node that turns editable before it is sent is skipped from then on', async () => {
  let hold: ((v: any) => void) | undefined;
  await load('<p>eins</p>', { reply: (m) => m.type === 'page' ? { translate: true } : new Promise((r) => { hold = () => r(upper(m)); }) });
  const div = document.createElement('div');
  div.innerHTML = '<p>zwei</p>';
  document.body.append(div);
  await flush();
  jest.advanceTimersByTime(300);
  div.setAttribute('contenteditable', ''); // focus made it an editor while the first batch was out
  hold!(null);
  await flush();
  hold?.(null);
  await flush();
  expect(batches().flatMap((b) => b.items.map((i: Msg) => i.text))).toEqual(['eins']);
  div.querySelector('p')!.textContent = 'zwei und getippt';
  await flush();
  jest.advanceTimersByTime(300);
  await flush();
  expect(batches()).toHaveLength(1);
});

test('translates text a banner draws inside an open shadow root after load', async () => {
  await load('<div class="loader"></div>');
  const host = document.createElement('div');
  host.id = 'bcdfghjklmnpqrst';
  document.body.append(host);
  const root = host.attachShadow({ mode: 'open' });
  await flush();
  jest.advanceTimersByTime(300);
  await flush();
  // the banner renders into its root later, as a framework does after fetching its config
  root.innerHTML = '<div id="pg-modal"><h2>Jouw privacy</h2><button>Akkoord</button></div>';
  await flush();
  jest.advanceTimersByTime(300);
  await flush();
  expect(batches().flatMap((b) => b.items.map((i: Msg) => i.text))).toEqual(['Jouw privacy', 'Akkoord']);
  expect(root.querySelector('h2')!.textContent).toBe('JOUW PRIVACY');
});

test('a shadow root keeps every exclusion and its text joins the sample', async () => {
  document.body.innerHTML = '';
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<p>im schatten</p><input value="meine eingabe"><textarea>entwurf</textarea>
    <div contenteditable="true">getippt</div><div role="textbox">feld</div><div translate="no">nicht</div>
    <div aria-hidden="true">versteckt</div><form><input type="password"><span>pw text</span></form>
    <div><span>tief</span></div>`;
  const outer = document.createElement('div');
  outer.attachShadow({ mode: 'open' }).innerHTML = '<div translate="no"><span id="inner"></span></div>';
  const nested = (outer.shadowRoot!.getElementById('inner') as HTMLElement).attachShadow({ mode: 'open' });
  nested.innerHTML = '<p>unter nein</p>';
  await load('<p>draussen</p>');
  document.body.append(host, outer);
  await flush();
  jest.advanceTimersByTime(300);
  await flush();
  const sent = batches().flatMap((b) => b.items.map((i: Msg) => i.text));
  expect(sent).toEqual(['draussen', 'im schatten', 'tief']);
  // a root present when the page message goes out is sampled too
  window.dispatchEvent(new Event('popstate'));
  await flush();
  expect(posts.filter((p) => p.type === 'page').at(-1).sample).toBe('draussen im schatten tief');
});

test('text already in the page that a tap reveals is translated, once, and typed text there is not', async () => {
  await load(`<style>.shut ~ * { display: none }</style><p>eins</p><div><button class="shut">mehr</button>
    <p>zwei</p><p style="visibility:hidden" id="v">drei</p><div contenteditable="true">getippt</div></div>`);
  const sentTexts = () => batches().flatMap((b) => b.items.map((i: Msg) => i.text));
  expect(sentTexts()).toEqual(['eins', 'mehr']);
  const button = document.querySelector('button')!;
  // As a page does: its own handler reveals, and may stop the event.
  button.addEventListener('click', (e) => { e.stopPropagation(); button.className = ''; document.getElementById('v')!.style.visibility = ''; });
  button.click();
  button.click();
  await flush();
  jest.advanceTimersByTime(500);
  await flush();
  expect(sentTexts()).toEqual(['eins', 'mehr', 'zwei', 'drei']);
  expect(document.getElementById('v')!.textContent).toBe('DREI');
});
