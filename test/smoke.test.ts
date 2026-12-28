// Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
import type { CookieMode } from '../src/types';

test('jest runs TypeScript', () => {
  const mode: CookieMode = 'reject';
  expect(mode).toBe('reject');
});
