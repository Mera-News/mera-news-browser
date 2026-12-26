# Architecture

mera-news-browser is an Expo module. One native view wraps `WKWebView` on iOS and
`android.webkit.WebView` on Android. Everything a feature needs beyond the native primitives lives
in TypeScript (`src/`) and in three scripts injected into pages (`src/injected/`).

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
| `denyScript` | `string \| null` | Set by `BrowserView` unless `protections.permissions` is false and `globalPrivacyControl` is off; read when the view is built (a change applies to the next view; remount to apply at once). Injected at document start, every frame, page world (iOS `.page`, `forMainFrameOnly` false; Android `addDocumentStartJavaScript("*")`, else main frame at `onPageStarted`). See "Safety defaults". |
| `handoffHosts` | `string[]` | Hosts (exact or `*.` suffix) whose navigations are cancelled and sent to `onExternalUrl`. |

Events:

| Event | Payload |
|---|---|
| `onNavigation` | `{ url, title, loading, progress, canGoBack, canGoForward }` |
| `onMessage` | `{ channel: 'page' \| 'consent', data: string, origin: string, isMainFrame: boolean, replyId: string }` |
| `onExternalUrl` | `{ url, reason: 'scheme' \| 'handoff' \| 'download', userGesture: boolean }` |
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

### Permissions

Location, camera and microphone are denied by default, in the main view and in popups. `protections.permissions: false` turns this off (see below).

- iOS: `webView(_:requestMediaCapturePermissionFor:initiatedByFrame:type:decisionHandler:)` answers `.deny`
  (iOS 15+). Device orientation and motion are denied as well (see the table below).
- Android: `onGeolocationPermissionsShowPrompt` invokes the callback with `false`, `onPermissionRequest`
  calls `deny()`, and `setGeolocationEnabled(false)` is set on every WebView.
- Both: WebKit has no public geolocation hook, so `denyScript` (`src/injected/deny-permissions.ts`) makes
  `navigator.geolocation.getCurrentPosition` and `watchPosition` call the error callback asynchronously with
  code 1 (`PERMISSION_DENIED`), `permissions.query` for `geolocation`, `camera` and `microphone` resolve
  `denied`, and `getUserMedia` reject with `NotAllowedError`. It is independent of translation and consent. On
  Android it is a document-start script in all frames, or runs at `onPageStarted` in the main frame where
  `DOCUMENT_START_SCRIPT` is missing.

`userGesture` is true only for a real tap. iOS: a touch that ended without moving within the last 3 s and was not used yet (the stamp is taken at touch end and cleared once consumed). Android: `WebResourceRequest.hasGesture()` in `shouldOverrideUrlLoading`; for the `DownloadListener`, the module's own tap stamp (touch up without move within 3 s, consumed once). An older binary omits the field: hosts treat `undefined` as `false`.

`BrowserView` has one more JS-only prop, `globalPrivacyControl` (default `false`, read when the view is built; a change applies to the next view, so remount to apply it at once). When `true`, `denyScript` also defines a non-enumerable getter on `Navigator.prototype` that returns `true`. No `Sec-GPC` header: WebViews cannot add headers to subresources.

`BrowserView` also takes `protections?: { permissions?, motionSensors?, dialogLimit?, httpsUpgrade? }`, each missing field on, read when the view is built. It is sent to native as a `protections` prop (map of the four booleans). `permissions` off: `denyScript` omits the permission parts (the GPC part is independent), iOS answers media capture with `.prompt`, Android stops denying geolocation and permission requests (the WebView default applies) and enables geolocation. `motionSensors` off: iOS answers motion requests with `.prompt` (Android: none). `dialogLimit` off: the chain cap is skipped. `httpsUpgrade` off: iOS does not upgrade `http://` (Android: none). Popup address, crash cap and `data:` block ignore it.

### Safety defaults (native, main view and popups)

| | iOS | Android |
|---|---|---|
| Permissions | `requestMediaCapturePermissionFor` and `requestDeviceOrientationAndMotionPermissionFor` answer `.deny` | `setGeolocationEnabled(false)`; geolocation prompt `invoke(origin, false, false)`; `onPermissionRequest` `deny()`. Sensors left alone (ad-fraud checks read them) |
| Dialog loops | Chain rule: a dialog asked within 1 s of the previous one's dismissal extends the chain; after 3 the rest of that navigation complete as cancel unseen and stay capped however long the page waits; only reader navigation resets. Never silenced by origin | Same rule in `onJsAlert`/`onJsConfirm`/`onJsPrompt`; under the cap the module shows its own `AlertDialog` (so dismissal time is known). `onJsBeforeUnload` calls `confirm()` |
| Popup address | `PopupController` observes the web view URL; title is its host (the opener's host for about:blank, srcdoc; a blob shows its own origin's host), page title at most a subtitle | Popup dialog has a host label updated in `doUpdateVisitedHistory` (opener's host for about:blank, srcdoc; a blob shows its own origin's host) |
| Crash reload | Max 2 automatic reloads per host per 60 s, then the error path (`onLoadError`, fired only once the cap is reached) | Same, reloading the crashed page's current URL, not `initialUrl` |
| Top-level `data:` | Page-initiated main-frame navigation to `data:` is cancelled in `decidePolicyFor` | Cancelled in `shouldOverrideUrlLoading` for the main frame. Iframes, images, downloads unaffected |
| HTTPS upgrade | Main-frame `http://` is retried as `https://`; on a TLS or connection error the `http://` URL loads once and the host is remembered for the session, also after an https-to-http redirect. Back/forward and reload are skipped. Subresources and iframes untouched. Main view only, and only a top-level target (a new-window action and popups are not upgraded) | Not implemented |
| Engine-provided (documented, not built) | `fraudulentWebsiteWarningEnabled` (default on), popups without a tap blocked, third-party cookie rules | Safe Browsing interstitial (`onSafeBrowsingHit` is not overridden), popups without a tap blocked, third-party cookie rules |

