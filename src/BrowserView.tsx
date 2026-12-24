// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { createElement, forwardRef, useEffect, useImperativeHandle, useRef } from 'react';
import { Platform } from 'react-native';
import { createBridge } from './bridge';
import { CONSENT_SCRIPT, TRANSLATE_SCRIPT } from './injected/generated';
import { buildDenyScript } from './deny-script';
import { createConsentHost } from './consent/host';
import { createConsentWallGuard } from './consent/wall';
import { getNativeView, isBrowserAvailable, isCrash } from './native';
import { createPageTranslator } from './translate/page-translator';
import type { ConsentEvent, Container, CookieMode, NativeMessage, Protections, TextRole, TranslationOptions, TranslationState, TranslationStateEvent } from './types';

export interface BrowserViewProps {
  initialUrl: string;
  container: Container;
  consent: CookieMode;
  translation?: TranslationOptions;
  handoffHosts?: string[];
  globalPrivacyControl?: boolean;
  protections?: Protections;
  onNavigation?(e: { url: string; title: string; loading: boolean; progress: number; canGoBack: boolean; canGoForward: boolean }): void;
  onExternalUrl?(e: { url: string; reason: 'scheme' | 'handoff' | 'download'; userGesture: boolean }): void;
  onPopupBlocked?(e: { url: string }): void;
  /** crashed: the page's process kept dying and the view stopped reloading it. */
  onLoadError?(e: { url: string; code: number; description: string; crashed: boolean }): void;
  onConsent?(e: ConsentEvent): void;
  onTranslationState?(e: TranslationStateEvent): void;
}

export interface BrowserViewHandle {
  goBack(): void; goForward(): void; reload(): void; stop(): void;
  setTranslationEnabled(enabled: boolean): void;
  /** Translate again the nodes of these roles that have no translation yet (a host model became ready). */
  retryUntranslated(roles: TextRole[]): void;
}

const originOf = (url: string) => { try { return new URL(url).origin; } catch { return null; } };

