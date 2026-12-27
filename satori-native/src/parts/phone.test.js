// This is the phone app, always: where the site has one sentence for a browser and one for the app, the app's is said,
// whatever the wallet, and the daily job runs.
import { state } from './state.js';
import { removeWalletText, storageText } from './format.js';
import { runsText } from './settings.js';

jest.mock('../util.js', () => require('./testStandIns.js').util, { virtual: true });
jest.mock('../neuron/health.js', () => require('./testStandIns.js').health, { virtual: true });
jest.mock('../nostr/satori.js', () => require('./testStandIns.js').satori, { virtual: true });
jest.mock('../chain/streamOrientation.js', () => require('./testStandIns.js').orientation, { virtual: true });

// each sentence: what says it, in the app
const SENTENCES = {
  "Settings' how Satori runs": [() => runsText(), "Satori predicts on its own while it's open, and once a day with the app closed."],
  "a wallet's removal": [() => removeWalletText('0xabababababababababababababababababababab', 'passphrase'),
    'Remove 0xabab…abab? It leaves this list, and its 24 words are the way back: back them up first (switch to it, then Settings › Backup). Its file stays set aside on this phone, never deleted. Enter that wallet\'s passphrase to remove it.'],
};
const CONNECTED = { name: 'Satori GO', found: true, relay: false };
// each wallet in use: [connected, where its alias and Nostr key came from], and what its storage line keeps in the app
const WALLETS = {
  'no keys yet': [null, '', 'back up your words'],
  'a wallet made or imported here': [null, 'wallet', 'back up your words'],
  "the phone's wallet, connected": [CONNECTED, 'wallet', 'your alias and Nostr keys come back with your wallet'],
  'connected, keys of its own (Restore keys)': [CONNECTED, 'random', 'save your alias and Nostr keys'],
};

describe.each(Object.entries(WALLETS))('%s', (_, [connected, keysFrom, keeps]) => {
  const use = () => Object.assign(state, { connected, keysFrom });

  test.each(Object.entries(SENTENCES))('%s: what is true in the phone app', (_, [say, app]) => {
    use();
    expect(say()).toBe(app);
  });

  test("Settings' storage line", () => {
    use();
    const line = storageText({ persisted: false, usage: 512_000, quota: 1_200_000_000 });
    expect(line).toBe(`Storage: the phone may clear it; ${keeps} · 0.5 MB of 1.2 GB used`);
  });
});

// The job predicts with the app closed: "works while it's open" is not the whole truth. Switched off, it is; unread
// yet (Setup), it is on, as from the start.
test("Settings' and Setup's how Satori runs, with the daily job", () => {
  const RUNS = "Satori predicts on its own while it's open, and once a day with the app closed.";
  state.daily = null;
  expect(runsText()).toBe(RUNS);
  state.daily = { on: true };
  expect(runsText()).toBe(RUNS);
  state.daily = { on: false };
  expect(runsText()).toBe("Satori works while it's open. Leave it open and it predicts on its own.");
  state.daily = null;
});
