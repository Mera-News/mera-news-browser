# Changelog

## 0.1.0 (unreleased)

- `translation.target` can change while the view is mounted: the page is restored and translated again into the new target, with no reload or remount. Late results for the old target are dropped.
- `onTranslationState` payload gains `target` (always set) and `source` is now also reported when the state is `skipped`. Existing `state` values and the `source` field are unchanged, so handlers that read only `state` keep working.
- First version: `BrowserView` for iOS and Android, per-site containers, page translation through a translator you supply, cookie banner handling.
