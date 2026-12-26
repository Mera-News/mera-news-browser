# Changelog

## 0.1.0 (unreleased)

- Text that was in the page but hidden, and shown by a tap (a "Continue reading" button), is now translated.
- An article cut into separate cards, its standfirst, and a body with no paragraph tags are now marked `article` where the page's own metadata (JSON-LD, description) holds the same text. Everything marked `article` before still is.
- `refining` ends when the text on screen is final, and always ends: second passes no longer wait for the whole page's first pass, a call the page stopped waiting for starts nothing, and the state lasts at most 120 seconds. New option `onStalled` reports a stage that hit its limit, with counts only.
- `translate()` and `refine()` calls are given up after 55 seconds.
- A page whose `resolveSource` took more than a minute is translated when the answer comes, with no reload.
- `onLoadError` payload gains `crashed`.
- Closing the view ends its translation time limits, so `onStalled` is never called for a view that is gone.
- Drafts whose second pass was out when translation was turned off get it once translation is on again.
- Page translation tells your translator what each text is: `translate()` gains a fourth argument, `roles` (`article`, `headline` or `other`), so the article and headlines can go to a different engine from menus and footers. Translators that ignore it keep working.
- Optional `refine()` second pass: return `{ draft }` from `translate()` to show a draft now and replace it once every text has its first result. New state `refining`; new option `cacheTag`; new ref method `retryUntranslated(roles)`.
- Page translation reads text in open shadow roots, with the same skip rules as the rest of the page.
- `onTranslationState` reports `translating` from the first batch, not from approval: a page with no text to translate no longer stays on `translating`. Re-enabling a page that was translated reports `done`.
- DPG Media's privacy gate is handled again in both cookie modes (a local rule replaces the stale bundled one), and its redirect back to the publisher after a reject is no longer taken for a consent-or-pay wall.
- A reject that sends the page away at once ("consent or pay" banners) no longer loops: the view goes back to the page, stops handling banners for the rest of its life and reports `onConsent` with the new `result: 'wall'`.

- Safety defaults, on unless turned off with `protections`: location, camera and microphone are denied (native requests and the `geolocation`, `permissions.query` and `getUserMedia` page APIs); dialogs asked within 1 s of the previous one's dismissal chain, and after 3 the rest are cancelled unseen; popups show their real host; a crash reloads at most twice per minute per host; page-made top-level `data:` navigations are stopped; on iOS `http://` pages try `https://` first. Ads, ad measurement and tapped popups are not blocked.
- New prop `protections` turns off the permission block, the iOS motion block, the dialog cap and the iOS HTTPS upgrade; every field defaults to on and is read when the view is built.
- New prop `globalPrivacyControl` sets `navigator.globalPrivacyControl`. No `Sec-GPC` header is sent.
- `onExternalUrl` payload gains `userGesture`. Treat `undefined` (older native binary) as `false`.
- `translation.target` can change while the view is mounted: the page is restored and translated again into the new target, with no reload or remount. Late results for the old target are dropped.
- `onTranslationState` payload gains `target` (always set) and `source` is now also reported when the state is `skipped`. Existing `state` values and the `source` field are unchanged, so handlers that read only `state` keep working.
- First version: `BrowserView` for iOS and Android, per-site containers, page translation through a translator you supply, cookie banner handling.
