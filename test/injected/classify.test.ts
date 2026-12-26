/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://news.example/artikel/123"}
 */
// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
// Which text the walker marks as the article, a headline or other, on pages shaped like real news sites.

export {};
type Msg = any;
let posts: Msg[];
let reply: (m: Msg) => any;
let ioCallback: ((l: any[]) => void) | undefined;

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const upper = (m: Msg) => m.type === 'page' ? { translate: true } : { items: m.items.map((i: Msg) => ({ id: i.id, text: i.text.toUpperCase() })) };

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

async function load(html: string, opts: { path?: string; head?: string; io?: boolean; reply?: (m: Msg) => any } = {}) {
  reset();
  jest.resetModules();
  jest.useFakeTimers();
  realReplace.call(history, null, '', opts.path ?? '/artikel/123');
  document.head.innerHTML = opts.head ?? '';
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
const sent = (type = 'batch') => posts.filter((p) => p.type === type).flatMap((p) => p.items);
// The role each text was last sent with.
const roles = () => Object.fromEntries(sent().map((i: Msg) => [i.text, i.role]));
const ld = (type: string) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': [{ '@type': 'WebPage' }, { '@type': type }] })}</script>`;
const para = (s: string) => `<p>${s} ${'Dit is een lange alinea met genoeg tekst om als artikel te tellen.'.repeat(2)}</p>`;

afterEach(() => { reset(); jest.useRealTimers(); });

test('NOS-like article: NewsArticle JSON-LD, the body is a div of paragraphs; nav, related and footer stay other', async () => {
  await load(`
    <header><a href="/"><h1>NOS</h1></a><nav><a href="/sport">Sport</a></nav></header>
    <main><h1>Kabinet valt over stikstof</h1><span>Gisteren, 18:00</span>
      <div class="body">${para('Eén')}${para('Twee')}${para('Drie')}
        <aside><h2>Lees ook</h2><a href="/a/2">Boeren protesteren opnieuw in Den Haag vandaag</a></aside></div>
      <div class="share-buttons"><span>Deel dit artikel</span></div></main>
    <footer><p>Over de NOS en hoe wij werken aan het nieuws</p></footer>`, { head: ld('NewsArticle') });
  const r = roles();
  expect(r['Kabinet valt over stikstof']).toBe('article');
  expect(r[Object.keys(r).find((k) => k.startsWith('Eén'))!]).toBe('article');
  expect(r['NOS']).toBe('other'); // a logo h1 that links home is not the title
  expect(r['Sport']).toBe('other');
  expect(r['Lees ook']).toBe('other');
  expect(r['Boeren protesteren opnieuw in Den Haag vandaag']).toBe('other');
  expect(r['Deel dit artikel']).toBe('other');
  expect(r['Over de NOS en hoe wij werken aan het nieuws']).toBe('other');
});

test('tagesschau-like article: og:type article and an <article>; a teaser block inside it stays other', async () => {
  await load(`
    <nav><a href="/inland">Inland</a></nav>
    <article class="container content-wrapper"><h1>Bundestag beschließt Haushalt</h1>
      ${para('Der').replace(/<p>/g, '<p class="textabsatz">')}${para('Die')}
      <div class="teaser-related"><a href="/x">Mehr zum Thema Haushalt und Schuldenbremse heute</a></div></article>
    <article class="teaser"><a href="/y">Unwetter in Bayern richtet große Schäden an</a></article>`,
    { head: '<meta property="og:type" content="article">' });
  const r = roles();
  expect(r['Bundestag beschließt Haushalt']).toBe('article');
  expect(r[Object.keys(r).find((k) => k.startsWith('Der'))!]).toBe('article');
  expect(r['Mehr zum Thema Haushalt und Schuldenbremse heute']).toBe('other');
  // A link outside the article on an article page is a related story, not a headline.
  expect(r['Unwetter in Bayern richtet große Schäden an']).toBe('other');
  expect(r['Inland']).toBe('other');
});

test('DPG-like home page: no article, teaser links are headlines, menus and short links stay other', async () => {
  await load(`
    <header><nav><a href="/nieuws">Nieuws</a><a href="/sport">Sport</a></nav></header>
    <main><section><article class="teaser"><h3><a href="/a/1">Brand in Rotterdamse haven onder controle na nachtelijke inzet</a></h3>
      <p>Brandweer was de hele nacht bezig</p></article>
      <ul><li><a href="/a/2">Kabinet wil huurprijzen in 2027 bevriezen voor sociale huur</a></li>
      <li><a href="/a/3">Meer</a></li></ul></section></main>
    <footer><a href="/privacy">Privacy en cookies bij onze nieuwssites en apps</a></footer>`, { path: '/', head: '<meta property="og:type" content="website">' });
  const r = roles();
  expect(r['Brand in Rotterdamse haven onder controle na nachtelijke inzet']).toBe('headline');
  expect(r['Kabinet wil huurprijzen in 2027 bevriezen voor sociale huur']).toBe('headline');
  expect(r['Brandweer was de hele nacht bezig']).toBe('other');
  expect(r['Meer']).toBe('other');
  expect(r['Nieuws']).toBe('other');
  expect(r['Privacy en cookies bij onze nieuwssites en apps']).toBe('other');
});

test('DPG teaser tiles: the visible title sits in an aria-hidden wrapper inside a long link; it is a headline', async () => {
  const tile = (n: number, title: string) => `
    <li class="tile"><div class="ankeiler ankeiler--picture">
      <a class="ankeiler__link" href="/binnenland/x~a${n}/" role="link" data-category="teaser">
        <span class="sr-only">premium artikel: ${title}</span>
        <div class="ankeiler__thumb" aria-hidden="true"><span class="plus-label"><div class="premium__text">PREMIUM</div></span>
          <span class="material-icons">play_arrow</span></div>
        <div class="ankeiler__wrapper" aria-hidden="true"><div class="ankeiler__header">
          <div class="ankeiler__title">${title}</div></div></div>
      </a></div></li>`;
  await load(`<header><nav><a href="/sport">Sport</a></nav></header>
    <div class="sixpack"><ul class="tile-grid" role="presentation">
      ${tile(1, 'Gemeente opent nieuwe fietsbrug over het kanaal na twee jaar bouwen')}
      ${tile(2, 'Kijkers ontroerd door een eerbetoon aan een oud-presentator in de uitzending')}
    </ul></div>`, { path: '/', head: '<meta property="og:type" content="website">' });
  const r = roles();
  expect(r['Gemeente opent nieuwe fietsbrug over het kanaal na twee jaar bouwen']).toBe('headline');
  expect(r['Kijkers ontroerd door een eerbetoon aan een oud-presentator in de uitzending']).toBe('headline');
  expect(document.querySelector('.ankeiler__title')!.textContent).toBe('GEMEENTE OPENT NIEUWE FIETSBRUG OVER HET KANAAL NA TWEE JAAR BOUWEN');
  // An icon font's ligature in an aria-hidden block is a glyph, not text: never sent.
  expect(sent().map((i: Msg) => i.text)).not.toContain('play_arrow');
  expect(r['Sport']).toBe('other');
});

test('headlines go before other text that is off screen too', async () => {
  const links = Array.from({ length: 45 }, (_, i) => `<a href="/m${i}">Menu ${i}</a>`).join('');
  await load(`<div class="menu">${links}</div>
    <section><h3><a href="/a">Brand in de haven is na een lange nacht onder controle</a></h3></section>`,
    { path: '/', head: '<meta property="og:type" content="website">' });
  expect(posts.find((p) => p.type === 'batch').items[0]).toMatchObject({ text: 'Brand in de haven is na een lange nacht onder controle', role: 'headline' });
});

test('Hindi article: JSON-LD in @graph, no <article>; the densest block is the body and og:title finds the title', async () => {
  const p = (s: string) => `<p>${s} सरकार ने आज संसद में नया विधेयक पेश किया जिससे किसानों को सीधा लाभ मिलेगा और फसल की कीमतें स्थिर रहेंगी।</p>`;
  await load(`
    <div class="menu"><a href="/desh">देश</a></div>
    <div class="top"><h1>संसद में कृषि विधेयक पेश</h1></div>
    <div class="story"><div class="content">${p('पहला')}${p('दूसरा')}${p('तीसरा')}${p('चौथा')}</div></div>
    <div class="side"><a href="/b">राज्यों में बारिश से जनजीवन अस्त व्यस्त हुआ है</a></div>`,
    { head: `${ld('NewsArticle')}<meta property="og:title" content="संसद में कृषि विधेयक पेश | समाचार">` });
  const r = roles();
  expect(r['संसद में कृषि विधेयक पेश']).toBe('article');
  expect(r[Object.keys(r).find((k) => k.startsWith('पहला'))!]).toBe('article');
  expect(r['देश']).toBe('other');
  expect(r['राज्यों में बारिश से जनजीवन अस्त व्यस्त हुआ है']).toBe('other');
});

test('a page with no signal and no block of prose has no article: its body text is other', async () => {
  await load('<main><p>Kurzer Text</p><p>Noch einer</p></main>');
  expect(Object.values(roles())).toEqual(['other', 'other']);
});

test('an article body that renders late is sent again as the article, original text, over what it shows', async () => {
  await load('<div id="app"><h3><a href="/z">Ein verwandter Artikel über die Bahn heute</a></h3><p id="lead">Vorspann</p></div>',
    { head: ld('NewsArticle') });
  // An article signal with no body yet: links are not sent as headlines.
  expect(roles()['Ein verwandter Artikel über die Bahn heute']).toBe('other');
  expect(document.getElementById('lead')!.textContent).toBe('VORSPANN');
  const body = document.createElement('div');
  body.innerHTML = para('Erster') + para('Zweiter') + para('Dritter');
  document.getElementById('lead')!.after(body);
  body.prepend(document.getElementById('lead')!);
  await flush();
  jest.advanceTimersByTime(301);
  await flush();
  const lead = sent().filter((i: Msg) => i.text === 'Vorspann');
  expect(lead.map((i: Msg) => i.role)).toEqual(['other', 'article']);
  expect(document.getElementById('lead')!.textContent).toBe('VORSPANN');
});

test('a route change in a single-page app classifies the new page afresh', async () => {
  await load(`<article><h1>Artikel Titel</h1>${para('Eins')}${para('Zwei')}</article>`, { head: ld('NewsArticle') });
  expect(roles()['Artikel Titel']).toBe('article');
  document.head.innerHTML = '';
  history.pushState({}, '', '/');
  document.body.innerHTML = '<section><h2><a href="/a">Neue Schlagzeile über das Wetter am Wochenende</a></h2></section>';
  await flush();
  jest.advanceTimersByTime(301);
  await flush();
  expect(roles()['Neue Schlagzeile über das Wetter am Wochenende']).toBe('headline');
});

test('drafts get a second pass after every first pass, and only text on screen fades in', async () => {
  const animate = jest.fn();
  (HTMLElement.prototype as any).animate = animate;
  await load(`<article><h1 id="t">Titel</h1>${para('Eins')}${para('Zwei')}</article><nav><a href="/">Start</a></nav>`, {
    head: ld('NewsArticle'),
    io: true,
    reply: (m) => m.type === 'page' ? { translate: true }
      : m.type === 'batch' ? { items: m.items.map((i: Msg) => ({ id: i.id, text: `d:${i.text}`, refine: i.role !== 'other' })) }
      : { items: m.items.map((i: Msg) => ({ id: i.id, text: `R:${i.text}` })) },
  });
  ioCallback!([{ target: document.getElementById('t'), isIntersecting: true }]);
  await flush();
  const order = posts.filter((p) => p.type !== 'page').map((p) => p.type);
  expect(order).toEqual(['batch', 'refine']);
  const refine = posts.find((p) => p.type === 'refine');
  expect(refine.left).toBe(0);
  expect(refine.items.map((i: Msg) => i.text)).toContain('Titel');
  expect(refine.items.every((i: Msg) => i.role === 'article')).toBe(true);
  expect(document.getElementById('t')!.textContent).toBe('R:Titel');
  expect(document.querySelector('nav a')!.textContent).toBe('d:Start');
  expect(animate).toHaveBeenCalledTimes(1); // the title is the one node on screen
  delete (HTMLElement.prototype as any).animate;
});

test('Reduce Motion swaps refined text with no fade', async () => {
  const animate = jest.fn();
  (HTMLElement.prototype as any).animate = animate;
  (window as any).matchMedia = (q: string) => ({ matches: q.includes('reduce') });
  await load(`<article><h1 id="t">Titel</h1>${para('Eins')}${para('Zwei')}</article>`, {
    head: ld('NewsArticle'),
    io: true,
    reply: (m) => m.type === 'page' ? { translate: true }
      : { items: m.items.map((i: Msg) => ({ id: i.id, text: `x:${i.text}`, refine: m.type === 'batch' })) },
  });
  ioCallback!([{ target: document.getElementById('t'), isIntersecting: true }]);
  await flush();
  expect(document.getElementById('t')!.textContent).toBe('x:Titel');
  expect(animate).not.toHaveBeenCalled();
  delete (HTMLElement.prototype as any).animate;
  delete (window as any).matchMedia;
});

test('retry re-sends only untranslated nodes of the asked roles', async () => {
  let ready = false;
  await load(`<article><h1>Titel</h1>${para('Eins')}${para('Zwei')}</article><nav><a href="/x">Menü</a></nav>`, {
    head: ld('NewsArticle'),
    reply: (m) => m.type === 'page' ? { translate: true }
      : { items: m.items.map((i: Msg) => ({ id: i.id, text: i.role === 'other' && !ready ? null : i.text.toUpperCase() })) },
  });
  expect(document.querySelector('nav a')!.textContent).toBe('Menü');
  const before = posts.length;
  ready = true;
  (window as any).__meraTranslate.retry(['other']);
  await flush();
  const again = posts.slice(before).flatMap((p) => p.items);
  expect(again.map((i: Msg) => i.text)).toEqual(['Menü']);
  expect(document.querySelector('nav a')!.textContent).toBe('MENÜ');
});

const settle = async () => { await flush(); jest.advanceTimersByTime(301); await flush(); };
const story = (title: string, lead: string, extra = '') =>
  `<article><h1>${title}</h1>${para(lead)}${para(`${lead} twee`)}${extra}</article>`;
const startingWith = (s: string) => sent().filter((i: Msg) => i.text.startsWith(s));

test('a site that swaps its article for a new copy while loading: the copy is still the article', async () => {
  await load(story('Oude titel', 'Oud'), { head: ld('NewsArticle') });
  document.querySelector('article')!.outerHTML = story('Nieuwe titel', 'Nieuw',
    '<div contenteditable><p>getypte tekst</p></div><textarea>concept</textarea><div role="textbox">zoekvraag</div>');
  await settle();
  expect(roles()['Nieuwe titel']).toBe('article');
  expect(startingWith('Nieuw ').map((i: Msg) => i.role)).toEqual(['article', 'article']);
  expect(sent().map((i: Msg) => i.text).join()).not.toMatch(/getypte|concept|zoekvraag/);
});

test('a title outside the article that is replaced by a new copy is found again', async () => {
  await load(`<h1>Oude titel</h1><article>${para('Eins')}${para('Zwei')}</article>`, { head: ld('NewsArticle') });
  document.querySelector('h1')!.outerHTML = '<h1>Nieuwe titel</h1>';
  await settle();
  expect(roles()['Nieuwe titel']).toBe('article');
});

test('an article removed with no replacement leaves the rest translated and sends nothing twice', async () => {
  await load(`<nav><a href="/">Start</a></nav>${story('Titel', 'Eins')}<div id="more"></div>`, { head: ld('NewsArticle') });
  document.querySelector('article')!.remove();
  for (const text of ['Later', 'Nog later']) {
    document.getElementById('more')!.insertAdjacentHTML('beforeend', `<span>${text}</span>`);
    await settle();
  }
  expect(document.querySelector('nav a')!.textContent).toBe('START');
  expect(sent().map((i: Msg) => i.text).filter((t: string) => !t.startsWith('Eins')).sort()).toEqual(['Later', 'Nog later', 'Start', 'Titel']);
  expect(sent()).toHaveLength(6);
});

const rolesOf = (s: string) => sent().filter((i: Msg) => i.text.startsWith(s)).map((i: Msg) => i.role);
const expectRole = (role: string, ...starts: string[]) =>
  expect(starts.map((s) => [s, [...new Set(rolesOf(s))]])).toEqual(starts.map((s) => [s, [role]]));
const LONG = 'Een lange zin die ruim boven de tachtig tekens uitkomt en dus als proza zou kunnen tellen.';
const body3 = `<div class="body">${para('Eén')}${para('Twee')}${para('Drie')}</div>`;
// The page's own metadata: the full text comes with tags, entities and other spacing than the page's.
const told = (o: object) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'NewsArticle', ...o })}</script>`;
const bodyOf = (...texts: string[]) => texts.map((t) => `<p>${t.replace(/ /g, '&nbsp; ')}</p>`).join('\n');
const tap = async () => {
  document.querySelectorAll('.shut').forEach((e) => e.classList.remove('shut'));
  document.querySelector('button')!.click();
  jest.advanceTimersByTime(500);
  await settle();
};
const SHUT = '<style>.shut { display: none }</style>';

// What a text's place already made article stays article, whatever the boxes around it are called.
test.each(['class="category-comment"', 'class="commentable"', 'class="not-logged-in"', 'class="cookies-accepted has-comments"', 'id="user-panel"', 'role="log"'])(
  'a body inside a wrapper with %s is article', async (attr) => {
    await load(`<h1>Titel van het verhaal</h1><div ${attr}><article>${body3}</article></div>`, { head: ld('NewsArticle') });
    expectRole('article', 'Titel', 'Eén', 'Twee', 'Drie');
  });

test('the posts of a live page are article: list items with boxes in them, a log, a post naming an address', async () => {
  const post = (s: string) => `<li><div><span>12:0${s.length} ${s}tijd</span><div>${para(s)}</div></div></li>`;
  await load(`<h1>Titel van het verhaal</h1><article><div role="log"><ol>${post('Eén')}${post('Twee')}${post('Drie')}</ol></div>
    <p>Tips naar redactie@news.example ${LONG}</p></article>`, { head: ld('LiveBlogPosting') });
  expectRole('article', 'Eén', 'Twee', 'Drie', '12:0', 'Tips');
});

const card = (s: string, own = '') => `<div class="card"><div class="text"><div>${para(s)}${own}</div></div></div>`;
const cardText = (s: string) => new DOMParser().parseFromString(para(s), 'text/html').body.textContent!;

test('an article cut into cards is article where the metadata holds its text; comments in the same boxes are not', async () => {
  await load(`<div><h1>Titel van het verhaal</h1><p class="lead">Intro ${LONG}</p><div class="banner"><p>Hallo Jan de Vries ${LONG}</p></div>
    <div>${card('Eén')}${card('Twee', '<p>Zes <a href="/x">gelinkte</a> en <b>vette</b> woorden in deze zin</p><p>Jan de Vries zei wat</p>')}${card('Drie')}
      ${card('Reactie', '<p>Jan de Vries</p>')}<div class="card"><div class="text"><div><p>${cardText('Eén')} Onzin, zegt Piet</p></div></div></div></div></div>`,
    { head: told({ headline: 'Titel van het verhaal', description: `Intro ${LONG}`, articleBody: bodyOf(cardText('Eén'), cardText('Twee'), 'Zes gelinkte en vette woorden in deze zin', 'Jan de Vries zei wat', cardText('Drie')) }) });
  expectRole('article', 'Titel', 'Intro', 'Twee', 'Drie', 'Zes', 'gelinkte', 'vette', 'woorden');
  expectRole('other', 'Hallo', 'Reactie', 'Jan de Vries'); // a commenter whose name is in the article too
  expect(sent().filter((i: Msg) => i.text.includes('Onzin')).map((i: Msg) => i.role)).toEqual(['other']); // quotes the article, adds words
});

test('with no full text in the metadata, cards, comments, a standfirst and a greeting stay as their place makes them', async () => {
  await load(`<main><h1>Titel van het verhaal</h1><div>Hallo Jan ${LONG}</div><div>Intro ${LONG}</div>${body3}
    <ul><li><div><b>Piet Jansen</b><p>Reactie ${LONG}</p></div></li></ul><div role="log">Chat ${LONG}</div></main>`, { head: ld('NewsArticle') });
  expectRole('article', 'Titel', 'Eén', 'Twee', 'Drie');
  expectRole('other', 'Hallo', 'Intro', 'Piet', 'Reactie', 'Chat');
});

test('a body with no paragraph tags is article where the metadata holds it; comments below it in the same box are not', async () => {
  const line = (s: string) => `<div class="line">${s} ${LONG}</div>`;
  await load(`<div id="story"><h1>Titel van het verhaal</h1>${line('Eén')}${line('Twee')}${line('Drie')}${line('Reactie')}${line('Nog een')}</div>`,
    { head: told({ headline: 'Titel van het verhaal', articleBody: ['Eén', 'Twee', 'Drie'].map((s) => `${s} ${LONG}`).join(' '), comment: [{ '@type': 'Comment', text: `Reactie ${LONG}`, articleBody: `Reactie ${LONG}` }] }) });
  expectRole('article', 'Titel', 'Eén', 'Twee', 'Drie');
  expectRole('other', 'Reactie', 'Nog een');
  // The block found later sends nothing again: the page shows translations now, the metadata the original.
  document.getElementById('story')!.insertAdjacentHTML('afterend', `<div>${para('Later').repeat(3)}</div>`);
  await settle();
  expect([rolesOf('Eén'), rolesOf('Reactie'), rolesOf('Later')]).toEqual([['article'], ['other'], ['article', 'article', 'article']]);
});

test('a box is looked up once per pass, and again in the next pass when the page changed it', async () => {
  const lines = Array.from({ length: 200 }, (_, i) => `Regel ${i} van het verhaal`);
  const read = jest.spyOn(document, 'createTreeWalker');
  await load(`<div id="box">${lines.join('<br>')}</div>`, { head: told({ articleBody: lines.join(' ') }) });
  expect(new Set(rolesOf('Regel'))).toEqual(new Set(['article']));
  expect(read.mock.calls.filter(([n]) => n === document.getElementById('box'))).toHaveLength(1);
  read.mockRestore();
  document.getElementById('box')!.insertAdjacentHTML('beforeend', '<br>Hallo Jan de Vries');
  await settle();
  expectRole('other', 'Hallo');
});

test('a title in a header is article only when it is the headline the metadata gives', async () => {
  await load(`<header><h1>Sitenaam</h1></header><main><header><h1>Titel van het verhaal</h1></header>${body3}</main>`,
    { head: told({ headline: 'Titel van het verhaal', articleBody: 'Sitenaam meldt dit.' }) });
  expectRole('article', 'Titel', 'Eén');
  expectRole('other', 'Sitenaam');
});

const DATE = '<meta property="article:published_time" content="2026-12-26 09:04:55">';
const named = (type: string, title: string, description: string, date = DATE) =>
  `${date}<meta name="og:type" content="${type}"><meta property="og:title" content="${title}"><meta property="og:description" content="${description}">`;
const SHORT = 'De uitgever noemt in de rechtszaak een deel van het contract.';
const flash = (h1: string) => `<nav><h1>Nieuws van vandaag</h1></nav><header><h1>${h1}</h1><p>Vandaag</p></header><article><div>${SHORT}</div><a href="/bron">Bron</a></article>
  <a href="/2"><h3>Een heel ander verhaal van vandaag</h3></a>`;

test('a short item whose type is given by name, with its title in a header, is article by its metadata', async () => {
  await load(flash('Meta betaalt een uitgever'), { head: named('article', 'Meta betaalt een uitgever-36kr', SHORT) });
  expectRole('article', 'Meta betaalt', 'De uitgever noemt');
  expectRole('other', 'Nieuws van', 'Vandaag', 'Bron', 'Een heel ander');
});

test('a site or section name in a header is not the title, nor is any title on a home page', async () => {
  await load(flash('Nieuwsblad Vandaag'), { head: named('article', 'Nieuwsblad Vandaag: Meta betaalt een uitgever in Californië', SHORT) });
  expectRole('other', 'Nieuwsblad');
  await load(flash('Politiek'), { head: named('article', 'Politiek - Blad', 'Alles over politiek') });
  expectRole('other', 'Politiek');
  // A section or a missing page that calls itself an article, as some do: it has no date of publication.
  await load(flash('Binnenlands nieuws'), { head: named('article', 'Binnenlands nieuws - Blad', SHORT, '') });
  expectRole('other', 'Binnenlands', 'De uitgever');
  await load(flash('404 – Artikel niet gevonden'), { head: named('article', '404 – Artikel niet gevonden - Blad', SHORT, '') });
  expectRole('other', '404', 'De uitgever');
  await load(flash('Nieuwsblad Vandaag'), { path: '/', head: named('article', 'Nieuwsblad Vandaag', SHORT) });
  expectRole('other', 'Nieuwsblad', 'De uitgever');
  await load(flash('Nieuwsblad Vandaag'), { head: named('website', 'Nieuwsblad Vandaag', SHORT) });
  expectRole('other', 'Nieuwsblad', 'De uitgever');
});

test('a type given by name takes no headline away from a list page', async () => {
  const list = '<main><ul><li><a href="/1">Een kop over de verkiezingen van morgen in Den Haag</a></li></ul></main>';
  await load(list, { path: '/politiek' });
  expectRole('headline', 'Een kop');
  await load(list, { path: '/politiek', head: named('article', 'Politiek', '') });
  expectRole('headline', 'Een kop');
});

test('metadata is not read on a home page', async () => {
  await load(`<div>Intro ${LONG}</div>`, { path: '/', head: told({ description: `Intro ${LONG}` }) });
  expectRole('other', 'Intro');
});

test('text a tap reveals in the article block is article only in the boxes of its paragraphs', async () => {
  await load(`${SHUT}<article><h1>Titel van het verhaal</h1><div class="p">${para('Eén')}</div><div class="p">${para('Twee')}</div>
    <div class="p shut"><p>Verder <a href="/x">gelinkt</a> ${LONG}</p></div><div class="pop shut"><p>Ingelogd als Jan ${LONG}</p><span>Jan de Vries</span></div></article>
    <div class="p shut"><p>Buiten ${LONG}</p></div><button>meer</button>`, { head: ld('NewsArticle') });
  await tap();
  expectRole('article', 'Verder', 'gelinkt');
  expectRole('other', 'Ingelogd', 'Jan de Vries', 'Buiten');
});

test('posts a tap loads keep the role their place gives them', async () => {
  await load(`<article><h1>Titel van het verhaal</h1>${para('Eén')}${para('Twee')}</article><button>meer</button>`, { head: ld('NewsArticle') });
  document.querySelector('button')!.click();
  jest.advanceTimersByTime(400);
  document.querySelector('article')!.insertAdjacentHTML('beforeend', `<div class="post"><span>12:05</span><span>Nieuwe post</span><p>Later ${LONG}</p></div>`);
  await flush();
  jest.advanceTimersByTime(100);
  await settle();
  expectRole('article', 'Nieuwe post', 'Later');
});

test('with no classes to tell a revealed paragraph from an account line, it stays other', async () => {
  await load(`${SHUT}<article><h1>Titel van het verhaal</h1>${para('Eén')}${para('Twee')}<p class="shut">Ingelogd als Jan ${LONG}</p></article><button>meer</button>`, { head: ld('NewsArticle') });
  await tap();
  expectRole('article', 'Eén');
  expectRole('other', 'Ingelogd');
});

test('past the node cap a node costs one style read, and a tap costs none', async () => {
  const read = jest.spyOn(window, 'getComputedStyle');
  await load(`<h1>Titel van het verhaal</h1><div class="body">${para('Eén')}${para('Twee')}${'<span>woord</span>'.repeat(5000)}<b id="late">te laat</b></div>`, { head: ld('NewsArticle') });
  expect(read.mock.calls.filter(([e]) => e === document.getElementById('late'))).toHaveLength(1);
  read.mockClear();
  document.body.click();
  jest.advanceTimersByTime(500);
  await settle();
  expect(read).not.toHaveBeenCalled();
  read.mockRestore();
});
