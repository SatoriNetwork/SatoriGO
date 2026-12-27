// React Native's own URL joins strings and never refuses one: this is the standard's, in JavaScript only, so the phone
// reads an address as the tests in Node do (util.js, neuron/nostr.js, neuron/base.js).
import 'react-native-url-polyfill/auto';
// localStorage, before anything reads it
import './store.js';
