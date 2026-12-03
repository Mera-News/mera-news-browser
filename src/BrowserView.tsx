// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createElement, forwardRef, useImperativeHandle, useRef } from 'react';
import { Platform } from 'react-native';
import { createBridge } from './bridge';
import { CONSENT_SCRIPT, TRANSLATE_SCRIPT } from './injected/generated';
import { createConsentHost } from './consent/host';
import { getNativeView, isBrowserAvailable } from './native';
import { createPageTranslator } from './translate/page-translator';
import type { ConsentEvent, Container, CookieMode, NativeMessage, TranslationOptions, TranslationState } from './types';

export interface BrowserViewProps {
  initialUrl: string;
  container: Container;
  consent: CookieMode;
  translation?: TranslationOptions;
  handoffHosts?: string[];
  onNavigation?(e: { url: string; title: string; loading: boolean; progress: number; canGoBack: boolean; canGoForward: boolean }): void;
  onExternalUrl?(e: { url: string; reason: 'scheme' | 'handoff' | 'download' }): void;
  onPopupBlocked?(e: { url: string }): void;
  onLoadError?(e: { url: string; code: number; description: string }): void;
  onConsent?(e: ConsentEvent): void;
  onTranslationState?(e: { state: TranslationState; source?: string }): void;
}

export interface BrowserViewHandle {
  goBack(): void; goForward(): void; reload(): void; stop(): void;
  setTranslationEnabled(enabled: boolean): void;
}

const originOf = (url: string) => { try { return new URL(url).origin; } catch { return null; } };

const Inner = forwardRef<BrowserViewHandle, BrowserViewProps>((props, handle) => {
  const p = useRef(props);
  p.current = props;
  const native = useRef<any>(null);
  const top = useRef<string | null>(null);
  const bridge = useRef(createBridge({ android: Platform.OS === 'android' })).current;
  const translator = useRef(
    props.translation ? createPageTranslator(() => p.current.translation!, (s) => p.current.onTranslationState?.(s)) : null,
  ).current;
  const consentHost = useRef(
    props.consent !== 'off' ? createConsentHost({ mode: props.consent, onConsent: (e) => p.current.onConsent?.(e) }) : null,
  ).current;
  const url = useRef(props.initialUrl);

  useImperativeHandle(handle, () => ({
    goBack: () => native.current?.goBack(),
    goForward: () => native.current?.goForward(),
    reload: () => native.current?.reload(),
    stop: () => native.current?.stopLoading(),
    setTranslationEnabled(enabled) {
      translator?.setEnabled(enabled);
      native.current?.evaluateInPage(`window.__meraTranslate && window.__meraTranslate.setEnabled(${enabled})`);
    },
  }));

  async function onMessage(e: { nativeEvent: NativeMessage }) {
    const m = bridge.accept(e.nativeEvent, top.current);
    if (!m) return;
    try {
      const out = m.channel === 'page'
        ? await translator?.handle(m.data)
        : await consentHost?.handle(m.data, {
          url: e.nativeEvent.isMainFrame && e.nativeEvent.origin === top.current ? url.current : e.nativeEvent.origin,
          isMainFrame: e.nativeEvent.isMainFrame,
        });
      if (out != null) native.current?.reply(m.replyId, JSON.stringify({ seq: m.seq, data: out }));
    } catch {
      // a failed handler means no reply; native drops the pending one
    }
  }

  const NativeView = getNativeView();
  return createElement(NativeView, {
    ref: native,
    style: { flex: 1 },
    source: { url: props.initialUrl },
    container: props.container.kind === 'site' ? { kind: 'site', siteKey: props.container.key } : props.container,
    translateScript: props.translation ? TRANSLATE_SCRIPT : null,
    consentScript: props.consent !== 'off' ? CONSENT_SCRIPT : null,
    handoffHosts: props.handoffHosts ?? [],
    onMessage,
    onNavigation: (e: any) => {
      top.current = originOf(e.nativeEvent.url);
      url.current = e.nativeEvent.url;
      p.current.onNavigation?.(e.nativeEvent);
    },
    onExternalUrl: (e: any) => p.current.onExternalUrl?.(e.nativeEvent),
    onPopupBlocked: (e: any) => p.current.onPopupBlocked?.(e.nativeEvent),
    onLoadError: (e: any) => p.current.onLoadError?.(e.nativeEvent),
  });
});

// No hooks here, so a missing native module renders nothing instead of throwing.
export const BrowserView = forwardRef<BrowserViewHandle, BrowserViewProps>((props, ref) => {
  if (!isBrowserAvailable()) return null;
  const key = JSON.stringify([props.container, props.consent, !!props.translation]);
  return createElement(Inner, { key, ref, ...props });
});
