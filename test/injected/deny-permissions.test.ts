/** @jest-environment jsdom */
// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
let calls: string[];

beforeEach(() => {
  calls = [];
  const def = (o: any, k: string, v: any) => Object.defineProperty(o, k, { value: v, configurable: true, writable: true });
  class Geolocation {
    getCurrentPosition(ok: any) { calls.push('real-get'); ok({}); }
    watchPosition(ok: any) { calls.push('real-watch'); ok({}); return 9; }
    clearWatch() {}
  }
  def(navigator, 'geolocation', new Geolocation());
  def(navigator, 'permissions', { query: async (d: any) => ({ state: 'prompt', real: d.name }) });
  def(navigator, 'mediaDevices', { getUserMedia: async () => { calls.push('real-media'); return {}; } });
  jest.resetModules();
  require('../../src/injected/deny-permissions');
});

test('geolocation always errors with code 1 and never succeeds', async () => {
  const ok = jest.fn(), err = jest.fn(), err2 = jest.fn();
  navigator.geolocation.getCurrentPosition(ok, err);
  const id = navigator.geolocation.watchPosition(ok, err2);
  expect(err).not.toHaveBeenCalled(); // asynchronous
  await new Promise((r) => setTimeout(r, 0));
  expect(typeof id).toBe('number');
  for (const e of [err, err2]) {
    expect(e).toHaveBeenCalledTimes(1);
    expect(e.mock.calls[0][0]).toMatchObject({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
  }
  expect(ok).not.toHaveBeenCalled();
  expect(calls).toEqual([]);
  expect(() => navigator.geolocation.clearWatch(id)).not.toThrow();
  expect(() => navigator.geolocation.getCurrentPosition(ok)).not.toThrow();
});

test('permissions.query is denied for location, camera and microphone only', async () => {
  for (const name of ['geolocation', 'camera', 'microphone']) {
    expect(await navigator.permissions.query({ name } as any)).toMatchObject({ state: 'denied', onchange: null });
  }
  expect(await navigator.permissions.query({ name: 'notifications' } as any)).toMatchObject({ state: 'prompt', real: 'notifications' });
});

test('getUserMedia rejects with NotAllowedError', async () => {
  await expect(navigator.mediaDevices.getUserMedia({ video: true })).rejects.toMatchObject({ name: 'NotAllowedError' });
  await flush();
  expect(calls).toEqual([]);
});

test('the prototype originals are denied too', async () => {
  const ok = jest.fn(), err = jest.fn();
  const proto = Object.getPrototypeOf(navigator.geolocation);
  proto.getCurrentPosition.call(navigator.geolocation, ok, err);
  await new Promise((r) => setTimeout(r, 0));
  expect(err).toHaveBeenCalledTimes(1);
  expect(ok).not.toHaveBeenCalled();
  expect(calls).toEqual([]);
});

test('a denied permission status is an EventTarget', async () => {
  const s: any = await navigator.permissions.query({ name: 'geolocation' } as any);
  expect(typeof s.addEventListener).toBe('function');
  expect(() => s.addEventListener('change', () => {})).not.toThrow();
});
