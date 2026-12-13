// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import type { NativeMessage } from './types';

export const MAX_ITEMS = 40;
export const MAX_TEXT = 2000;
export const MAX_NODES = 5000;
export const MAX_PER_SECOND = 100;
const ROLES = ['article', 'headline', 'other'];

export interface Accepted { channel: 'page' | 'consent'; seq: unknown; data: unknown; replyId: string }

// One bridge per mounted view. topOrigin is the origin of the top document from the last onNavigation.
export function createBridge(opts: { android: boolean; now?: () => number }) {
  const now = opts.now ?? Date.now;
  // Separate budgets so consent traffic from many frames cannot starve the page channel.
  const win = { page: { start: 0, n: 0 }, consent: { start: 0, n: 0 } };

  function validPage(d: any): boolean {
    if (!d || typeof d !== 'object' || typeof d.docId !== 'string') return false;
    if (d.type === 'page') {
      return typeof d.url === 'string' && (d.lang === null || typeof d.lang === 'string')
        && typeof d.sample === 'string' && d.sample.length <= MAX_TEXT;
    }
    if (d.type !== 'batch' && d.type !== 'refine') return false;
    if (!Array.isArray(d.items) || d.items.length > MAX_ITEMS) return false;
    if (d.type === 'refine' && !(Number.isInteger(d.left) && d.left >= 0 && d.left < MAX_NODES)) return false;
    for (const i of d.items) {
      if (!i || !Number.isInteger(i.id) || i.id < 0 || i.id >= MAX_NODES || typeof i.text !== 'string' || i.text.length > MAX_TEXT) return false;
      if (i.role !== undefined && !ROLES.includes(i.role)) return false;
    }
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
