// The site says a few browser sentences differently inside the Satori phone app: here(a browser's words, what is true in
// the app). This is the phone app, always, and it runs the daily job.
export const here = (browser, app) => app;

/** Whether the phone app runs the daily job (src/neuron/daily.js): it does. */
export const runsDaily = () => true;

/** Create's step and Home's card: what takes a wallet with it, said once. */
export const dataLost = () => here('this browser loses its data', 'you uninstall the Satori app, clear its storage or lose this phone');
