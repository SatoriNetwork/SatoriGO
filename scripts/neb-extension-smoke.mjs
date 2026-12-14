// NEB smoke test (`npm run qa:neb`, the NEB engine design notes §11 and
// §12). READS ONLY. It must never broadcast: every request whose JSON body
// names the method "sendrawtransaction" is aborted before it leaves and FAILS
// the run, whether it comes from the extension or from this script.
//
// PHASE 1, the gateway, from node (no extension needed):
//   1. the address of the public test phrase ("test test ... junk", account 0,
//      m/44'/5129538'/0'/0'/0', SLIP-0010 Ed25519, BLAKE3 lock, bech32m "neb")
//      is derived HERE, independently of the wallet code, and equals the
//      address the official neb-wallet gives for that secret (§2):
//      neb1c08rqkk8lz739r325lq86ua65znxhjewarqv0zmapvcvs5ef0ltqjs33c5;
//   2. getinfo through /neb/main: mainnet, the NEB chain id, a sane height;
//   3. getutxos (lock type 1) and getlock for that lock answer in shape;
//   4. GET /neb/main/history/<lock>?type=1 answers 200 (or 503 while the
//      indexer catches up, reported, not a failure of the wallet).
//
// PHASE 2, the extension (Playwright, the built dist/chrome):
//   5. import the public test phrase, add NEB from the chain switcher;
//   6. the home address equals the phase-1 derivation;
//   7. the balance read completes (0 NEB is fine);
//   8. Activity loads without an error banner;
//   9. Receive shows the address in full;
//  10. every /neb/ request carried X-Satori-Client and used /neb/main/, and
//      NO request named sendrawtransaction.
//
// The test phrase is public: never fund its address, never send from it here.
// A funded send is not part of this script (§12).
//
//   npm run build:chrome && npm run qa:neb
//   NEB_GATEWAY_ONLY=1 npm run qa:neb        (phase 1 only; no build needed)
//   SMOKE_HEADED=1 npm run qa:neb             (watch phase 2)
import { chromium } from 'playwright';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { mnemonicToSeedSync } from '@scure/bip39';
import { hmac } from '@noble/hashes/hmac';
import { sha512 } from '@noble/hashes/sha512';
import { blake3 } from '@noble/hashes/blake3';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import { ed25519 } from '@noble/curves/ed25519';
import { bech32m } from '@scure/base';

// ===========================================================================
// SELECTORS. Every testid / attribute the script reads, in one place, named
// like those of the Zcash and Bittensor smokes (live-zec-*, live-tao-*).
// ===========================================================================
const SEL = {
  // Shared screens.
  onboarding: 'live-onboarding',
  importInput: 'live-import-input',
  password: 'live-password',
  passwordConfirm: 'live-password-confirm',
  importSubmit: 'live-import-submit',
  home: 'live-home',
  chainSwitcher: 'live-chain-switcher',
  chainEnablePanel: 'live-chain-enable-panel',
  chainEnablePassword: 'live-chain-enable-password',
  chainEnableSubmit: 'live-chain-enable-submit',
  address: 'live-address',
  receiveButton: 'live-receive',
  tabActivity: 'live-tab-activity',
  tabAssets: 'live-tab-assets',
  activityList: 'live-activity-list',
  activityLoading: 'live-activity-loading',
  // `live-chain-option-${chainId}` in the header switcher.
  chainOption: 'live-chain-option-neb:mainnet',
  chainYoung: 'live-chain-young-neb:mainnet',
  // The NEB home body, data-state = refreshing | ready | error (as live-zec-home).
  nebHome: 'live-neb-home',
  nebHomeStateAttr: 'data-state',
  // The balance line, spendable + maturing base units as decimal strings.
  nebBalance: 'live-neb-balance',
  nebBalanceSpendableAttr: 'data-spendable-base',
  nebBalanceMaturingAttr: 'data-maturing-base',
  // An error line on the NEB home (as live-zec-error / live-tao-error).
  nebError: 'live-neb-error',
  // The Activity "history unavailable" banner for NEB.
  nebActivityError: 'live-neb-activity-error',
  // LiveReceiveNeb (as live-zec-receive / live-zec-receive-address).
  nebReceive: 'live-neb-receive',
  nebReceiveAddress: 'live-neb-receive-address',
  // CSS of a danger banner (LiveHome, LiveRewardsHistory).
  dangerBanner: '.banner.danger',
};
// ===========================================================================

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, process.env.NEB_DIST_DIR || path.join('dist', 'chrome'));
const shotsDir = path.join(root, 'docs', 'screenshots');
const gatewayOnly = process.env.NEB_GATEWAY_ONLY === '1';

