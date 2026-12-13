// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A "consent or pay" banner answers a reject by sending the reader to a subscribe or sign-in page,
// whose own banner is rejected again: a loop. A reject followed at once by the top page leaving
// the document it was made on, for another page of the same site, is taken as that wall, once per view.
// A consent page on its own site (DPG Media's privacy gate) sends the reader back to the publisher after a reject: not a wall.
import { siteKeyOf } from '../site-key';

const WINDOW_MS = 2000;

const doc = (url: string) => {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url;
  }
};

export function createConsentWallGuard(opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now;
  let last: { url: string; cmp: string; at: number } | null = null;
  let tripped = false;
  return {
    rejected(url: string, cmp: string) {
      if (!tripped) last = { url, cmp, at: now() };
    },
    /** The page to return to and the banner's vendor when this navigation is the wall, else null. */
    navigated(url: string): { url: string; cmp: string } | null {
      const r = last;
      if (!r || tripped || !url) return null;
      if (now() - r.at > WINDOW_MS) {
        last = null;
        return null;
      }
      if (doc(url) === doc(r.url)) return null;
      if (siteKeyOf(url) !== siteKeyOf(r.url)) {
        last = null;
        return null;
      }
      tripped = true;
      last = null;
      return { url: r.url, cmp: r.cmp };
    },
  };
}
