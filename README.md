# mera-news-browser

An in-app browser for React Native (Expo modules) with per-site containers, on-device page translation through a translator you supply, and cookie banner handling. One native view wraps `WKWebView` on iOS and `WebView` on Android.

It was built for, and is used by, the Mera News app.

## What it does not do

- Containers keep each site's cookies and storage apart. They do not stop all tracking: fingerprinting, IP address and cross-site requests inside a page are untouched.
- It ships no translation engine and sends nothing anywhere itself. Translation runs through the `translate()` function you pass in.
- Cookie banner handling follows the site's own buttons. A banner it does not recognise is left alone.

## Platform support

| Feature | Needs | Without it |
|---|---|---|
| Per-site containers | iOS 17+, or Android WebView with `MULTI_PROFILE` | All sites share the default store. `capabilities().siteContainers` is `false`. Ephemeral data is cleared per site where the platform allows it. |
| Scripts at document start in every frame | iOS (always), or Android WebView with `DOCUMENT_START_SCRIPT` | On Android the scripts are injected when the page starts loading, so banners and text can show before they run, and banners inside iframes are not handled. |
| Scripts apart from page scripts | iOS only | On Android the injected scripts share the page world. |

Below iOS 17 the view still works, with no containers. The pod targets iOS 15.1 and up. `capabilities()` tells you what the device supports.

## Install

Expo:

```sh
npx expo install mera-news-browser
npx expo prebuild
```

Run a development build. Expo Go cannot load the native module.

Bare React Native:

```sh
npx install-expo-modules
npm install mera-news-browser
cd ios && pod install
```

Peer dependencies: `expo >= 58`, `react >= 19`, `react-native >= 0.88`.

## Quick start

```tsx
import { Linking } from 'react-native';
import { BrowserView, siteKeyOf, sweep } from 'mera-news-browser';

// At app start, before any view mounts: drop containers for sites you no longer keep.
sweep(['example.com']);

export function Reader({ url }: { url: string }) {
  return (
    <BrowserView
      initialUrl={url}
      container={{ kind: 'site', key: siteKeyOf(url) }}
      consent="reject"
      handoffHosts={['accounts.google.com']}
      onExternalUrl={(e) => Linking.openURL(e.url)}
    />
  );
}
```

## API

### `<BrowserView />`

Props are read when the view mounts. Changing `container`, `consent`, or whether `translation` is set remounts the view. Other callbacks and `translation` fields are read live. Changing `translation.target` or `translation.enabled` while mounted does not reload the page or remount the view (see Switching language).

| Prop | Type | |
|---|---|---|
| `initialUrl` | `string` | First page to load. |
| `container` | `Container` | Where cookies and storage live. |
| `consent` | `CookieMode` | Cookie banner handling. |
| `translation` | `TranslationOptions` | Optional. Without it nothing is injected for translation. |
| `handoffHosts` | `string[]` | Hosts (exact, or `*.example.com`) whose navigations are cancelled and sent to `onExternalUrl` with reason `handoff`. |
| `globalPrivacyControl` | `boolean` | Default `false`. When `true`, pages see `navigator.globalPrivacyControl === true`. No `Sec-GPC` header is sent: web views cannot add headers to subresource requests. |
| `protections` | `{ permissions?, motionSensors?, dialogLimit?, httpsUpgrade? }` | Every field defaults to `true` (on). See Safety defaults. |
| `onNavigation` | `(e: { url, title, loading, progress, canGoBack, canGoForward }) => void` | |
| `onExternalUrl` | `(e: { url, reason: 'scheme' \| 'handoff' \| 'download', userGesture }) => void` | A non-web scheme, a handed-off host or a download. Open it yourself. `userGesture` is true only when a real tap caused it. A host on an older native binary gets `undefined`: treat that as `false`. |
| `onPopupBlocked` | `(e: { url }) => void` | A new window with no user gesture. |
| `onLoadError` | `(e: { url, code, description, crashed }) => void` | `crashed` is `true` when the page's process kept dying and the view stopped reloading it. |
| `onConsent` | `(e: ConsentEvent) => void` | |
| `onTranslationState` | `(e: TranslationStateEvent) => void` | `{ state, source?, target }`: `source` is the page's resolved language once known (also when `state` is `skipped`, for a page already in the target), `target` is the language the state applies to. `translating` starts with the first batch, so a page with no text to translate stays at `detecting` (with its `source`). |

