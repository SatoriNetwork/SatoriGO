// The paths on which the section asks the wallet to sign, pressed by run.mjs where MAIN_PATHS_FORK names a local fork of
// Base: Stake's Sign screen, Reject, Back, the lock in the middle of a request, and the yes.
//
// The fork is one anvil (chain id 8453). MAIN_PATHS_FORK is its address from this machine; the phone reaches it as
// http://127.0.0.1:8545, by `adb reverse`, so anvil listens on port 8545 where adb's server runs. The app under test is
// a trial build that reads Base from there and from nowhere else: the wallet's Base RPC is fixed at build time
// (src/services/chain/evm/chains.ts, built with EVM_GATEWAY_URL empty), its page may connect to http only where
// vite.config.ts's connect-src says so, Android allows plain http only where the manifest says so, and the section's
// Settings takes an https address only (checkRpcSetting). Those four are changed for that build and never committed.
//
// Nothing goes to a real chain: the yes is pressed only after both sides have shown a balance that the fork alone has.
import { randomBytes } from 'node:crypto';

const APP_RPC = 'http://127.0.0.1:8545';
const REAL_RPC = 'https://mainnet.base.org';
const DECLINED = 'Declined in the wallet app.';
const WALLET_ETH = '1.2345';
/** The app password of the throwaway wallet: a wallet with none has no lock where the phone has none. */
export const PASSWORD = `trial-${randomBytes(4).toString('hex')}`;

const wei = (eth) => `0x${(BigInt(Math.round(Number(eth) * 1e6)) * 10n ** 12n).toString(16)}`;

async function rpc(url, method, params = []) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    .catch((err) => { throw new Error(`${method} at ${new URL(url).host}: ${err.cause?.code ?? err.message}`); });
  const said = await res.json();
  if (said.error) throw new Error(`${method}: ${said.error.message}`);
  return said.result;
}

