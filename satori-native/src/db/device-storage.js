// Where device.js keeps its values in Node, for the tests: in memory, gone with the run. The app takes
// device-storage.android.js.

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