A new window opened by a tap opens in a sheet with the same configuration, so sign-in and payment popups work.

Ref methods (`BrowserViewHandle`): `goBack()`, `goForward()`, `reload()`, `stop()`, `setTranslationEnabled(enabled: boolean)`, `retryUntranslated(roles: TextRole[])`. Turning translation off restores the original text without a reload. `retryUntranslated` sends again the texts of those roles that have no translation yet, for example once a model your `translate()` needed has finished downloading.

The view renders nothing when the native module is missing.

### Functions

- `capabilities()` returns `{ siteContainers, allFramesAtStart, isolatedWorld }`. All `false` when the native module is missing.
- `sweep(keepSiteKeys: string[])` deletes every site container whose key is not in the list, plus the ephemeral one. Resolves `{ deferred }`: deletions that must wait because the store is in use. They are retried at the next start.
- `wipeSite(key: string)` deletes one site's container now, or as soon as no view uses it. Resolves `{ deferred: boolean }`.
- `wipeAll()` deletes every site container, the ephemeral container and the default store's website data.
- `siteKeyOf(url: string)` returns the registrable domain (via tldts), or the hostname for IP addresses and `localhost`.
- `isBrowserAvailable()` is `false` when the native module is missing.

### Types

```ts
type CookieMode = 'off' | 'reject' | 'accept';
type Container = { kind: 'site'; key: string } | { kind: 'ephemeral' };
type TranslationState = 'off' | 'detecting' | 'skipped' | 'translating' | 'refining' | 'done' | 'error';
interface TranslationStateEvent { state: TranslationState; source?: string; target: string }
interface PageInfo { url: string; declaredLanguage: string | null; sample: string; sourceHint?: string }
type TextRole = 'article' | 'headline' | 'other';
interface Draft { draft: string }
interface TranslationOptions {
  target: string; enabled: boolean; sourceHint?: string; cacheTag?: string;
  resolveSource(page: PageInfo): Promise<string | null>;
  translate(texts: string[], source: string, target: string, roles: TextRole[]): Promise<(string | Draft | null)[]>;
  refine?(texts: string[], source: string, target: string, roles: TextRole[]): Promise<(string | null)[]>;
  onCached?(): void;
  onStalled?(e: StallEvent): void;
}
interface StallEvent { stage: 'translating' | 'refining'; ms: number; batches: number; refines: number; shown: number; drafts: number }
interface ConsentEvent { action: 'optOut' | 'optIn'; cmp: string; result: 'done' | 'failed' | 'wall' }
```

## Switching language

A toolbar chip can switch the page between its original and any target, as often as the reader likes, with no reload and no remount:

- Original: set `translation.enabled` to `false` (or call `setTranslationEnabled(false)`). The page text goes back and the state is `off`.
- A language: set `translation.target` to it (and `enabled` to `true`). The package restores the original text, asks `resolveSource` again and translates the current document into the new target. Anything still in flight for the old target is dropped. Switching back to an earlier target is served from the in-memory cache (keyed by source, target and text), so `translate()` is not called again for texts it already did.
- Show state from `onTranslationState`: `source` is what the page is in ("page is Nederlands"), `target` is what the state applies to ("shown in हिन्दी" when `state` is `done` and `target` is `hi`).

If the target needs a download first, wait: pass the new `target` only once your `translate()` can serve it. If `translate()` throws, the page stays original and the state is `error`; if `resolveSource` returns `null` or the page is already in the target, the state is `skipped`. If `translate()` returns `null` for every text, the page stays original and the state is `done`.

## Writing a translator

You supply two functions.