const PHRASE = 'test test test test test test test test test test test junk';
const EXPECTED_ADDRESS = 'neb1c08rqkk8lz739r325lq86ua65znxhjewarqv0zmapvcvs5ef0ltqjs33c5';
const NEB_CHAIN_ID = 'da2f5af7bb4c5e2bcc8d558b2f4f01d4c88557a943e6cff9cd035638fe9439ae';
const NEB_COIN_TYPE = 5129538;
const PASSWORD = 'live-pass-1234';
const MIN_TIP = 37_000;
const FORBIDDEN_METHOD = 'sendrawtransaction';

let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};
function fail(msg) {
  console.error(msg);
  process.exit(2);
}

/** True when a request body is JSON naming the forbidden method (a single
 *  object or a batch). Unparseable bodies that still mention it count too:
 *  fail closed. */
function isBroadcastBody(text) {
  if (typeof text !== 'string' || !text.includes(FORBIDDEN_METHOD)) return false;
  try {
    const body = JSON.parse(text);
    const list = Array.isArray(body) ? body : [body];
    return list.some((b) => b && typeof b === 'object' && b.method === FORBIDDEN_METHOD);
  } catch {
    return true;
  }
}

function gatewayConfig() {
  const envUrl = process.env.EVM_GATEWAY_URL;
  const envTok = process.env.EVM_CLIENT_TOKEN;
  let committed = {};
  try {
    committed = JSON.parse(readFileSync(path.join(root, 'platforms', 'evm-gateway.json'), 'utf8'));
  } catch {
    /* none */
  }
  const url = (envUrl !== undefined ? envUrl : committed.gatewayUrl || '').trim().replace(/\/+$/, '');
  const token = (envTok !== undefined ? envTok : committed.clientToken || '').trim();
  return { url, token };
}
const { url: gateway, token: clientToken } = gatewayConfig();
if (!gateway) fail('No gateway configured (platforms/evm-gateway.json or EVM_GATEWAY_URL); NEB has no other route.');
const NEB = `${gateway}/neb/main`;

// ---------------------------------------------------------------------------
// Independent derivation (§2, §3): SLIP-0010 Ed25519, hardened only.
// ---------------------------------------------------------------------------

const H = 0x80000000;
function slip10Ed25519(seed, pathIdx) {
  let I = hmac(sha512, utf8ToBytes('ed25519 seed'), seed);
  let k = I.slice(0, 32);
  let c = I.slice(32);
  for (const i of pathIdx) {
    const ser = new Uint8Array(4);
    new DataView(ser.buffer).setUint32(0, (i | H) >>> 0, false);
    I = hmac(sha512, c, concatBytes(Uint8Array.of(0), k, ser));
    k.fill(0);
    k = I.slice(0, 32);
    c = I.slice(32);
  }
  return k;
}
const seed = mnemonicToSeedSync(PHRASE);
const secret = slip10Ed25519(seed, [44, NEB_COIN_TYPE, 0, 0, 0]);
seed.fill(0);
const lockData = blake3(ed25519.getPublicKey(secret));
secret.fill(0);
const LOCK = bytesToHex(lockData);
const derived = bech32m.encode('neb', bech32m.toWords(lockData), 90);
check(derived === EXPECTED_ADDRESS, `the test phrase derives the official-wallet address here (${derived})`);

// ---------------------------------------------------------------------------
// Phase 1: the gateway
// ---------------------------------------------------------------------------

const headers = (post) => ({ ...(post ? { 'content-type': 'application/json' } : {}), ...(clientToken ? { 'X-Satori-Client': clientToken } : {}) });
let rpcId = 1;
async function nebCall(method, params = []) {
  const body = JSON.stringify({ id: rpcId++, method, params });
  if (isBroadcastBody(body)) {
    // Never reached by this script; the guard is here so a later edit cannot.
    failures++;
    throw new Error('refused: this smoke never broadcasts');
  }
  const t0 = Date.now();
  const res = await fetch(NEB, { method: 'POST', headers: headers(true), body, signal: AbortSignal.timeout(30_000) });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, ms: Date.now() - t0 };
}

