/** @jest-environment jsdom */
// Copyright Mera Labs B.V. SPDX-License-Identifier: AGPL-3.0-only
import { buildDenyScript } from '../../src/deny-script';

const run = (s: string | null) => (0, eval)(s as string);

test('without the prop the script does not touch globalPrivacyControl', () => {
  run(buildDenyScript());
  run(buildDenyScript(false));
  expect((navigator as any).globalPrivacyControl).toBeUndefined();
});

test('with the prop navigator.globalPrivacyControl is true and not enumerable', () => {
  run(buildDenyScript(true));
  expect((navigator as any).globalPrivacyControl).toBe(true);
  expect(Object.keys(navigator)).not.toContain('globalPrivacyControl');
  expect(Object.keys(Navigator.prototype)).not.toContain('globalPrivacyControl');
});

test('permissions off leaves the permission APIs alone and GPC independent', () => {
  expect(buildDenyScript(false, false)).toBeNull();
  const gpc = buildDenyScript(true, false)!;
  expect(gpc).toContain('globalPrivacyControl');
  expect(gpc).not.toBe(buildDenyScript(true, true));
  expect(buildDenyScript(true, true)!.length).toBeGreaterThan(gpc.length);
  expect(buildDenyScript(false, true)).toBe(buildDenyScript());
});
