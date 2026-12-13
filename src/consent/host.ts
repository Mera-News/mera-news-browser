// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { filterCompactRules } from '@duckduckgo/autoconsent';
import type { AutoConsentCMPRule, AutoConsentRuleStep, Config, IndexedCMPRuleset } from '@duckduckgo/autoconsent';
import compactRules from '@duckduckgo/autoconsent/rules/compact-rules.json';
import fullRules from '@duckduckgo/autoconsent/rules/rules.json';
import type { ConsentEvent } from '../types';

type Mode = 'reject' | 'accept';
type Frame = { url: string; isMainFrame: boolean };

const CONFIG: Omit<Config, 'autoAction'> = {
  enabled: true,
  disabledCmps: [],
  enablePrehide: false,
  enableCosmeticRules: false,
  enableGeneratedRules: true,
  enableHeuristicDetection: false,
  enablePopupMutationObserver: false,
  detectRetries: 20,
  isMainWorld: true,
  prehideTimeout: 2000,
  visualTest: false,
  logs: { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false },
  performanceLoggingEnabled: false,
  heuristicPopupSearchTimeout: 0,
  enableHeuristicHitTest: false,
  heuristicMode: 'off' as Config['heuristicMode'],
};

// The compact rules carry no optIn steps, so accepting needs the full list.
const clicks = (steps: AutoConsentRuleStep[] = []): boolean =>
  steps.some((s) => s.click || s.waitForThenClick || clicks(s.then) || clicks(s.else) || clicks(s.any));

const hides = (steps: AutoConsentRuleStep[] = []): boolean =>
  steps.some((s) => s.hide || hides(s.then) || hides(s.else) || hides(s.any));

// DPG Media's privacy gate draws into the shadow root of a body div whose id is 16 random consonants on
// every load; the bundled rule still looks for the old fixed id. Replaces it until upstream catches up.
// Detection keys on the host alone: autoconsent retries detection only after a light-DOM mutation, and the
// banner renders inside the shadow root after the host is attached, so a rule waiting for #pg-modal there
// is never retried (it gives up after 60 s). The popup check polls on a timer instead.
const DPG_HOST = "xpath//html/body/div[string-length(@id)=16 and translate(@id,'bcdfghjklmnpqrstvwxyz','')='']";
const DPG: AutoConsentCMPRule = {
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

function fullRulesFor({ url, isMainFrame }: Frame): AutoConsentCMPRule[] {
  return (fullRules as { autoconsent: AutoConsentCMPRule[] }).autoconsent.filter((r) => {
    if (r.name === DPG.name) return false;
    if (r.cosmetic || hides(r.optIn) || !clicks(r.optIn)) return false;
    if (isMainFrame ? r.runContext?.main === false : r.runContext?.frame !== true) return false;
    return !r.runContext?.urlPattern || url.match(r.runContext.urlPattern) !== null;
  });
}

function rulesFor(mode: Mode, frame: Frame) {
  const own = frame.isMainFrame ? [DPG] : [];
  if (mode === 'accept') return { autoconsent: [...own, ...fullRulesFor(frame)] };
  const compact = filterCompactRules(compactRules as unknown as IndexedCMPRuleset, { url: frame.url, mainFrame: frame.isMainFrame });
  // r[2] === 1: cosmetic; r[1]: the rule's name
  return { autoconsent: own, compact: { ...compact, r: compact.r.filter((r) => r[2] !== 1 && r[1] !== DPG.name) } };
}

export function createConsentHost(opts: { mode: Mode; onConsent?: (e: ConsentEvent) => void }):
  { handle(msg: unknown, frame: Frame): Promise<unknown | null>; stop(): void } {
  const action = opts.mode === 'reject' ? 'optOut' : 'optIn';
  const seen = new Set<string>();
  let stopped = false;
  const emit = (cmp: unknown, url: unknown, act: ConsentEvent['action'], result: ConsentEvent['result']) => {
    if (typeof cmp !== 'string') return;
    const key = `${act}|${cmp}|${url}`;
    if (seen.has(key)) return;
    seen.add(key);
    opts.onConsent?.({ action: act, cmp, result });
  };

  return {
    /** No more banner handling in this view: a later page's autoconsent gets no config and does nothing. */
    stop() {
      stopped = true;
    },
    async handle(msg, frame) {
      if (stopped || !msg || typeof msg !== 'object') return null;
      const m = msg as Record<string, unknown>;
      switch (m.type) {
        case 'init':
        {
          // Native reports an origin for iframes (no trailing slash), which most urlPatterns miss; the page's own href refines it.
          const url = typeof m.url === 'string' && (m.url === frame.url || m.url.startsWith(frame.url.replace(/\/$/, '') + '/')) ? m.url : frame.url;
          return { type: 'initResp', config: { ...CONFIG, autoAction: action }, rules: rulesFor(opts.mode, { ...frame, url }) };
        }
        case 'optOutResult':
        case 'optInResult':
          emit(m.cmp, m.url, m.type === 'optOutResult' ? 'optOut' : 'optIn', m.result === true ? 'done' : 'failed');
          return null;
        case 'autoconsentDone':
          emit(m.cmp, m.url, action, 'done');
          return null;
        default: // includes 'eval': isMainWorld means it is never needed
          return null;
      }
    },
  };
}
