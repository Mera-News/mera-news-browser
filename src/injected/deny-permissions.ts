// This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0. If a copy of the MPL was not distributed with this file, You can obtain one at https://mozilla.org/MPL/2.0/.
// A reading browser has no use for a site's location, camera or microphone. WebKit has no public hook
// for geolocation, so the page APIs answer "denied" here; native also denies the permission requests.

const denied = ['geolocation', 'camera', 'microphone'];

// Defined the way the platform defines them: non-enumerable, with the original's name and length.
function define(target: object, key: string, fn: (...a: any[]) => any, original?: Function) {
  if (original) {
    Object.defineProperty(fn, 'name', { value: original.name, configurable: true });
    Object.defineProperty(fn, 'length', { value: original.length, configurable: true });
  }
  Object.defineProperty(target, key, { value: fn, configurable: true, writable: true, enumerable: false });
}

// The originals live on the prototypes; a page can reach them with Proto.method.call(instance), so patch
// there. An instance whose prototype lacks the method (or is Object.prototype) is patched directly.
function owner(inst: any, key: string): object {
  const proto = Object.getPrototypeOf(inst);
  return proto && proto !== Object.prototype && Object.prototype.hasOwnProperty.call(proto, key) ? proto : inst;
}

const geo: any = navigator.geolocation;
if (geo) {
  const error = () => ({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
  const fail = (cb: unknown) => { if (typeof cb === 'function') setTimeout(() => cb(error()), 0); };
  let id = 0;
  define(owner(geo, 'getCurrentPosition'), 'getCurrentPosition', function getCurrentPosition(_ok: unknown, err: unknown) { fail(err); }, geo.getCurrentPosition);
  define(owner(geo, 'watchPosition'), 'watchPosition', function watchPosition(_ok: unknown, err: unknown) { fail(err); return ++id; }, geo.watchPosition);
  define(owner(geo, 'clearWatch'), 'clearWatch', function clearWatch() {}, geo.clearWatch);
}

const perms: any = navigator.permissions;
if (perms && perms.query) {
  const query = perms.query;
  define(owner(perms, 'query'), 'query', function (this: unknown, desc: { name?: string }) {
    if (desc && denied.includes(desc.name as string)) return Promise.resolve(Object.assign(new EventTarget(), { name: desc.name, state: 'denied', onchange: null }));
    return query.apply(this, arguments as any);
  }, query);
}

const media: any = navigator.mediaDevices;
if (media && media.getUserMedia) {
  define(owner(media, 'getUserMedia'), 'getUserMedia', function getUserMedia() {
    return Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  }, media.getUserMedia);
}

export {}; // a module, so its names stay out of the global scope
