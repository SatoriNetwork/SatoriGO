// For screens/RealApp.test.js alone: the state as a screen reads it, noting each read of a field that is not there. A
// screen that reads what the logic never writes gets undefined and draws nothing, which no other test sees.
const proxies = new WeakMap();
const absent = new Map(); // 'base.wallet.ethx' → the screen's or part's line that read it

const plain = (v) => Array.isArray(v) || (!!v && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v)));
// What React, Jest and a promise ask of any object.
const ASKED = new Set(['then', 'toJSON', '$$typeof', 'asymmetricMatch', 'nodeType', 'tagName', '_isMockFunction', '@@__IMMUTABLE_ITERABLE__@@', '@@__IMMUTABLE_RECORD__@@']);

/** The screen's, part's or shell's line that is reading, or null: the logic's own reads are its own affair. */
const reader = () => new Error().stack.split('\n').map((l) => /src\/(?:screens|parts|shell)\/(?!testWatch|reactive)[^/]*\.js:\d+/.exec(l)?.[0]).find(Boolean);

export function watched(value, path = '') {
  if (!plain(value) || Object.isFrozen(value)) return value;
  let proxy = proxies.get(value);
  if (!proxy) {
    proxy = new Proxy(value, {
      get(target, key) {
        if (typeof key !== 'string') return Reflect.get(target, key);
        const at = Array.isArray(target) ? `${path}[]` : path ? `${path}.${key}` : key;
        if (!(key in target) && !ASKED.has(key)) {
          const line = reader();
          if (line) absent.set(at, line);
        }
        return watched(Reflect.get(target, key), at);
      },
    });
    proxies.set(value, proxy);
  }
  return proxy;
}

/** The absent fields read so far, and forgotten. */
export function absentReads() {
  const out = [...absent].map(([field, line]) => `${field}  (${line})`).sort();
  absent.clear();
  return out;
}