- `resolveSource(page)` returns the page's language code, or `null` to leave the page alone. `page.sample` is up to 2000 characters of the visible text the page would translate and `page.declaredLanguage` is the `lang` attribute. If the result is the same language as `target`, nothing is translated. It may wait as long as it needs, for a model download for example: if the page stopped waiting meanwhile, the package makes it ask again and uses the answer you gave.
- `translate(texts, source, target, roles)` returns one result per input, in the same order. Return `null` for a text to keep the original. It is called for one batch at a time, up to 40 texts of up to 2000 characters each, on-screen text first, then the article and headlines. A thrown error puts the state at `error` and keeps the original text. Results are cached by role and text (and `cacheTag`, if you set one), so repeated strings are translated once.
- `roles[i]` says what the text is: `article` (the article's title or body), `headline` (a headline link on a page with no article, such as a home or section page) or `other` (menus, footers, buttons, related links, banners). The package finds the article from schema.org `Article` types in JSON-LD or microdata, `og:type`, `itemprop="articleBody"`, `<article>` and the densest block of paragraphs. A wrong guess only changes the role; what may be sent is decided by the same rules for every role. Use roles to send different text to different engines.
- Optional `refine(texts, source, target, roles)`: return `{ draft }` from `translate()` for a text you want to improve later. The draft is shown at once, then drafts go to `refine()` with their original text, on-screen first, one call at a time beside the first pass. A string replaces the draft (with a short fade when it is on screen and Reduce Motion is off), `null` or a thrown error keeps it. The state is `refining` until the drafts on screen have had their second pass, then `done`; the rest of the page, and text it adds later, is refined without going back to `refining`. Refined results are cached, so a page seen again shows them straight away; optional `onCached()` tells you when article text of the page came from that cache, with no call to `translate()`. Without `refine`, a draft is simply the result. With no first pass for a text, return the original itself as its draft: it still goes to `refine()`, it is never cached, and a page that shows only such drafts and gets nothing from `refine()` ends at `error`, not `done`.
- Time limits: a `translate()` or `refine()` call that has not answered in 55 seconds is given up, because the page stops waiting at 60. An unanswered `translate()` on a page that shows nothing yet puts the state at `error`; otherwise the page keeps what it shows. `refining` never lasts more than 120 seconds: then the drafts stay and the state is `done` (`error` when nothing was translated). Time while the app is suspended does not count. Optional `onStalled(e)` hears about it, at most once per page. The event holds counts and a duration, never the page's address or text.

Apple Translation, through a native module you write or install that exposes it:

```ts
import { AppleTranslate } from './apple-translate'; // your module

translation={{
  target: 'en', enabled: true,
  resolveSource: async (p) => (await AppleTranslate.detect(p.sample)) ?? p.declaredLanguage,
  translate: (texts, from, to) => AppleTranslate.translateBatch(texts, from, to), // string[] -> (string | null)[]
}}
```

ML Kit, with `@react-native-ml-kit/translate-text` or similar and a language identification module:

```ts
translation={{
  target: 'en', enabled: true,
  resolveSource: async (p) => (await identify(p.sample)) ?? p.declaredLanguage,
  translate: (texts, from, to) =>
    Promise.all(texts.map((t) => TranslateText.translate({ text: t, sourceLanguage: from, targetLanguage: to }).catch(() => null))),
}}
```

These are sketches. The package does not depend on either library.

## Cookie banners

- `off`: nothing is injected.
- `reject`: runs the rules from [autoconsent](https://github.com/duckduckgo/autoconsent) that decline or minimise consent. Rules that only hide a banner are dropped.
- `accept`: runs rules that click the site's own accept button. Rules that only hide a banner are dropped.

`onConsent` reports each banner it handled once per page, with the banner vendor's name in `cmp`.

Some sites answer a reject by sending the reader to a subscribe or sign-in page ("consent or pay"), whose own banner would be rejected again, in a loop. When the top page leaves its document for another page of the same site within 2 s of a reject, the view stops handling banners for the rest of its life, returns to the page the reject was made on, and reports `result: 'wall'`. The banner is then left to the reader. A consent page on its own domain that sends the reader back to the publisher after a reject (DPG Media's privacy gate) is not a wall.

Accepting cookies for a user can have legal consequences in your market. Check your own position before you ship `accept`.

Rules come from autoconsent. A banner that is not handled is a rule problem for that project. Until a fix lands there, `src/consent/host.ts` carries its own replacement for a rule that went stale (DPG Media's privacy gate, which now uses a random host id).

## Containers

Each container has an id: the first 16 bytes of `SHA-256("mera-news-browser:v1:" + key)`, formatted as a UUID. The module never stores your key, only the id.

- iOS 17+: one `WKWebsiteDataStore` per id. Ephemeral uses a non-persistent store.
- Android with `MULTI_PROFILE`: one WebView profile per id. The ephemeral profile is emptied when the view goes away and deleted at the next start.
- Otherwise the default store is shared.

Call `sweep()` at app start, before any view mounts, with the site keys you still want. Call `wipeSite()` when the user clears one site and `wipeAll()` for everything. Android cannot delete a profile loaded in the current process, so `deferred` results are finished at the next start.

## Security model

The page can talk to the host over a message channel. Native reports the sender's origin and whether it is the main frame, never the page. TypeScript checks every message before acting:

- It must be valid JSON of a known shape on a known channel.
- Page messages must carry the current document id, at most 40 items per batch, 2000 characters per item, 5000 items per document, and at most 100 messages a second per channel.
- On Android one listener serves every frame, so page messages are accepted only from the main frame at the top document's origin.
- Anything else is dropped. Every message gets one reply so native can free its slot.

A page can read the consent channel (it runs in the page world) and, on Android, both. The worst a forged message can do is ask for text to be translated or report a fake consent result. No message reaches anything else. A page opening a new window without a gesture is blocked, and a non-web scheme is cancelled and given to you. Android `intent:` links are opened only from the top document.

## Safety defaults

On by default, main view and popups alike, except the iOS HTTPS upgrade (main view only; popups are not upgraded). Four of them can be turned off with the `protections` prop: `permissions` (location, camera, microphone), `motionSensors` (iOS), `dialogLimit` and `httpsUpgrade` (iOS). Off means the engine's own behaviour, which may show the system prompt. Popup address, the crash-reload cap and the `data:` block have no switch.

`protections` is read when the view is built, like `globalPrivacyControl`: a change applies to the next view.

`globalPrivacyControl` is read when the view is built. A change applies to the next view; a host that needs it at once remounts the view, as it does for a cookie-mode change.

Blocked:

- Location, camera and microphone: every request is denied without a prompt, and the page APIs report "denied". iOS also denies device orientation and motion requests. Android leaves motion sensors alone, because ad-fraud checks read them.
- Dialog loops: a dialog asked within 1 second of the previous one's dismissal chains to it. After 3 in a chain, the rest of that navigation are cancelled without showing, and a cancelled one restarts the 1 second gap, so a slow reader never trips it. Once the chain is capped it stays capped, however long a page waits. Only the reader's own navigation resets the chain. Nothing is silenced by site. Android answers `beforeunload` with "leave", so a page cannot trap the reader. (WKWebView has no such dialog.)
- Popup address: a popup shows the real host of its current page as its title (the opener's host for `about:blank` and `srcdoc` pages; a `blob:` page shows the host of its own origin), so a page cannot dress up a popup as another site.
- Crash loops: after a web content process crash the page reloads at most 2 times per URL per 60 seconds, then the error is reported through `onLoadError` (only then, not on each crash). Android reloads the page that crashed, not `initialUrl`.
- Pages that navigate the top window to a `data:` URL are stopped. Both platforms cancel it (iOS in `decidePolicyFor`, Android in `shouldOverrideUrlLoading`). `data:` in iframes, images and downloads is untouched.
- iOS only: an `http://` main-frame navigation is tried as `https://` first. If that fails with a TLS or connection error, the `http://` page loads once, and the host is remembered as http-only for the session. Subresources and iframes are not touched. It skips back, forward and reload, and after a TLS or connection failure, or an https-to-http redirect, that host falls back to `http://` for the session. Android does not do this yet.
- Downloads and non-web schemes are not opened by the package, except Android `intent:` links opened by a tap, which it starts itself (BROWSABLE, component cleared). Everything else goes to `onExternalUrl`, with `userGesture` saying whether a tap caused them, so you can ignore ones a page started alone.

Provided by the platform engines, not built here: phishing and malware warnings (iOS fraudulent-website warning, Android Safe Browsing), blocking of popups with no tap, third-party cookie rules, and blocking of cross-origin iframes that navigate the top page without a tap.

Deliberately not blocked: ads, ad measurement and tapped popups. Nothing here filters content.

Opt-in: `globalPrivacyControl` sets `navigator.globalPrivacyControl`. The `Sec-GPC` request header is not sent, because web views cannot add headers to subresource requests.

## Privacy

Sites cannot use your location, camera or microphone. A reading browser has no use for them, so every request is denied without a prompt, and the web APIs (`navigator.geolocation`, `navigator.permissions.query`, `getUserMedia`) answer as if the user had said no. This is on by default and is turned off with `protections.permissions: false`, which removes the permission parts of the deny script and leaves the engine default.

The package itself sends nothing anywhere. The platform's own web view (WebKit on iOS, Chromium on Android) may check pages against its phishing and malware list, as it does in any browser; this package neither adds nor disables that check. Page text goes only to the `translate()` you supply. It never includes anything the reader typed or can edit: form fields (`input`, `textarea`, `select`, `option`, `datalist`, `output`), editable elements (`contenteditable` and their children, including ones that become editable later), `textbox`, `combobox`, `searchbox` and `spinbutton` roles, `translate="no"` and `.notranslate` blocks, code, and attribute values such as `placeholder`, `alt` or `title`. Text in open shadow roots follows the same rules; closed shadow roots are not read. The language-detection `sample` follows the same rules. Cookie rules are bundled with the package and run on the device. The package keeps no history and no logs.

## Example app

`example/` is an Expo app that shows all three features with a fake translator. Run it with `cd example && npm install && npx expo run:ios` (or `run:android`).

## FAQ

**Google sign-in does not work.** Google blocks sign-in inside web views. Put `accounts.google.com` in `handoffHosts` and open the URL in the system browser from `onExternalUrl`.

**Why not react-native-webview?** It has no per-site containers, no document-start scripts in every frame and no checked message channel. This package is smaller in scope: reading pages.

**Does it work in Expo Go?** No. It is a native module.

## Contributing

Issues and pull requests are welcome. See `CONTRIBUTING.md`. Report a security problem to contact@mera.news, not in a public issue.

Follow Mera News on [LinkedIn](https://www.linkedin.com/company/mera-labs-b-v/), [Instagram](https://www.instagram.com/mera_news_nl), [X](https://x.com/meranewsnl), [YouTube](https://www.youtube.com/@MeraLabsBV) and [Reddit](https://www.reddit.com/r/MeraNews/). It is made by [Abhijeet Chakraborty](https://www.linkedin.com/in/abhijeet1403/) in Amsterdam.

## Licence

Copyright Mera Labs B.V.

This code is open source under the GNU Affero General Public License v3.0 (AGPL-3.0-only). See `LICENSE`.

In short: you may run it, change it, share it and sell it. If you pass it on, changed or not, you
must offer the people who get it the source code under the same licence. If you change it and let
people use your version over a network, you must offer them its source code too. Running an unchanged
copy as a service does not require that. This summary is not the licence. The `LICENSE` file is.

`LICENSE-EXCEPTIONS.md` adds permissions for closed platform components.

The licence does not cover the Mera News and Mera Protocol names and logos. See `TRADEMARK.md`.
To use the code without sharing your own, see `COMMERCIAL.md`.
To contribute, see `CONTRIBUTING.md`.

It bundles `@duckduckgo/autoconsent` (MPL-2.0) and `tldts` (MIT), which keep their own licences, and `src/consent/dpg-rule.ts` is adapted from autoconsent and stays under MPL-2.0; see `NOTICE` and `THIRD_PARTY_LICENSES`.
