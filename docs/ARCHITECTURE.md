# Architecture

mera-news-browser is an Expo module. One native view wraps `WKWebView` on iOS and
`android.webkit.WebView` on Android. Everything a feature needs beyond the native primitives lives
in TypeScript (`src/`) and in two scripts injected into pages (`src/injected/`).

```
 your app ──props──▶ <BrowserView> (src/BrowserView.tsx)
                        │  validates every page message (src/bridge.ts)
                        │  translation: src/translate/page-translator.ts ──▶ your translate()
                        │  cookie banners: src/consent/host.ts (autoconsent rules)
                        ▼
              native view "MeraBrowserView" + module "MeraBrowser"
                        │  containers, document-start scripts, message channel, popups, handoff
                        ▼
                 WKWebView / WebView ──▶ page + injected walker.js / consent.js
```

## Native contract

This is the only surface the TypeScript layer uses. Both platforms implement all of it. Names are
exact.

### Module `MeraBrowser`

| Function | Returns | Meaning |
|---|---|---|
| `capabilities()` | `{ siteContainers: boolean, allFramesAtStart: boolean, isolatedWorld: boolean }` | `siteContainers`: a per-site persistent store exists (iOS 17+, Android `MULTI_PROFILE`). `allFramesAtStart`: scripts run at document start in every frame (iOS always, Android `DOCUMENT_START_SCRIPT`). `isolatedWorld`: injected scripts can run apart from page scripts (iOS only). |
| `sweep(keepSiteKeys: string[])` | `Promise<{ deferred: number }>` | Delete every site container whose id is not derived from a key in the list, plus the ephemeral container. Call it at app start before any view mounts. `deferred` counts deletions that must wait (a store in use, an Android profile loaded this session); they are retried on the next module start. |
| `wipeSite(siteKey: string)` | `Promise<{ deferred: boolean }>` | Delete one site's container now, or as soon as no view uses it. |
| `wipeAll()` | `Promise<void>` | Delete every site container, the ephemeral container and the default store's website data. |

### Container ids

`containerId(siteKey)` = the first 16 bytes of `SHA-256("mera-news-browser:v1:" + siteKey)`,
formatted as a UUID with the version nibble set to 5 and the variant bits set to RFC 4122. Both
platforms compute it the same way. The module never stores a site key. Lists of pending deletions
hold container ids only.

- iOS 17+: `WKWebsiteDataStore(forIdentifier: id)`. Ephemeral: `.nonPersistent()`.
- Android with `MULTI_PROFILE`: profile name `mnb-<id>`. Ephemeral: profile `mnb-tmp`, its cookies
  and storage cleared when the view is dropped, the profile deleted at the next module start.
- Neither: the default store. `siteContainers` is false and the host must not call this isolated.
  Ephemeral data is cleared per site where the platform allows it (iOS `fetchDataRecords` +
  `removeData`; Android `WebStorageCompat.deleteBrowsingDataForSite`).

### View `MeraBrowserView`

Props (all except `source` are read once at mount; remount the view to change them):

| Prop | Type | |
|---|---|---|
| `source` | `{ url: string }` | Loading a new value navigates. |
| `container` | `{ kind: 'site', siteKey: string } \| { kind: 'ephemeral' }` | |
| `translateScript` | `string \| null` | Injected at document start, main frame only, isolated world where available. Channel `page`. |
| `consentScript` | `string \| null` | Injected at document start, every frame where available, page world. Channel `consent`. |
| `handoffHosts` | `string[]` | Hosts (exact or `*.` suffix) whose navigations are cancelled and sent to `onExternalUrl`. |

Events:

| Event | Payload |
|---|---|
| `onNavigation` | `{ url, title, loading, progress, canGoBack, canGoForward }` |
| `onMessage` | `{ channel: 'page' \| 'consent', data: string, origin: string, isMainFrame: boolean, replyId: string }` |
| `onExternalUrl` | `{ url, reason: 'scheme' \| 'handoff' \| 'download' }` |
| `onPopupBlocked` | `{ url }` |
| `onLoadError` | `{ url, code: number, description: string }` |

View functions (called through the ref): `goBack()`, `goForward()`, `reload()`, `stopLoading()`,
`reply(replyId: string, data: string)`, `evaluateInPage(js: string)` (main frame, the world the
translate script runs in).

`origin` and `isMainFrame` come from the platform, never from the page. `channel` comes from which
handler received the message (iOS: two handlers, `meraPage` in the isolated world and
`meraConsent` in the page world; Android: one `addWebMessageListener` named `meraBridge`, and the
page shim puts the channel in the message, so on Android the TypeScript layer accepts `page`
messages only from the main frame at the top document's origin).

### Page side of the channel

Native injects a tiny shim before each script, so injected code only ever calls:

```js
__meraPost(channel, data /* JSON-serialisable */) // -> Promise<reply data | null>
```

The shim wraps each message as `{ seq, channel, data }`. The host answers with
`reply(replyId, JSON.stringify({ seq, data }))`. iOS delivers it through the
`WKScriptMessageHandlerWithReply` reply handler; Android through the frame's
`JavaScriptReplyProxy`, and the shim matches `seq`. A message gets at most one reply. Pending
replies older than 60 seconds are dropped by native.

### Popups and navigation

- A new window opened by a user gesture opens a child web view in a sheet with the same
  configuration, so `window.opener` works (payment and sign-in popups). Any other new window is
  blocked and reported with `onPopupBlocked`.
- A navigation to a scheme other than `http`/`https`/`about`/`blob`/`data` is cancelled and sent to
  `onExternalUrl` with reason `scheme`. Android `intent:` URLs are parsed with `Intent.parseUri`,
  `CATEGORY_BROWSABLE` added and the component cleared; if nothing handles them the
  `browser_fallback_url` loads instead.
- Downloads are not handled in the view: their URL goes to `onExternalUrl` with reason `download`.

## TypeScript layer

- `src/bridge.ts` parses and validates every `onMessage` payload: known channel, current `docId`,
  at most 40 items per batch, 2000 characters per item, 5000 nodes per document, a rate cap.
  Anything else is dropped.
- `src/translate/page-translator.ts` runs one document at a time (`docId`). The walker's first
  message describes the page (declared language, a text sample). The host's `resolveSource`
  decides the source language; then batches go to the host's `translate()` and the results back to
  the walker. Results for an old `docId` are ignored. A target change drops the document and the host calls
  `window.__meraTranslate.reload()`, which restores the originals and sends a new `page` message.
- `src/consent/host.ts` answers autoconsent's `init` with its config and the rules that match the
  frame's URL. Autoconsent runs with `isMainWorld: true` on both platforms, so it never asks the
  host to evaluate code. In accept mode, rules that hide a banner are dropped, so acceptance always
  goes through the site's own button.

## What a page can do with the channel

A page can see the consent channel (it runs in the page world) and, on Android, both channels. The
worst a forged message can do is ask for text to be translated or report a fake consent result.
No message reaches anything else.
