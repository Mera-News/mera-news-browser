// Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
import { siteKeyOf } from '../../src/site-key';

test.each([
  ['https://news.bbc.co.uk/x', 'bbc.co.uk'],
  ['https://www.smh.com.au/', 'smh.com.au'],
  ['https://timesofindia.indiatimes.com/a', 'indiatimes.com'],
  ['http://192.168.1.1:8080/', '192.168.1.1'],
  ['http://localhost:3000/', 'localhost'],
])('%s -> %s', (url, key) => expect(siteKeyOf(url)).toBe(key));
