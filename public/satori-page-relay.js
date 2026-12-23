// The Satori page's relay in the Android app: what content.js is in the
// extension, for the one page the app shows in a web view of its own.
//
// The web view puts this script and inpage-evm.js (the wallet's provider, the
// extension's own, which names itself by the port) into that page, and beside them `satoriGoPort`:
// an object with postMessage(text) and onmessage, which only the app's native
// side hears and answers. Requests of the provider go out through it; answers
// and events come back through it. Where a message comes from is the web
// view's own word to the native side, so nothing here states an origin.
//
// This script holds no wallet state and no secrets; it only ferries JSON.
(() => {
  'use strict';
  const port = window.satoriGoPort;
  if (!port) return;

  const toPage = (message) => window.postMessage({ source: 'satorigo-evm-content', ...message }, '*');

  // Page (the provider) -> the app.
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== 'satorigo-evm-inpage') return;
    if (typeof data.id !== 'string' || typeof data.method !== 'string') return;
    try {
      port.postMessage(JSON.stringify({ id: data.id, method: data.method, params: data.params }));
    } catch {
      // The app is not listening, or the params are not JSON: fail the call
      // instead of leaving it to hang.
      toPage({ id: data.id, error: 'wallet-unavailable' });
    }
  });

  // The app -> page: the answer to a request, or an event (chainChanged,
  // accountsChanged).
  port.onmessage = (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (typeof message.event === 'string') toPage({ event: message.event, data: message.data });
    else if (typeof message.id === 'string') toPage({ id: message.id, result: message.result, error: message.error });
  };
})();