try {
  const r = await nebCall('getinfo');
  const info = r.json?.result;
  check(r.status === 200 && r.json?.error === null, `getinfo answers 200 (${r.ms} ms)`);
  check(info?.network === 'mainnet', `getinfo network is mainnet (${info?.network})`);
  check(info?.chainid === NEB_CHAIN_ID, `getinfo chain id is NEB's (${String(info?.chainid).slice(0, 12)}...)`);
  check(Number.isSafeInteger(info?.blocks) && info.blocks > MIN_TIP, `getinfo height ${info?.blocks} is past ${MIN_TIP}`);
  console.log(`  node version ${info?.version}, keylocks ${info?.keylocks}`);
} catch (e) {
  fail(`gateway /neb/main does not answer (${e.message}). Nothing else can be tested before the route works.`);
}

{
  const u = await nebCall('getutxos', [LOCK, 20_000, null, null, 1]);
  const rows = u.json?.result;
  check(u.status === 200 && Array.isArray(rows), `getutxos of the test lock answers a list (HTTP ${u.status}, ${Array.isArray(rows) ? rows.length : '?'} rows)`);
  if (Array.isArray(rows)) {
    check(
      rows.every((x) => /^[0-9a-f]{64}$/.test(x?.txid) && Number.isSafeInteger(x?.amount) && x.amount >= 0 && typeof x?.coinbase === 'boolean'),
      'every utxo row has the documented shape',
    );
  }
  const l = await nebCall('getlock', [1, LOCK]);
  check(l.status === 200 && ['open', 'closed', 'key'].includes(l.json?.result?.state), `getlock answers a state (${l.json?.result?.state})`);
  const h = await fetch(`${NEB}/history/${LOCK}?type=1&limit=10`, { headers: headers(false), signal: AbortSignal.timeout(30_000) });
  let hj = null;
  try {
    hj = await h.json();
  } catch {
    /* not JSON */
  }
  if (h.status === 503) console.log('NOTE  history answered 503: the indexer is catching up (not a wallet failure)');
  else check(h.status === 200 && hj?.lock === LOCK && Array.isArray(hj?.entries) && Number.isSafeInteger(hj?.tip?.height), `history of the test lock answers (HTTP ${h.status}, tip ${hj?.tip?.height})`);
}

if (gatewayOnly) {
  console.log('SKIP  extension phase (NEB_GATEWAY_ONLY=1)');
  console.log(failures === 0 ? '\nqa:neb (gateway only) PASSED' : `\nqa:neb (gateway only) FAILED (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
}

// ---------------------------------------------------------------------------
// Phase 2: the extension
// ---------------------------------------------------------------------------

if (!existsSync(path.join(distDir, 'manifest.json'))) fail(`${distDir} has no manifest.json. Run \`npm run build:chrome\` first (or NEB_GATEWAY_ONLY=1).`);
{
  let hasNeb = false;
  const walk = (dir) => {
    for (const f of readdirSync(dir)) {
      if (hasNeb) return;
      const p = path.join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.js$/.test(f) && readFileSync(p, 'utf8').includes('/neb/')) hasNeb = true;
    }
  };
  walk(distDir);
  if (!hasNeb) fail(`${distDir} carries no NEB code (no "/neb/" in its scripts): build after the NEB wiring, or run NEB_GATEWAY_ONLY=1.`);
}
mkdirSync(shotsDir, { recursive: true });
const userDataDir = path.join(os.tmpdir(), `evrdemo-neb-${Date.now()}`);

const context = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium',
  headless: process.env.SMOKE_HEADED !== '1',
  viewport: { width: 400, height: 620 },
  args: [`--disable-extensions-except=${distDir}`, `--load-extension=${distDir}`],
});

