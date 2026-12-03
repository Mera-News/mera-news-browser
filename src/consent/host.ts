// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
// Stub: replaced by the consent unit.
import type { ConsentEvent } from '../types';

export function createConsentHost(_opts: { mode: 'reject' | 'accept'; onConsent?: (e: ConsentEvent) => void }):
  { handle(msg: unknown, frame: { url: string; isMainFrame: boolean }): Promise<unknown | null> } {
  return { handle: async () => null };
}
