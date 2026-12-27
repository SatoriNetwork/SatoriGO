// What ArrowJS reactive() is to the site: the logic writes plain properties, however deep, and every screen that uses
// the state is drawn again. reactive() hands out a proxy of the object, and of each object and list read through it;
// a write through any of them says the state changed. A write to the plain object itself, kept from before it was put
// in the state, is not seen (nor is it by ArrowJS).
import { useSyncExternalStore } from 'react';

let version = 0; // moves with every change
const listeners = new Set();
const proxies = new WeakMap(); // object → its proxy, so a read gives the same one each time
const targets = new WeakMap(); // proxy → object

const changed = () => {
  version += 1;
  for (const listener of listeners) listener();
};

/** Told of every change. → a function that stops it */
export const subscribe = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

// objects and lists only: a Map, a Date or a key object is handed out as it is
const plain = (v) => {
  if (Array.isArray(v)) return true;
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
};

const handler = {
  get: (target, key) => reactive(Reflect.get(target, key)),
  set(target, key, value) {
    const next = targets.get(value) ?? value;
    const same = key in target && Object.is(target[key], next) && (next === null || typeof next !== 'object');
    const done = Reflect.set(target, key, next);
    if (!same) changed(); // an object put in again may have changed inside
    return done;
  },
  deleteProperty(target, key) {
    const done = Reflect.deleteProperty(target, key);
    changed();
    return done;
  },
};

export function reactive(value) {
  if (!plain(value) || targets.has(value)) return value;
  let proxy = proxies.get(value);
  if (!proxy) {
    proxy = new Proxy(value, handler);
    proxies.set(value, proxy);
    targets.set(proxy, value);
  }
  return proxy;
}

/** Draws the component again on every change; writes made together draw it once. */
export const useChanges = () => useSyncExternalStore(subscribe, () => version);
