// The Android app's Satori tab, walked without a phone: the real https://app.satorinet.io in one
// Chromium page with what the app puts into it (public/satori-page-relay.js, then
// public/inpage-evm.js, and a `satoriGoPort` standing where the web view's stands), and the wallet's
// dev server in another, its stand-in phone (src/platform/native.dev.ts) at the other end. The
// origin handed to the wallet is the browser's own word on the frame that spoke, as on the phone.
// What the site asks is shown only with the app's Satori tab in front, so the tab is opened after each
// unlock, and left for the Wallet tab to lock or to change the account.
//   1. the wallet locked: what is public is answered; the connection is asked only once it is open;
//   2. no to the connection, and no to the link: the site is told, nothing is bound, it can ask again;
//   3. yes to both: the site has the Base account and shows its neuron; the link is all that is signed;
//   4. a signature asked while locked waits likewise;
//   5. both pages reloaded: nothing is asked;
//   6. the site's storage cleared, then Connect with the wallet locked, or on another account: the site
//      says so and connects nothing.
// And at 3, the site's alias and Nostr key are the two the wallet makes from the account's private key.
// The first sheet that asks to connect and the first that asks to sign reach the window's lower edge
// once the stand-in has answered that no view is in the way, and their yes takes no press in its first
// second and takes one after.
// A fresh phrase each run, never funded; nothing is sent on any chain. The Satori Service and the
// relays are cut off, so a run registers no neuron and publishes nothing.
//
//   node scripts/satori-page-smoke.mjs          SHOTS=<folder> also saves the two approval screens
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { HDKey } from '@scure/bip32';
import { schnorr, secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = 'https://app.satorinet.io';
const SERVICE = 'https://network.satorinet.io/**';
const RDNS = 'io.satorinet.go';
const PASSWORD = 'satori-page-pass-1';
const DECLINED = 'Declined in the wallet app.';
// The site's sentence (its src/keys/connect.js), from where it no longer depends on what it calls the wallet.
const NO_KEYS = 'did not give the keys, so nothing was connected. Unlock it, with the same account open';
const SHOTS = process.env.SHOTS;
const SLOW = 180_000; // the site's engine is a large first download, and the box may be busy

let failed = 0;
const check = (ok, what) => {
  console.log(`${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failed += 1;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The wallet's dev server, with the EVM engine; its cache outside node_modules.
process.env.EVM_ENABLED = '1';
const server = await createServer({
  root,
  configFile: path.join(root, 'vite.config.ts'),
  cacheDir: path.join(os.tmpdir(), 'satori-page-smoke-vite'),
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 0 },
});
await server.listen();
const WALLET = `http://127.0.0.1:${server.httpServer.address().port}/?native=36,24`;

// The test's phrase, its first account's private key, and what the site should show for that key: the
// address of the alias and the public Nostr key of the pair derivedKeysOf gives.
const PHRASE = generateMnemonic(wordlist);
const ACCOUNT_KEY = HDKey.fromMasterSeed(mnemonicToSeedSync(PHRASE)).derive("m/44'/60'/0'/0/0").privateKey;
const addressOf = (key) => `0x${bytesToHex(keccak_256(secp256k1.getPublicKey(key, false).slice(1)).slice(-20))}`;
const { derivedKeysOf } = await server.ssrLoadModule('/src/services/satoriPage/derivedKeys.ts');
const pair = derivedKeysOf(ACCOUNT_KEY);
const EXPECTED = { alias: addressOf(hexToBytes(pair.alias)), nostr: bytesToHex(schnorr.getPublicKey(pair.nostr)) };

const browser = await chromium.launch({ channel: 'chromium' });
const phone = { viewport: { width: 411, height: 869 } };
const wallet = await (await browser.newContext(phone)).newPage();
// The phone keeps the vault; the dev server holds it in memory, gone at a reload. The tab's own
// sessionStorage stands in for the phone's store, behind the shape the wallet knows from the extension.
await wallet.addInitScript(() => {
  const read = () => JSON.parse(sessionStorage.getItem('phone-store') ?? '{}');
  const write = (all) => sessionStorage.setItem('phone-store', JSON.stringify(all));
  const local = {
    get: async (key) => (key === null ? read() : key in read() ? { [key]: read()[key] } : {}),
    set: async (items) => write({ ...read(), ...items }),
    remove: async (keys) => write(Object.fromEntries(Object.entries(read()).filter(([k]) => ![keys].flat().includes(k)))),
  };
  window.chrome = Object.assign(window.chrome ?? {}, { storage: { local } });
});
// Each yes on a sheet: how long it was held from when it was drawn, and at its arming how far above the
// window's lower edge the sheet ended. A click() waits out a held button, so the page has to look itself.
await wallet.addInitScript(() => {
  let yes = null;
  let drawn = 0;
  new MutationObserver(() => {
    const sheet = document.querySelector('[data-testid=dapp-host-overlay]');
    const now = sheet?.querySelector('[data-testid=dapp-approve]') ?? null;
    if (now !== yes) {
      yes = now;
      drawn = performance.now();
      window.yesArmed = null;
    }
    if (yes && !yes.disabled && !window.yesArmed) {
      const gap = Math.round(innerHeight - sheet.getBoundingClientRect().bottom);
      window.yesArmed = { held: Math.round(performance.now() - drawn), gap };
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] });
});
const siteContext = await browser.newContext(phone);
await siteContext.route(SERVICE, (route) => route.abort());
await siteContext.routeWebSocket(/^wss?:/, () => {});
const site = await siteContext.newPage();
const errors = [];
wallet.on('pageerror', (e) => errors.push(`wallet: ${e.message}`));

// The way between them, as the app's native side is it.
const asked = [];
const answered = new Set(); // the ids of the requests the wallet has answered
/** Whether the site's last request of this method is still without an answer. */
const waits = (method) => {
  const last = asked.findLast((r) => r.method === method);
  return !!last && !answered.has(last.id);
};
await wallet.exposeFunction('satoriPageHears', (text) => {
  answered.add(JSON.parse(text).id);
  return site.evaluate((t) => window.satoriGoPort?.onmessage?.({ data: t }), text);
});
await site.exposeBinding('satoriGoSay', async ({ frame }, text) => {
  asked.push(JSON.parse(text));
  await wallet.waitForFunction(() => typeof window.satoriPageSays === 'function', null, { timeout: SLOW });
  await wallet.evaluate(([t, origin]) => window.satoriPageSays(t, origin), [text, new URL(frame.url()).origin]);
});
const injected = ['satori-page-relay.js', 'inpage-evm.js'].map((f) => readFileSync(path.join(root, 'public', f), 'utf8'));
await site.addInitScript({
  content: `if (window === window.top) {
    window.satoriGoPort = { postMessage: (text) => void window.satoriGoSay(text), onmessage: null };
    ${injected.join('\n')}
  }`,
});

const on = (page, id) => page.getByTestId(id);
const approval = on(wallet, 'dapp-approval');
const overlay = on(wallet, 'dapp-host-overlay');
const siteStatus = () => site.evaluate(() => window.satori.status());
const siteLoaded = (screen) =>
  site.waitForFunction((s) => !!window.satori && document.body.dataset.screen === s, screen, { timeout: SLOW });
/** A request made by the site's own page, as its code would make it: { result } or { code }. */
const fromSite = (method, params) =>
  site.evaluate(
    ([m, p]) => window.ethereum.request({ method: m, params: p }).then((result) => ({ result }), (e) => ({ code: e.code })),
    [method, params],
  );
const connectButton = site.locator(`[data-test=connect-to][data-rdns="${RDNS}"]`);
const declinedOnSite = async () => {
  await site.locator('[data-test=connect-step] p.error', { hasText: DECLINED }).waitFor({ timeout: 30_000 });
};
const openTab = (name) => on(wallet, `live-tab-${name}`).click();
const lock = async () => {
  await openTab('assets');
  await on(wallet, 'live-lock-btn').click();
  await on(wallet, 'live-unlock').waitFor();
};
const unlock = async () => {
  await on(wallet, 'live-unlock').fill(PASSWORD);
  await on(wallet, 'live-unlock').press('Enter');
  await on(wallet, 'live-home').waitFor({ timeout: SLOW });
  await openTab('network');
};
/** Nothing of an approval for a few seconds: long enough for one to have come. */
const nothingShown = async () => {
  await sleep(4000);
  return (await overlay.count()) === 0;
};
/** The sheet now up, once its yes can be pressed: where it ends, and that the yes was held its second. */
const checkSheet = async (name) => {
  const armed = await wallet.waitForFunction(() => window.yesArmed, null, { timeout: 30_000 });
  const { held, gap } = await armed.jsonValue();
  check(gap === 0, `the ${name} sheet reaches the window's lower edge (${gap} px above it)`);
  check(held >= 950, `and its yes takes no press in its first second (held ${held} ms)`);
};
const shoot = async (name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const theme of ['dark', 'light']) {
    await wallet.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    await sleep(400);
    await wallet.screenshot({ path: path.join(SHOTS, `${name}-${theme}.png`) });
  }
  await wallet.evaluate(() => (document.documentElement.dataset.theme = 'dark'));
};

/**
 * Connect on a cleared site while the wallet cannot give the keys: `before` makes it so, `after` undoes it.
 * A site that goes on to ask for the link instead is given it, as a person would, so that the second check
 * says what it is then left with.
 */
const lockedOrElsewhere = async (when, { before, after }) => {
  await site.goto('about:blank');
  const cdp = await siteContext.newCDPSession(site);
  await cdp.send('Storage.clearDataForOrigin', { origin: SITE, storageTypes: 'file_systems,indexeddb,local_storage' }); // its database is in OPFS
  await cdp.detach();
  await site.goto(SITE, { timeout: SLOW });
  await siteLoaded('setup');
  await site.locator('[data-test=connect-wallet]').click();
  await connectButton.waitFor({ timeout: 30_000 });
  await before();

  const from = asked.length;
  const linkAsked = () => asked.slice(from).some((r) => r.method === 'personal_sign');
  const sentence = site.locator('[data-test=connect-step] p.error', { hasText: NO_KEYS });
  await connectButton.click();
  for (let i = 0; i < 300 && !linkAsked() && !(await sentence.isVisible()); i++) await sleep(100);
  check(await sentence.isVisible(), `${when}: the site says it was not given the keys`);
  await after?.();
  if (linkAsked()) {
    // With another account open the approval asks for the password.
    await approval.waitFor({ timeout: 30_000 });
    const password = on(wallet, 'dapp-password');
    if (await password.count()) await password.fill(PASSWORD);
    await on(wallet, 'dapp-approve').click();
    await siteLoaded('home').catch(() => {});
  }
  const left = await siteStatus();
  check(
    left.screen === 'setup' && !left.wallet && !left.keysFrom,
    `${when}: nothing is connected, never random keys (screen: ${left.screen}, keysFrom: ${left.keysFrom})`,
  );
  if (await overlay.count()) await on(wallet, 'dapp-reject').click();
};

try {
  // A fresh wallet on Base.
  await wallet.goto(WALLET, { timeout: SLOW });
  await on(wallet, 'live-onboarding').waitFor({ timeout: SLOW });
  await wallet.getByRole('button', { name: /Import recovery phrase/i }).click();
  await on(wallet, 'toggle-live-import-chain').click();
  await on(wallet, 'live-import-chain-evm:base').click();
  await on(wallet, 'live-import-input').fill(PHRASE);
  await on(wallet, 'live-password').fill(PASSWORD);
  if (await on(wallet, 'live-password-confirm').count()) await on(wallet, 'live-password-confirm').fill(PASSWORD);
  await on(wallet, 'live-import-submit').click();
  await on(wallet, 'live-home').waitFor({ timeout: SLOW });
  const address = (await on(wallet, 'live-address').getAttribute('title')).split(' ').pop(); // the line shows it cut
  check(/^0x[0-9a-fA-F]{40}$/.test(address), 'a fresh Base account in the wallet');
  if (address.toLowerCase() !== addressOf(ACCOUNT_KEY)) throw new Error("the test's key is not this account's");

  // The site, new: Setup.
  await site.goto(SITE, { timeout: SLOW });
  await siteLoaded('setup');
  await site.locator('[data-test=connect-wallet]').click();
  await connectButton.waitFor({ timeout: 30_000 });
  check((await connectButton.innerText()).trim() === "Connect this phone's wallet", 'the site lists the wallet as this phone\'s');

  // 1. Locked.
  await lock();
  check((await fromSite('eth_chainId')).result === '0x2105', 'locked: the chain, which is public, is answered');
  check((await fromSite('eth_accounts')).result?.length === 0, 'locked: and that no account is connected');
  await connectButton.click();
  check(await nothingShown(), 'locked: the connection the site asks for is not shown');
  check(waits('eth_requestAccounts'), 'locked: nor answered');
  await unlock();
  await approval.waitFor({ timeout: 30_000 });
  check((await on(wallet, 'dapp-origin').innerText()) === SITE, 'open: it is asked, and names the site');
  check((await on(wallet, 'dapp-wallet-address').innerText()).startsWith(address.slice(0, 10)), 'with this account');
  await checkSheet('Connect');
  await shoot('connect');

  // 2. No to the connection.
  await on(wallet, 'dapp-reject').click();
  await declinedOnSite();
  check((await siteStatus()).screen === 'setup', 'no to the connection: the site is told');
  check((await fromSite('eth_accounts')).result?.length === 0, 'and nothing is bound');
  await connectButton.click();
  await approval.waitFor({ timeout: 30_000 });
  check(true, 'and it can be asked again');

  // Yes to the connection, no to the link.
  await on(wallet, 'dapp-approve').click();
  const message = on(wallet, 'dapp-sign-message');
  await message.waitFor({ timeout: 30_000 });
  const words = await message.innerText();
  check(
    words.startsWith('Satori: link this alias to my wallet\n') && words.includes(`wallet: ${address}`),
    'yes to the connection: the link is asked to be signed, shown in its words',
  );
  await checkSheet('Sign');
  await shoot('sign');
  await on(wallet, 'dapp-reject').click();
  await declinedOnSite();
  const refused = await siteStatus();
  check(refused.screen === 'setup' && !refused.wallet, 'no to the link: the site is told, and has no neuron');

  // 3. Asked again: the account is connected already, so only the link is asked.
  await connectButton.click();
  await message.waitFor({ timeout: 30_000 });
  await on(wallet, 'dapp-approve').click();
  await siteLoaded('home');
  const made = await siteStatus();
  check(made.wallet === address && made.walletKind === 'connected', 'yes to the link: the site shows its neuron, on this account');
  check(made.connected?.found === true, 'and finds the wallet');
  check(made.keysFrom === 'wallet', `the site's two keys are from the wallet (keysFrom: ${made.keysFrom})`);
  check(made.alias?.toLowerCase() === EXPECTED.alias, "its alias is the one made from this account's key");
  check(made.nostr?.pubkey === EXPECTED.nostr, 'and so is its Nostr key');
  check((await overlay.count()) === 0, 'and the approval is gone');

  // 4. A signature while locked.
  await lock();
  const signed = fromSite('personal_sign', ['0x6869', address]);
  check(await nothingShown(), 'locked: a signature asked for is not shown');
  check(waits('personal_sign'), 'locked: nor answered');
  await unlock();
  await message.waitFor({ timeout: 30_000 });
  check((await message.innerText()) === 'hi', 'open: it is asked');
  await on(wallet, 'dapp-reject').click();
  check((await signed).code === 4001, 'and no is told to the page as no');

  // 5. Both pages again.
  const before = asked.length;
  await wallet.reload({ timeout: SLOW });
  await on(wallet, 'live-unlock').waitFor({ timeout: SLOW });
  await site.reload({ timeout: SLOW });
  await siteLoaded('home');
  check((await fromSite('eth_requestAccounts')).result?.[0] === address, 'reloaded: the account is answered at once');
  await unlock();
  check(await nothingShown(), 'and nothing is asked');
  const again = await siteStatus();
  check(again.wallet === address && again.connected?.found === true, 'the site has its neuron and its wallet');
  check(
    !asked.slice(before).some((r) => /sign|send/i.test(r.method)),
    'and asked for no signature or transaction',
  );

  const signatures = asked.filter((r) => /sign|send/i.test(r.method));
  check(
    signatures.every((r) => r.method === 'personal_sign') && signatures.length === 3,
    'all the run: the link twice (no, yes) and the one asked here, no transaction',
  );
  check(errors.length === 0, `no error in the wallet's page${errors.length ? `: ${errors.join('; ')}` : ''}`);

  // 6. The site's storage cleared, as after an uninstall: Setup again, the wallet still connected to it.
  await lockedOrElsewhere('locked at Connect', { before: lock, after: unlock });
  await lockedOrElsewhere('another account open at Connect', {
    before: async () => {
      await openTab('assets');
      await on(wallet, 'live-wallet-switcher').click();
      await on(wallet, 'live-add-account').click();
      await wallet.waitForFunction(
        (first) => {
          const title = document.querySelector('[data-testid="live-address"]')?.getAttribute('title');
          return !!title && !title.endsWith(first);
        },
        address,
        { timeout: SLOW },
      );
      await openTab('network');
    },
  });
} catch (e) {
  failed += 1;
  console.log(`✗ stopped: ${e.message.split('\n')[0]}`);
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await wallet.screenshot({ path: path.join(SHOTS, 'failed-wallet.png') }).catch(() => {});
    await site.screenshot({ path: path.join(SHOTS, 'failed-site.png') }).catch(() => {});
  }
} finally {
  await browser.close();
  await server.close();
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
