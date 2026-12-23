// The script of alerts.html: the Android app's check for money received, run with no screen
// while the app is closed. No React, no store, no Capacitor: the shell's bridge is all there is.

import { runCheck } from '../services/alerts';
import './bridge';
import { run } from './run';

void run(window.AlertsBridge, runCheck);
