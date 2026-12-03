# Security

Report a vulnerability privately to security@mera.news. Please do not open a public issue for it.

Include the platform and version, what you did and what happened. A small reproduction helps.

## What counts

- A page getting past the message channel checks in `src/bridge.ts`: acting as the host, reaching a reply meant for another frame or document, or running native code.
- A container leak: one site reading another site's cookies or storage, or data surviving `wipeSite`, `wipeAll` or `sweep`.
- A page launching another app or opening a window it should not be allowed to.

## What does not

- Tracking that containers are not meant to stop (fingerprinting, IP address, requests inside a page).
- Cookie banners that are not handled. Those are rule gaps in autoconsent.
- Vulnerabilities in the platform web view itself.

## What to expect

We will read your report and reply. We cannot promise a fix date. We will tell you when it is fixed and credit you if you want that.