// THE BROADCAST GUARD. Every request the context makes is inspected; one whose
// body names sendrawtransaction is aborted before it leaves and fails the run.
const broadcasts = [];
await context.route('**/*', async (route) => {
  const req = route.request();
  let body = null;
  try {
    body = req.postData();
  } catch {
    /* no body */
  }
  if (isBroadcastBody(body)) {
    broadcasts.push(req.url());
    console.log(`FAIL  a broadcast was attempted and aborted: ${req.url()}`);
    await route.abort('blockedbyclient').catch(() => {});
    return;
  }
  await route.continue().catch(() => {});
});

const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 15_000 }));
const id = new URL(sw.url()).host;

/** @type {Array<{path: string, method: string, rpc: string, token: boolean, t: number, status?: number}>} */
const nebRequests = [];
context.on('request', async (r) => {
  let body = null;
  try {
    body = r.postData();
  } catch {
    /* ignore */
  }
  // Second fence: a request the router did not see (a service worker fetch)
  // is still counted.
  if (isBroadcastBody(body) && !broadcasts.includes(r.url())) broadcasts.push(r.url());
  const url = r.url();
  if (!url.includes('/neb/')) return;
  const p = url.replace(/^https?:\/\/[^/]+/, '');
  let rpc = '';
  try {
    if (body && body.startsWith('{')) rpc = String(JSON.parse(body).method || '');
  } catch {
    /* ignore */
  }
  const rec = { path: p, method: r.method(), rpc: rpc || (p.includes('/history/') ? 'history' : p.split('?')[0]), token: false, t: Date.now() };
  try {
    rec.token = !!clientToken && (await r.allHeaders())['x-satori-client'] === clientToken;
  } catch {
    /* ignore */
  }
  nebRequests.push(rec);
  r.response()
    .then((res) => {
      rec.status = res?.status();
    })
    .catch(() => {});
});

const page = await context.newPage();
page.on('pageerror', (e) => console.log('  [pageerror]', String(e).split('\n')[0].slice(0, 160)));
const byId = (t) => page.getByTestId(t);
const shot = (name) => page.screenshot({ path: path.join(shotsDir, name) }).catch(() => {});

async function waitNebReady(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let state = '';
  while (Date.now() < deadline) {
    const el = byId(SEL.nebHome);
    if (await el.count()) {
      state = (await el.getAttribute(SEL.nebHomeStateAttr)) || '';
      if (state === 'ready' || state === 'error') return state;
    }
    await page.waitForTimeout(500);
  }
  return state || 'timeout';
}

