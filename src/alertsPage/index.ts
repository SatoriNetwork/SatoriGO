// The script of alerts.html: the Android app's check for money received, run with no screen
// while the app is closed. No React, no store, no Capacitor: the shell's bridge is all there is.

import { gatewayFetch } from '../platform/nativeFetch';
import { runCheck } from '../services/alerts';
import { GATEWAY_URL } from '../services/gateway';
import './bridge';
import { bridgeHttp } from './http';
import { run } from './run';

// As the app does at its start (main.tsx): the gateway is asked by the phone, not by the page.
if (GATEWAY_URL) window.fetch = gatewayFetch(GATEWAY_URL, window.fetch.bind(window), bridgeHttp(window.AlertsBridge, window));

void run(window.AlertsBridge, runCheck);