export async function signRows(h, FORK) {
  const { row, until, press, look, scrollTo, keep, tap, key, sh, adbBytes, sleep, own, byId, byText, holds, sectionUp,
    walletUp, textsOf, wallet } = h;
  const fork = (method, params) => rpc(FORK, method, params);
  const nonce = async (address, url = FORK) => Number(await rpc(url, 'eth_getTransactionCount', [address, 'latest']));
  let proven = false; // both sides have shown the fork's balance

  const shownIn = (ns) => ns.filter((n) => n.h > 5).map((n) => n.text).filter(Boolean);
  const onSheet = (ns) => !sectionUp(ns) && !!byText(ns, 'Reject') && ns;
  const stakeButton = (ns) => byId(ns, 'base-stake');
  const said = (ns) => byId(ns, 'base-action-error')?.text ?? textsOf(ns).find((t) => t === DECLINED);

  /** The section's Wallet page, from wherever an earlier row ended. */
  async function onStakePage() {
    if (!sectionUp(await look())) await press('the Satori tab', (ns) => byText(ns, 'Satori Network'));
    await until('the section', sectionUp, 30);
    if (byId(await look(), 'page-wallet')) return;
    await press('Menu', (ns) => byId(ns, 'tab-menu'));
    await press('Wallet in the Menu', (ns) => byId(ns, 'tab-wallet'));
    await until('its Wallet page', (ns) => byId(ns, 'page-wallet'), 30);
  }
  /** Stake pressed: the alias's own steps go by themselves, then the wallet's Sign screen is up. */
  async function stake() {
    await onStakePage();
    const button = await scrollTo('Stake with this app', stakeButton);
    const at = button.y;
    tap(button);
    await until("the wallet's Sign screen", onSheet, 180);
    await sleep(2);
    return { at, ns: await look() };
  }
  /** The section is back where the request was made, with the wallet's refusal on the card. */
  async function backDeclined(at) {
    await until(`the section back, saying ${DECLINED}`, (n) => sectionUp(n) && !byText(n, 'Reject') && said(n) && n, 60);
    await sleep(2);
    const now = await look();
    const wrong = [];
    if (!byId(now, 'page-wallet')) wrong.push('not on the Wallet page');
    if (said(now) !== DECLINED) wrong.push(`the card says '${said(now)}'`);
    if (stakeButton(now)?.y !== at) wrong.push(`Stake stood at y ${at}, now ${stakeButton(now)?.y ?? 'not there'}`);
    if (await nonce(wallet.address) !== 0) wrong.push('the wallet has sent a transaction');
    if (wrong.length) throw new Error(wrong.join('; '));
    return `the Wallet page again, scrolled as before, '${said(now)}', the wallet's nonce on the fork still 0`;
  }

  await row('s0-fork', 's0 both sides read the fork, and no other chain', async () => {
    const client = await fork('web3_clientVersion');
    if (!/anvil/i.test(client) || Number(await fork('eth_chainId')) !== 8453) throw new Error(`not an anvil fork of Base: ${client}`);
    for (const who of [wallet.address, wallet.aliasAddress]) {
      if (BigInt(await rpc(REAL_RPC, 'eth_getBalance', [who, 'latest'])) !== 0n || await nonce(who, REAL_RPC) !== 0) {
        throw new Error(`${who} is not an empty account on the real chain`);
      }
    }
    await fork('anvil_setBalance', [wallet.address, wei(WALLET_ETH)]);
    await fork('anvil_setBalance', [wallet.aliasAddress, wei('0.0321')]);
    adbBytes(['reverse', 'tcp:8545', 'tcp:8545']);

    // the section's RPC, typed into its Settings
    await press('Menu', (ns) => byId(ns, 'tab-menu'));
    await press('Settings in the Menu', (ns) => byId(ns, 'tab-settings'));
    await until('its Settings', (ns) => byId(ns, 'page-settings'), 30);
    tap(await scrollTo('the Advanced fold', (ns) => own(ns).find((n) => n.text.startsWith('Advanced')), 20));
    await sleep(1);
    const field = await scrollTo('the Base RPC field', (ns) => {
      const label = own(ns).find((n) => n.text === 'Base RPC');
      return label && own(ns).find((n) => n.cls.includes('EditText') && n.top >= label.top);
    }, 20);
    // no Back to put a keyboard away here or below: where none is drawn, Back leaves the page, or says no to the sheet
    if (field.text !== APP_RPC) {
      tap(field);
      await sleep(1);
      sh(`input text '${APP_RPC}'`);
      await sleep(1);
    }
    tap(await scrollTo('Save Base settings', (ns) => byText(own(ns), 'Save Base settings')));
    await sleep(3);
    const saved = await look();
    if (byId(saved, 'base-rpc-error')) throw new Error(`the section refused the RPC: ${byId(saved, 'base-rpc-error').text}`);

    await press('Menu', (ns) => byId(ns, 'tab-menu'));
    await press('Wallet in the Menu', (ns) => byId(ns, 'tab-wallet'));
    await until('its Wallet page', (ns) => byId(ns, 'page-wallet'), 30);
    const inSection = await scrollTo("the fork's balance on the section's page", (ns) => holds(own(ns), WALLET_ETH));
    keep('s0-section-balance', await look());
    await scrollTo('Details', (ns) => own(ns).find((n) => n.text === 'Details'), 20).then(tap);
    await sleep(1);
    const line = await scrollTo('the RPC line', (ns) => holds(own(ns), '127.0.0.1:8545'), 6);
    keep('s0-section-rpc', await look());

    // the wallet's own: its Home shows what the fork alone says this account holds
    await press('Wallet', (ns) => byId(ns, 'tab-app-wallet'));
    await until('the wallet', walletUp, 30);
    const inWallet = await until("the fork's balance in the wallet", (ns) => holds(ns, WALLET_ETH), 120);
    proven = true;
    return `${client.split('/')[0]}; both accounts empty on the real chain; the section: '${inSection.text}', RPC '${line.text}'; the wallet: '${inWallet.text}'`;
  }, { needed: true });

  let at;
  await row('s1-sheet', 's1 Stake shows the Sign screen', async () => {
    const before = await nonce(wallet.aliasAddress);
    const asked = await stake();
    at = asked.at;
    const reads = shownIn(asked.ns);
    if (!reads.includes('Satori')) throw new Error(`no line reading 'Satori': ${reads.join(' | ')}`);
    return `the alias sent ${await nonce(wallet.aliasAddress) - before} of its own on the fork first; the screen reads: ${reads.slice(reads.indexOf('Confirm transaction')).join(' | ')}`;
  }, { needed: true });

  await row('s2-reject', 's2 Reject', async () => {
    tap(byText(await look(), 'Reject'));
    return backDeclined(at);
  });

  await row('s3-back', "s3 Android's Back in the middle of a request", async () => {
    const asked = await stake();
    at = asked.at;
    key(4);
    return backDeclined(at);
  });

  await row('s4-lock', 's4 the lock in the middle of a request', async () => {
    // the wallet's own Auto-lock, at its shortest
    if (sectionUp(await look())) await press('Wallet', (ns) => byId(ns, 'tab-app-wallet'));
    await until('the wallet', walletUp, 30);
    await press("the wallet's Settings", (ns) => byText(ns, 'Settings'));
    tap(await scrollTo("its Security", (ns) => ns.find((n) => n.h > 5 && /auto-lock, recovery/.test(n.text)), 8));
    await sleep(2);
    await scrollTo('Auto-lock', (ns) => ns.find((n) => n.h > 5 && n.text === 'Auto-lock'), 30);
    tap(await until('its choice', (ns) => ns.find((n) => n.h > 5 && n.text === 'Auto-lock after inactivity'), 10));
    await press('1 minute', (ns) => byText(ns, '1 minute'), 20);
    await sleep(1);
    await stake();
    // past its first step, so that "anew" shows: what was reviewed before the lock is not what comes back
    tap(byText(await look(), 'Review'));
    await scrollTo('Confirm & Send', (ns) => byText(ns, 'Confirm & Send'), 8);
    keep('s4-reviewed', await look());
    const from = Date.now();
    await sleep(65); // nothing is touched
    const locked = await until('the lock screen', (ns) => !byText(ns, 'Reject') && ns.some((n) => n.web && n.cls.includes('EditText')) && ns, 90);
    const after = Math.round((Date.now() - from) / 1000);
    keep('s4-locked', locked);
    if (await nonce(wallet.address) !== 0) throw new Error('the wallet has sent a transaction');
    tap(locked.find((n) => n.web && n.cls.includes('EditText')));
    await sleep(1);
    sh(`input text ${PASSWORD}; input keyevent 66`);
    // the section's tab is still the one the wallet is on, so the request is shown again with the wallet's opening
    await until('the Sign screen anew', onSheet, 60);
    await sleep(2);
    const ns = await look();
    if (byText(ns, 'Confirm & Send') || !byText(ns, 'Review')) throw new Error(`not at its first step again: ${shownIn(ns).join(' | ')}`);
    return `locked ${after} s after the review, the lock screen alone; unlocked: the Sign screen at its first step again (Review, the fee not yet shown), the wallet's nonce still 0`;
  });

  await row('s5-approve', 's5 the yes', async () => {
    if (!proven) throw new Error('not pressed: the two sides were not both seen on the fork');
    if (!onSheet(await look())) await stake(); // the lock row did not leave a request up
    tap(await scrollTo('Review', (n) => byText(n, 'Review'), 6));
    const confirm = await scrollTo('Confirm & Send', (n) => byText(n, 'Confirm & Send'), 8);
    await sleep(2); // the first second of a yes takes no press
    keep('s5-review', await look());
    if (await nonce(wallet.address) !== 0) throw new Error('the wallet sent before the yes');
    const from = Number(await fork('eth_blockNumber'));
    tap(confirm);
    const staked = await until('the page saying staked', (n) => sectionUp(n) && !byText(n, 'Confirm & Send')
      && own(n).find((x) => /^Staked: .* with this app/.test(x.text)), 180);
    let sent;
    for (let n = Number(await fork('eth_blockNumber')); n > from && !sent; n--) {
      const block = await fork('eth_getBlockByNumber', [`0x${n.toString(16)}`, true]);
      sent = block.transactions.find((t) => t.from.toLowerCase() === wallet.address.toLowerCase());
    }
    if (!sent) throw new Error('no transaction of the wallet in the fork\'s blocks');
    const receipt = await fork('eth_getTransactionReceipt', [sent.hash]);
    if (receipt.status !== '0x1') throw new Error(`the transaction failed on the fork: ${sent.hash}`);
    if (await rpc(REAL_RPC, 'eth_getTransactionByHash', [sent.hash]) !== null || await nonce(wallet.address, REAL_RPC) !== 0) {
      throw new Error('THE TRANSACTION IS ON THE REAL CHAIN');
    }
    return `mined on the fork in block ${Number(receipt.blockNumber)} (${sent.hash.slice(0, 10)}, to ${sent.to}); the real chain does not have it; the page: '${staked.text}'; unstake offered: ${!!byId(await look(), 'base-unstake')}`;
  });
}
