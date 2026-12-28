// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
// SPDX-License-Identifier: MPL-2.0
// Adapted from the dpgmedia-nl rule in @duckduckgo/autoconsent, so this file keeps that project's licence.
import type { AutoConsentCMPRule } from '@duckduckgo/autoconsent';

// DPG Media's privacy gate draws into the shadow root of a body div whose id is 16 random consonants on
// every load; the bundled rule still looks for the old fixed id. Replaces it until upstream catches up.
// Detection keys on the host alone: autoconsent retries detection only after a light-DOM mutation, and the
// banner renders inside the shadow root after the host is attached, so a rule waiting for #pg-modal there
// is never retried (it gives up after 60 s). The popup check polls on a timer instead.
const DPG_HOST = "xpath//html/body/div[string-length(@id)=16 and translate(@id,'bcdfghjklmnpqrstvwxyz','')='']";
export const DPG: AutoConsentCMPRule = {
  name: 'dpgmedia-nl',
  detectCmp: [{ exists: DPG_HOST }],
  detectPopup: [{ waitForVisible: [DPG_HOST, '#pg-modal'], timeout: 10000 }],
  optIn: [{ waitForThenClick: [DPG_HOST, '#pg-accept-btn'] }],
  optOut: [
    {
      if: { visible: [DPG_HOST, '#pg-reject-btn'] },
      then: [{ click: [DPG_HOST, '#pg-reject-btn'] }],
      else: [{ waitForThenClick: [DPG_HOST, '#pg-configure-btn'] }, { waitForThenClick: [DPG_HOST, '#pg-reject-btn'] }],
    },
  ],
};
