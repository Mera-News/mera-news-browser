// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import AutoConsent from '@duckduckgo/autoconsent';

declare const __meraPost: (channel: 'consent', data: unknown) => Promise<unknown | null>;

// Autoconsent asks the host for its config and rules ('init'); the reply goes straight back in.
const consent: AutoConsent = new AutoConsent(async (msg) => {
  const reply = await __meraPost('consent', msg);
  if (reply) await consent.receiveMessageCallback(reply as Parameters<AutoConsent['receiveMessageCallback']>[0]);
}, null, null);

export {}; // a module, so its names stay out of the global scope
