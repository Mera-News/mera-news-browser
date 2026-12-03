// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
import { siteKeyOf } from '../../src/site-key';

test.each([
  ['https://news.bbc.co.uk/x', 'bbc.co.uk'],
  ['https://www.smh.com.au/', 'smh.com.au'],
  ['https://timesofindia.indiatimes.com/a', 'indiatimes.com'],
  ['http://192.168.1.1:8080/', '192.168.1.1'],
  ['http://localhost:3000/', 'localhost'],
])('%s -> %s', (url, key) => expect(siteKeyOf(url)).toBe(key));