const Inner = forwardRef<BrowserViewHandle, BrowserViewProps>((props, handle) => {
  const p = useRef(props);
  p.current = props;
  const native = useRef<any>(null);
  const top = useRef<string | null>(null);
  const bridge = useRef(createBridge({ android: Platform.OS === 'android' })).current;
  const reloadTranslation = () => native.current?.evaluateInPage('window.__meraTranslate && window.__meraTranslate.reload()');
  const translator = useRef(
    props.translation ? createPageTranslator(() => p.current.translation!, (s) => p.current.onTranslationState?.(s), reloadTranslation) : null,
  ).current;
  // React may run effects again on a view that stays: its page's document is gone by then, so the page asks again.
  const disposed = useRef(false);
  useEffect(() => {
    if (disposed.current) reloadTranslation();
    disposed.current = false;
    return () => {
      translator?.dispose();
      disposed.current = true;
    };
  }, []);
  const pageUrl = useRef(props.initialUrl);
  const wall = useRef(createConsentWallGuard()).current;
  const consentHost = useRef(
    props.consent !== 'off'
      ? createConsentHost({
          mode: props.consent,
          onConsent: (e) => {
            if (e.action === 'optOut' && e.result === 'done') wall.rejected(pageUrl.current, e.cmp);
            p.current.onConsent?.(e);
          },
        })
      : null,
  ).current;

  const setTranslationEnabled = (enabled: boolean) => {
    translator?.setEnabled(enabled);
    native.current?.evaluateInPage(`window.__meraTranslate && window.__meraTranslate.setEnabled(${enabled})`);
  };
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return; }
    if (props.translation) setTranslationEnabled(props.translation.enabled);
  }, [props.translation?.enabled]);

  const prevTarget = useRef(props.translation?.target);
  useEffect(() => {
    const t = props.translation?.target;
    if (!translator || t === prevTarget.current) return;
    prevTarget.current = t;
    translator.retarget();
    // Restores the originals and asks again, so the new target gets a new document.
    reloadTranslation();
  }, [props.translation?.target]);

  useImperativeHandle(handle, () => ({
    goBack: () => native.current?.goBack(),
    goForward: () => native.current?.goForward(),
    reload: () => native.current?.reload(),
    stop: () => native.current?.stopLoading(),
    setTranslationEnabled,
    retryUntranslated: (roles) =>
      native.current?.evaluateInPage(`window.__meraTranslate && window.__meraTranslate.retry(${JSON.stringify(roles)})`),
  }));

  // Every message gets exactly one reply so native frees its pending slot.
  async function onMessage(e: { nativeEvent: NativeMessage }) {
    const ev = e.nativeEvent;
    const m = bridge.accept(ev, top.current);
    const reply = (seq: unknown, data: unknown) =>
      native.current?.reply(ev.replyId, JSON.stringify({ seq, data: data ?? null }));
    if (!m) {
      if (typeof ev?.replyId !== 'string') return;
      let seq: unknown = null; // echo seq so the Android shim settles the promise instead of throwing on null
      try { seq = JSON.parse(ev.data)?.seq ?? null; } catch {}
      reply(seq, null);
      return;
    }
    let out: unknown = null;
    try {
      if (m.channel === 'page') out = await translator?.handle(m.data);
      else {
        // Rules match on a path, so use the URL autoconsent reports when it belongs to this frame's origin.
        const d = m.data as any;
        const u = d?.type === 'init' && typeof d.url === 'string' && originOf(d.url) === ev.origin ? d.url : ev.origin + '/';
        out = await consentHost?.handle(m.data, { url: u, isMainFrame: ev.isMainFrame });
      }
    } catch {
      out = null;
    }
    reply(m.seq, out);
  }

  const NativeView = getNativeView();
  return createElement(NativeView, {
    ref: native,
    style: { flex: 1 },
    source: { url: props.initialUrl },
    container: props.container.kind === 'site' ? { kind: 'site', siteKey: props.container.key } : props.container,
    translateScript: props.translation ? TRANSLATE_SCRIPT : null,
    consentScript: props.consent !== 'off' ? CONSENT_SCRIPT : null,
    denyScript: buildDenyScript(props.globalPrivacyControl, props.protections?.permissions !== false),
    protections: {
      permissions: props.protections?.permissions !== false,
      motionSensors: props.protections?.motionSensors !== false,
      dialogLimit: props.protections?.dialogLimit !== false,
      httpsUpgrade: props.protections?.httpsUpgrade !== false,
    },
    handoffHosts: props.handoffHosts ?? [],
    onMessage,
    onNavigation: (e: any) => {
      const url: string = e.nativeEvent.url;
      top.current = originOf(url);
      const back = wall.navigated(url);
      if (back) {
        // Leave the banner to the reader on the page they opened, instead of rejecting into a loop.
        consentHost?.stop();
        native.current?.stopLoading();
        native.current?.evaluateInPage(`location.replace(${JSON.stringify(back.url)})`);
        p.current.onConsent?.({ action: 'optOut', cmp: back.cmp, result: 'wall' });
      } else if (url) pageUrl.current = url;
      p.current.onNavigation?.(e.nativeEvent);
    },
    onExternalUrl: (e: any) => p.current.onExternalUrl?.(e.nativeEvent),
    onPopupBlocked: (e: any) => p.current.onPopupBlocked?.(e.nativeEvent),
    onLoadError: (e: any) => p.current.onLoadError?.({ ...e.nativeEvent, crashed: isCrash(e.nativeEvent) }),
  });
});

// No hooks here, so a missing native module renders nothing instead of throwing.
export const BrowserView = forwardRef<BrowserViewHandle, BrowserViewProps>((props, ref) => {
  if (!isBrowserAvailable()) return null;
  const key = JSON.stringify([props.container, props.consent, !!props.translation]);
  return createElement(Inner, { key, ref, ...props });
});
