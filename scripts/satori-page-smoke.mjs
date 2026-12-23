// The Android app's Satori tab, walked without a phone: the real https://app.satorinet.io in one
// Chromium page with what the app puts into it (public/satori-page-relay.js, then
// public/inpage-evm.js, and a `satoriGoPort` standing where the web view's stands), and the wallet's
// dev server in another, its stand-in phone (src/platform/native.dev.ts) at the other end. The
// origin handed to the wallet is the browser's own word on the frame that spoke, as on the phone.
//   1. the wallet locked: what is public is answered; the connection is asked only once it is open;
//   2. no to the connection, and no to the link: the site is told, nothing is bound, it can ask again;
//   3. yes to both: the site has the Base account and shows its neuron; the link is all that is signed;
//   4. a signature asked while locked waits likewise;
//   5. both pages reloaded: nothing is asked.
// A fresh phrase each run, never funded; nothing is sent on any chain. The Satori Service and the
// relays are cut off, so a run registers no neuron and publishes nothing.
//
//   node scripts/satori-page-smoke.mjs          SHOTS=<folder> also saves the two approval screens
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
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
const lock = async () => {
  await on(wallet, 'live-lock-btn').click();
  await on(wallet, 'live-unlock').waitFor();
};
const unlock = async () => {
  await on(wallet, 'live-unlock').fill(PASSWORD);
  await on(wallet, 'live-unlock').press('Enter');
  await on(wallet, 'live-home').waitFor({ timeout: SLOW });
};
/** Nothing of an approval for a few seconds: long enough for one to have come. */
const nothingShown = async () => {
  await sleep(4000);
  return (await overlay.count()) === 0;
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

try {
  // A fresh wallet on Base.
  await wallet.goto(WALLET, { timeout: SLOW });
  await on(wallet, 'live-onboarding').waitFor({ timeout: SLOW });
  await wallet.getByRole('button', { name: /Import recovery phrase/i }).click();
  await on(wallet, 'toggle-live-import-chain').click();
  await on(wallet, 'live-import-chain-evm:base').click();
  await on(wallet, 'live-import-input').fill(generateMnemonic(wordlist));
  await on(wallet, 'live-password').fill(PASSWORD);
  if (await on(wallet, 'live-password-confirm').count()) await on(wallet, 'live-password-confirm').fill(PASSWORD);
  await on(wallet, 'live-import-submit').click();
  await on(wallet, 'live-home').waitFor({ timeout: SLOW });
  const address = (await on(wallet, 'live-address').getAttribute('title')).split(' ').pop(); // the line shows it cut
  check(/^0x[0-9a-fA-F]{40}$/.test(address), 'a fresh Base account in the wallet');

  // The site, new: Setup.
  await site.goto(SITE, { timeout: SLOW });
  await siteLoaded('setup');
  await site.locator('[data-test=connect-wallet]').click();
  await connectButton.waitFor({ timeout: 30_000 });
  check((await connectButton.innerText()).trim() === 'Connect Satori GO', 'the site finds the wallet by its name');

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
