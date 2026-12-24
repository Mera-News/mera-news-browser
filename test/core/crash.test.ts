// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
declare const __dirname: string;
const { readFileSync } = require('fs');

jest.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null, requireNativeViewManager: () => null }));
import { isCrash } from '../../src/native';

const read = (p: string): string => readFileSync(`${__dirname}/../../${p}`, 'utf8');

test('a page given up after crashing is told apart from a page that did not load', () => {
  // The texts native sends, read from its source so they cannot drift from isCrash.
  const swift = read('ios/MeraBrowserView.swift').match(/"code": 0, "description": "([^"]+)"/)![1];
  const kotlin = read('android/src/main/java/news/mera/browser/MeraBrowserView.kt').match(/"code" to -1, "description" to "([^"]+)"/)![1];
  expect(isCrash({ code: 0, description: swift })).toBe(true);
  expect(isCrash({ code: -1, description: kotlin })).toBe(true);
  expect(isCrash({ code: -1, description: 'net::ERR_UNKNOWN' })).toBe(false);
  expect(isCrash({ code: -1009, description: 'The Internet connection appears to be offline.' })).toBe(false);
});
