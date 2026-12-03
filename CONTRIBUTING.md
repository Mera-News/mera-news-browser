# Contributing

Thanks for helping. Open an issue first for anything bigger than a small fix, so we can agree on the shape before you write it. Pull requests go to `main`.

## Setup

Node 22 or newer.

```sh
npm install
```

Run the example app from `example/`: `npm install`, then `npx expo run:ios` on a simulator or `npx expo run:android` on an emulator. You need Xcode for iOS and Android Studio for Android.

## Layout

- `src/`: the TypeScript layer. `BrowserView.tsx`, `bridge.ts` (message validation), `translate/` (translation host), `consent/` (cookie banner host), `injected/` (the scripts that run in pages).
- `ios/`, `android/`: the native view and module.
- `scripts/build-injected.mjs`: bundles the injected scripts into `src/injected/generated.ts`.
- `docs/ARCHITECTURE.md`: the native contract. Names there are exact.
- `test/`: jest tests.

## Checks

Run all three before you open a pull request:

```sh
npm run typecheck
npm test
npm run build:injected   # commit the changed src/injected/generated.ts
```

CI fails if `generated.ts` is out of date.

Native changes cannot be unit tested. Run the example app on both platforms and try the feature by hand.

Cookie banner rules come from [autoconsent](https://github.com/duckduckgo/autoconsent). Send rule fixes there, not here.

## Style

Smallest code that works. Comment only why, not what. No new option without a user who needs it. Every new source file (`.ts`, `.tsx`, `.js`, `.mjs`, `.swift`, `.kt`, `.gradle`) starts with:

```
// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
```

## Licence of contributions

Contributions are accepted under MPL-2.0, the licence of the project. Sign off each commit to certify the [Developer Certificate of Origin](https://developercertificate.org/):

```sh
git commit -s
```

## Releases

1. Bump `version` in `package.json` and in `ios/MeraBrowser.podspec`.
2. Move the entries in `CHANGELOG.md` under the new version and date.
3. Commit, tag `vX.Y.Z`, push the tag.
4. `npm publish`.
