// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import type { NativeMessage } from './types';

export const MAX_ITEMS = 40;
export const MAX_TEXT = 2000;
export const MAX_NODES = 5000;
export const MAX_PER_SECOND = 100;

export interface Accepted { channel: 'page' | 'consent'; seq: unknown; data: unknown; replyId: string }

// One bridge per mounted view. topOrigin is the origin of the top document from the last onNavigation.
export function createBridge(opts: { android: boolean; now?: () => number }) {
  const now = opts.now ?? Date.now;
  const nodes = new Map<string, number>();
  // Separate budgets so consent traffic from many frames cannot starve the page channel.
  const win = { page: { start: 0, n: 0 }, consent: { start: 0, n: 0 } };

  function validPage(d: any): boolean {
    if (!d || typeof d !== 'object' || typeof d.docId !== 'string') return false;
    if (d.type === 'page') {
      return typeof d.url === 'string' && (d.lang === null || typeof d.lang === 'string')
        && typeof d.sample === 'string' && d.sample.length <= MAX_TEXT;
    }
    if (d.type !== 'batch' || !Array.isArray(d.items) || d.items.length > MAX_ITEMS) return false;
    for (const i of d.items) {
      if (!i || typeof i.id !== 'number' || typeof i.text !== 'string' || i.text.length > MAX_TEXT) return false;
    }
    const total = (nodes.get(d.docId) ?? 0) + d.items.length;
    if (total > MAX_NODES) return false;
    if (nodes.size > 20) nodes.clear(); // a page that mints docIds endlessly only resets its own budget
    nodes.set(d.docId, total);
    return true;
  }

  return {
    accept(msg: NativeMessage, topOrigin: string | null): Accepted | null {
      if (!msg || typeof msg.data !== 'string' || typeof msg.replyId !== 'string') return null;
      let w: any;
      try { w = JSON.parse(msg.data); } catch { return null; }
      if (!w || typeof w !== 'object') return null;
      const channel: unknown = opts.android ? w.channel : msg.channel;
      if (channel !== 'page' && channel !== 'consent') return null;
      const t = now();
      const c = win[channel];
      if (t - c.start >= 1000) { c.start = t; c.n = 0; }
      if (++c.n > MAX_PER_SECOND) return null;
      if (channel === 'page') {
        // Android has one listener for every frame, so the page channel is trusted only from the top document.
        if (opts.android && (!msg.isMainFrame || !topOrigin || msg.origin !== topOrigin)) return null;
        if (!validPage(w.data)) return null;
      }
      return { channel, seq: w.seq, data: w.data, replyId: msg.replyId };
    },
  };
}
