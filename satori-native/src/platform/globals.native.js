// React Native's own URL joins strings and never refuses one: this is the standard's, in JavaScript only, so the phone
// reads an address as the tests in Node do (util.js, neuron/nostr.js, neuron/base.js).
import 'react-native-url-polyfill/auto';
// localStorage, before anything reads it
import './store.js';

// A turn of long work (util.js turn()) that is no timer. React Native runs none while its app is away, so a publish
// begun in front would stop there until the person came back. The engine's own scheduler goes on, and takes a touch and
// a render first, with no frame waited for.
const engine = globalThis.nativeRuntimeScheduler;
if (engine) {
  globalThis.scheduler = { yield: () => new Promise((resolve) => engine.unstable_scheduleCallback(engine.unstable_NormalPriority, resolve)) };
}