Not blocked on purpose: ads, ad measurement, popups opened by a tap.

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
  at most 40 items per batch or refine, 2000 characters per item, 5000 nodes per document, a known
  `role`, a refine's `left` count, a rate cap.
  Anything else is dropped.
- `src/translate/page-translator.ts` runs one document at a time (`docId`). The walker's first
  message describes the page (declared language, a text sample). The host's `resolveSource`
  decides the source language; then batches go to the host's `translate()` and the results back to
  the walker. Results for an old `docId` are ignored. A target change drops the document and the host calls
  `window.__meraTranslate.reload()`, which restores the originals and sends a new `page` message.
  An approved page reports `detecting` with its source; `translating` waits for the first batch,
  so a page whose walker finds no text never sticks on it.
- Every text node carries a `role` (`article`, `headline`, `other`), decided in the walker from the
  live page with no clone and no layout. The article root, in order: `[itemprop=articleBody]`, the
  `<article>` with the most paragraph text, the parent that collects the most text from paragraphs
  of 80+ characters. A root needs 250 characters of paragraphs when the page says it is an article
  (JSON-LD or microdata `*Article`/`BlogPosting`, `og:type=article`, not the bare root path, no
  address in the query); otherwise 500 characters in 3+ paragraphs with links under half the text.
  Roots inside a footer or under a fixed or modal box never count. Inside the root, asides,
  navigation, footers, forms and `related|share|newsletter|promo|teaser` classes are `other`. The
  title is the h1 in the root, else the last h1 before it, else (no root) the h1 that starts
  `og:title`; never one in `header`/`nav` or one linking to `/`. `headline` is a link of 25 to 200
  characters in a heading, list item, `<article>` or teaser card, outside navigation, only on a page
  with no article signal. While a signalled article has no root yet, the walker classifies again on
  each mutation flush; once found, nodes whose role changed are sent again with their original text.
  A new document (including a `pushState` route) starts classification afresh.
- Text the root misses (an article cut into cards, a standfirst, a body with no `<p>`, a title in a
  header) is `article` only when the page's own metadata holds its whole paragraph word for word,
  compared by letters and digits: `headline`, `description` and `articleBody` of the JSON-LD article,
  `description` and `og:description`. Paragraphs under 30 letters are not looked up, except an h1 equal
  to one of them. Only on a page with an article signal. A page without that metadata keeps the roles
  above: position, tag or class names never add text, since comments and account lines share them.
- Second passes: a batch reply item may carry `refine: true` (the host returned a `{ draft }`). The
  walker sends `refine` messages (same item shape, plus `left`, the nodes on screen that still wait
  after this message) beside its batches, one of each kind at a time: a live page adds text for as
  long as it is open, so its first pass may never finish. A refine with `left: 0`, possibly with no
  items, ends `refining` for the rest of the document. It is also sent when a batch got no reply,
  since the host may have counted drafts the page never saw.
- Limits: native answers a page message with null after 60 s, so a host call is given up after 55 s
  and counts as failed, and `refining` ends after 120 s (one first pass and one second pass) whatever
  the page does. Both count seconds in which the app ran. `onStalled` reports either, once a document.
  `resolveSource` has no limit: an answer later than that is kept and the page is told to ask again.
- Second passes, on the page: a reply is dropped for a node whose text changed while it was out.
  A refined result is written over the draft (a 120 ms Web Animations opacity fade on the parent
  when on screen and Reduce Motion is off). `__meraTranslate.retry(roles)`, from
  `retryUntranslated`, re-queues untranslated nodes of those roles. Cache keys are
  `cacheTag|kind|role|source|target|text`, kind `f` (final), `d` (draft), `r` (refined; role-free).
- The walker enters open shadow roots (banners and widgets draw there) and observes each one it
  finds; the ancestor skip check climbs from a shadow root to its host.
- Text already in the page that a tap reveals adds no node, so 500 ms after a click (at most one
  pass per 500 ms) the walker reads the body again for text nodes it does not hold yet. In the article
  root these are `article` only in a `<p>` whose tags and classes up to the root, at least one class
  among them, are those of a paragraph already read as `article`; the metadata rule applies too.
- `src/consent/host.ts` answers autoconsent's `init` with its config and the rules that match the
  frame's URL. Autoconsent runs with `isMainWorld: true` on both platforms, so it never asks the
  host to evaluate code. In accept mode, rules that hide a banner are dropped, so acceptance always
  goes through the site's own button. A local rule replaces a stale bundled one of the same name
  (`dpgmedia-nl`: the gate's shadow host now has a random 16-consonant id).
- `src/consent/wall.ts` watches for a "consent or pay" wall: a reject followed within 2 s by the top
  page leaving that document (origin and path) for another page of the same site (`siteKeyOf`). A
  cross-site move after a reject is a consent page sending the reader back to the publisher. The view then stops the consent host (later `init`
  messages get no reply, so autoconsent stays idle), stops the load, `location.replace`s back to the
  page and reports `result: 'wall'`. Once per view. A forged reject result can at most make a page
  reload itself once with banner handling off.

## What a page can do with the channel

A page can see the consent channel (it runs in the page world) and, on Android, both channels. The
worst a forged message can do is ask for text to be translated or report a fake consent result.
No message reaches anything else.
