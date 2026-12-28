// What the logic and the other screens use of the site's Settings screen; the screen itself is not here.
import { state } from './state.js';

/** How Satori runs, said plainly: on the screen for no account on and in Settings › This device. */
export const runsText = () => (state.daily?.on !== false
  ? "Satori predicts on its own while it's open, and once a day with the app closed." // the phone app's daily run
  : "Satori works while it's open. Leave it open and it predicts on its own.");
