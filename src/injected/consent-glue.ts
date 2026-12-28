// Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
import AutoConsent from '@duckduckgo/autoconsent';

declare const __meraPost: (channel: 'consent', data: unknown) => Promise<unknown | null>;

// Autoconsent asks the host for its config and rules ('init'); the reply goes straight back in.
const consent: AutoConsent = new AutoConsent(async (msg) => {
  const reply = await __meraPost('consent', msg);
  if (reply) await consent.receiveMessageCallback(reply as Parameters<AutoConsent['receiveMessageCallback']>[0]);
}, null, null);

export {}; // a module, so its names stay out of the global scope
