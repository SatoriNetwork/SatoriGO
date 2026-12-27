// What the logic and the other screens use of the site's Settings screen; the screen itself is not here.
import { state } from './state.js';
import { here, runsDaily } from './phone.js';

/** Settings with the form for a forgotten passphrase open: where a switch to another wallet for it lands (actions.openReset). */
export const RESET_ROUTE = '#settings/reset';

/** How Satori runs (docs/intent/ui.md: say it plainly), on Setup and in Settings › This device. */
const RUNS_WHILE_OPEN = "Satori works while it's open. Leave it open, or install it, and it predicts on its own.";
export const runsText = () => (runsDaily() && state.daily?.on !== false
  ? "Satori predicts on its own while it's open, and once a day with the app closed." // the phone app's daily run
  : here(RUNS_WHILE_OPEN, "Satori works while it's open. Leave it open and it predicts on its own."));
