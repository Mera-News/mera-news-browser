// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createConsentWallGuard } from '../../src/consent/wall';

const article = 'https://news.example.com/world/story.html?utm_source=app';
const clock = () => {
  let t = 1000;
  return { now: () => t, tick: (ms: number) => { t += ms; } };
};

test('leaving the page right after a reject trips once, with the page to return to', () => {
  const c = clock();
  const g = createConsentWallGuard({ now: c.now });
  g.rejected(article, 'didomi');
  c.tick(300);
  expect(g.navigated('https://news.example.com/acceder/')).toEqual({ url: article, cmp: 'didomi' });
  // tripped: the redirect chain and later rejects on the login page do not trip again
  expect(g.navigated('https://news.example.com/login/')).toBeNull();
  g.rejected('https://news.example.com/login/', 'didomi');
  expect(g.navigated('https://news.example.com/acceder/')).toBeNull();
});

test('the same page reloading, a new query or a hash after a reject is not a wall', () => {
  const c = clock();
  const g = createConsentWallGuard({ now: c.now });
  g.rejected(article, 'didomi');
  expect(g.navigated(article)).toBeNull();
  expect(g.navigated('https://news.example.com/world/story.html?consent=0')).toBeNull();
  expect(g.navigated('https://news.example.com/world/story.html#comments')).toBeNull();
  expect(g.navigated('')).toBeNull();
});

test('a navigation after the window is the reader moving on', () => {
  const c = clock();
  const g = createConsentWallGuard({ now: c.now });
  g.rejected(article, 'onetrust');
  c.tick(2500);
  expect(g.navigated('https://news.example.com/other/')).toBeNull();
  // the stale reject is gone: a later navigation inside a fresh window still needs a new reject
  expect(g.navigated('https://news.example.com/third/')).toBeNull();
});

test('a navigation with no reject before it never trips', () => {
  const g = createConsentWallGuard();
  expect(g.navigated('https://news.example.com/login/')).toBeNull();
});

test('a consent page on another site sending the reader back to the site after a reject is not a wall', () => {
  const c = clock();
  const g = createConsentWallGuard({ now: c.now });
  g.rejected('https://myprivacy.dpgmedia.nl/consent?siteKey=k&callbackUrl=https%3A%2F%2Fwww.bndestem.nl%2F', 'dpgmedia-nl');
  c.tick(500);
  expect(g.navigated('https://www.bndestem.nl/privacy-gate/accept-tcf2?redirectUri=%2F')).toBeNull();
  // a later same-site wall in the same view is still caught
  g.rejected(article, 'didomi');
  expect(g.navigated('https://news.example.com/acceder/')).toEqual({ url: article, cmp: 'didomi' });
});
