// Where device.js keeps its values when there is no phone's file: in memory, gone with the run. The tests use it, and so
// does the app until device-phone.js takes this place as device-storage.android.js.

/** The calls of op-sqlite's Storage that device.js makes. */
export function openStorage() {
  const kept = new Map();
  return {
    getItemSync: (key) => kept.get(key),
    setItemSync: (key, value) => { kept.set(key, value); },
    removeItemSync: (key) => { kept.delete(key); },
    getAllKeys: () => [...kept.keys()],
  };
}