try {
  await page.goto(`chrome-extension://${id}/index.html`);
  await byId(SEL.onboarding).waitFor({ timeout: 15_000 });
  await page.getByRole('button', { name: /Import recovery phrase/i }).click();
  await byId(SEL.importInput).waitFor({ timeout: 10_000 });
  await byId(SEL.importInput).fill(PHRASE);
  await byId(SEL.password).fill(PASSWORD);
  const confirm = byId(SEL.passwordConfirm);
  if (await confirm.count()) await confirm.fill(PASSWORD);
  await byId(SEL.importSubmit).click();
  await byId(SEL.home).waitFor({ timeout: 25_000 });
  check(true, 'seed wallet imported from the public test phrase');
  check(nebRequests.length === 0, `no NEB request before NEB is added (${nebRequests.length})`);

  // Add NEB from the chain switcher.
  await byId(SEL.chainSwitcher).click();
  const row = byId(SEL.chainOption);
  await row.waitFor({ timeout: 10_000 });
  check(true, 'the chain switcher offers NEB');
  check((await byId(SEL.chainYoung).count()) === 1, 'the NEB row carries the New chip');
  await shot('neb-switcher.png');
  await row.click();
  await byId(SEL.chainEnablePanel).waitFor({ timeout: 10_000 });
  const pw = byId(SEL.chainEnablePassword);
  if (await pw.count()) await pw.fill(PASSWORD);
  const tAdd = Date.now();
  await byId(SEL.chainEnableSubmit).click();

  // Address and balance.
  await byId(SEL.nebHome).waitFor({ timeout: 30_000 });
  const homeAddr = (await byId(SEL.address).innerText()).replace(/\s+/g, '').trim();
  check(
    homeAddr === EXPECTED_ADDRESS || (homeAddr.startsWith(EXPECTED_ADDRESS.slice(0, 8)) && homeAddr.endsWith(EXPECTED_ADDRESS.slice(-6))),
    `home shows the independently derived address: ${homeAddr}`,
  );
  const s1 = await waitNebReady(60_000);
  check(s1 === 'ready', `the balance read completes through the gateway (state ${s1}, ${Math.round((Date.now() - tAdd) / 1000)} s)`);
  if (s1 !== 'ready' && (await byId(SEL.nebError).count())) console.log(`  error shown: ${(await byId(SEL.nebError).innerText()).slice(0, 160)}`);
  const bal = byId(SEL.nebBalance);
  const spendable = (await bal.count()) ? await bal.getAttribute(SEL.nebBalanceSpendableAttr) : null;
  const maturing = (await bal.count()) ? await bal.getAttribute(SEL.nebBalanceMaturingAttr) : null;
  check(/^[0-9]+$/.test(spendable ?? '') && /^[0-9]+$/.test(maturing ?? ''), `the balance is a number (spendable ${spendable}, maturing ${maturing} base units)`);
  const firstOps = [...new Set(nebRequests.filter((r) => r.t >= tAdd).map((r) => r.rpc))].sort().join(', ');
  check(['getinfo', 'getutxos', 'getlock'].every((op) => firstOps.includes(op)), `a refresh made the read calls (${firstOps})`);
  await shot('neb-home.png');

  // Activity.
  await byId(SEL.tabActivity).click();
  await byId(SEL.activityList).waitFor({ timeout: 10_000 });
  for (let i = 0; i < 60 && (await byId(SEL.activityLoading).count()); i++) await page.waitForTimeout(500);
  await page.waitForTimeout(1_000);
  const actErr = (await byId(SEL.nebActivityError).count()) + (await byId(SEL.activityList).locator(SEL.dangerBanner).count());
  check((await byId(SEL.activityLoading).count()) === 0, 'Activity finished loading');
  check(actErr === 0, `Activity shows no error banner${actErr ? `: ${(await page.locator(`${SEL.dangerBanner}, [data-testid="${SEL.nebActivityError}"]`).first().innerText()).slice(0, 120)}` : ''}`);
  check(nebRequests.some((r) => r.rpc === 'history'), 'Activity read the history route');
  await shot('neb-activity.png');
  if (await byId(SEL.tabAssets).count()) await byId(SEL.tabAssets).click();

  // Receive.
  await byId(SEL.receiveButton).click();
  await byId(SEL.nebReceive).waitFor({ timeout: 10_000 });
  const recv = (await byId(SEL.nebReceiveAddress).innerText()).replace(/\s+/g, '').trim();
  check(recv === EXPECTED_ADDRESS, `Receive shows the address in full: ${recv}`);
  await shot('neb-receive.png');
  await page.getByRole('button', { name: 'Back' }).first().click({ timeout: 10_000 }).catch(() => {});

  // Transport rules.
  check(nebRequests.length > 0, `${nebRequests.length} requests went to ${gateway}/neb/main`);
  const untagged = nebRequests.filter((r) => !r.token);
  check(untagged.length === 0, `every /neb/ request carried X-Satori-Client${untagged.length ? `: missing on ${untagged[0].path}` : ''}`);
  check(nebRequests.every((r) => r.path.startsWith('/neb/main')), 'every NEB request used the main set prefix');
  const refused = nebRequests.filter((r) => r.status && r.status >= 400 && !(r.rpc === 'history' && r.status === 503));
  check(refused.length === 0, `the gateway accepted every call${refused.length ? `: ${refused.map((r) => `${r.rpc} ${r.status}`).join('; ')}` : ''}`);
  const agg = {};
  for (const r of nebRequests) agg[r.rpc] = (agg[r.rpc] || 0) + 1;
  console.log('\nGateway calls this run (extension):');
  for (const [k, n] of Object.entries(agg).sort()) console.log(`  ${String(n).padStart(3)}  ${k}`);
} catch (e) {
  failures++;
  console.log('FAIL  smoke aborted:', String(e?.message || e).split('\n')[0]);
  await shot('neb-smoke-failure.png');
} finally {
  check(broadcasts.length === 0, `nothing was broadcast (${broadcasts.length} sendrawtransaction request${broadcasts.length === 1 ? '' : 's'} blocked)`);
  await context.close();
}

console.log(failures === 0 ? '\nqa:neb PASSED' : `\nqa:neb FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
