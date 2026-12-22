// The script of alerts.html: the Android app's check for money received, run with no screen
// while the app is closed. No React, no store, no Capacitor: the shell's bridge is all there is.

import { gatewayFetch } from '../platform/nativeFetch';
import { runCheck } from '../services/alerts';
import { SATORI_RELAY_URL } from '../services/chain/satoriRelay';
import { GATEWAY_URL } from '../services/gateway';
import './bridge';
import { bridgeHttp } from './http';
import { run, type Check } from './run';

// As the app does at its start (main.tsx): these two are asked by the phone, not by the page.
const http = bridgeHttp(window.AlertsBridge, window);
for (const url of [GATEWAY_URL, SATORI_RELAY_URL]) {
  if (url) window.fetch = gatewayFetch(url, window.fetch.bind(window), http);
}

// The cast until the check takes `shown` itself.
void run(window.AlertsBridge, runCheck as Check);
