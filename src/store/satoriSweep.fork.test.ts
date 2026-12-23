// The sweep against Satori's own contracts, on a local fork of Base: the wallet's own words, keys,
// signing and send path, through the store. Nothing is broadcast on a real chain.
//
// Opt-in only, with an anvil of your own:
//   anvil --fork-url https://mainnet.base.org --port 8633
//   SATORI_SWEEP_FORK=http://127.0.0.1:8633 npx vitest run src/store/satoriSweep.fork.test.ts

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';

vi.mock('../services/chain/engine', async (original) => ({
  ...(await original<typeof import('../services/chain/engine')>()),
  loadEvmModules: async () => await import('../services/chain/evm'),
}));

import type { WalletEntry } from '../services/chain/liveWallet';
import {
  SATORI_REWARD_CONTRACTS,
  createEvmProvider,
  decodeUint256,
  encodeAirdropAllocation,
  encodeAllowance,
  encodeBalanceOf,
  encodeClaimableAirdrop,
  encodePermitNonces,
  evmChainByKey,
  fromQuantity,
  publicKeyToEvmAddress,
  selector,
  toQuantity,
} from '../services/chain/evm';
import { SATORI_BASE_TOKEN } from '../services/assetNotes';
import { MemoryStorageAdapter, setStorageForTests } from '../services/storage';
import { resetEvmProvidersForTests } from './evmBalances';
import { resetUnansweredEvmSendsForTests } from './evmSend';

const FORK = process.env.SATORI_SWEEP_FORK;
const real = globalThis.fetch;
const ONE = 10n ** 18n;
const HUB = '0xfaA25B4361Fe7F6b2FAb60308888091A6293991A';
const word = (v: bigint | string) => (typeof v === 'string' ? v.slice(2).toLowerCase() : v.toString(16)).padStart(64, '0');
const log = (...parts: unknown[]) => process.stdout.write(`>> ${parts.join(' ')}\n`);
const sat = (v: bigint) => `${Number(v) / 1e18}`;

describe.skipIf(!FORK)('the sweep on a fork of Base (SATORI_SWEEP_FORK)', () => {
  const { rpc } = createEvmProvider(evmChainByKey('base')!, { rpc: { endpoints: [FORK ?? ''] } });
  let mod: typeof import('./liveStore');
  let me = '';
  /** The keys of the test: owed; owed and holding; owed and locked. */
  let owed = '', holding = '', locked = '';
  const state = () => mod.useLiveStore.getState();
  const read = async (to: string, data: string) => decodeUint256(await rpc.call<string>('eth_call', [{ to, data }, 'latest']));
  const held = (who: string) => read(SATORI_BASE_TOKEN, encodeBalanceOf(who));
  const claimable = (who: string) => read(SATORI_REWARD_CONTRACTS.airdrop, encodeClaimableAirdrop(who));
  const eth = async (who: string) => fromQuantity(await rpc.call('eth_getBalance', [who, 'latest']));
  const give = (who: string, wei: bigint) => rpc.call('anvil_setBalance', [who, toQuantity(wei)]);

  /** Sent as `from`, whoever's it is: the fork takes it. */
  async function as(from: string, to: string, data: string) {
    await rpc.call('anvil_impersonateAccount', [from]);
    await give(from, ONE);
    const hash = await rpc.call<string>('eth_sendTransaction', [{ from, to, data, gas: '0x2dc6c0' }]);
    await rpc.call('anvil_stopImpersonatingAccount', [from]);
    const receipt = await vi.waitFor(async () => {
      const r = await rpc.call<{ status: string } | null>('eth_getTransactionReceipt', [hash]);
      if (!r) throw new Error('not mined');
      return r;
    }, 10_000);
    expect(receipt.status).toBe('0x1');
  }

  /** An allotment, as the airdrop's own loader writes it. */
  async function allot(who: string, amount: bigint) {
    await as(AUTHORITY, SATORI_REWARD_CONTRACTS.airdrop, `${LOAD}${word(64n)}${word(128n)}${word(1n)}${word(who)}${word(1n)}${word(amount)}`);
  }
  let AUTHORITY = '';
  let LOAD = '';

  async function table(when: string) {
    log(when);
    for (const [name, who] of [['open account', me], ['owed', owed], ['owed + holding', holding], ['owed + locked', locked]] as const) {
      log(`   ${name.padEnd(15)} owed ${sat(await claimable(who)).padEnd(6)} held ${sat(await held(who)).padEnd(6)} ETH ${Number(await eth(who)) / 1e18}`);
    }
  }
  const press = async () => {
    const plan = await state().planSatoriSweep();
    if (!plan) throw new Error(state().satoriRewards.sweep.error ?? 'no plan');
    state().arm(true);
    await state().confirmSatoriSweep();
    return plan;
  };

  beforeAll(async () => {
    LOAD = selector('loadAirdropBatch(address[],uint256[])');
    AUTHORITY = `0x${(await rpc.call<string>('eth_call', [{ to: SATORI_REWARD_CONTRACTS.airdrop, data: selector('airdropAuthority()') }, 'latest'])).slice(-40)}`;
    mod = await import('./liveStore');
  });

  beforeEach(async () => {
    const words = generateMnemonic(wordlist);
    const root = HDKey.fromMasterSeed(mnemonicToSeedSync(words));
    const at = (rest: string) => publicKeyToEvmAddress(root.derive(`m/44'/175'/0'/${rest}`).publicKey!);
    [owed, holding, locked] = [at('0/0'), at('0/3'), at('1/1')];
    const storage = new MemoryStorageAdapter();
    setStorageForTests(storage);
    resetEvmProvidersForTests();
    resetUnansweredEvmSendsForTests();
    // Every Base node of the wallet is the fork. The server only names the contracts.
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/v1/base/config')) return new Response(JSON.stringify(SATORI_REWARD_CONTRACTS));
      if (init?.method !== 'POST' || !String(init.body).includes('jsonrpc')) return new Response('{}', { status: 404 });
      if (offline) throw new TypeError('Failed to fetch');
      const answer = await real(FORK!, { method: 'POST', body: init.body, headers: { 'content-type': 'application/json' } });
      const text = await answer.text();
      if (String(init.body).includes('eth_sendRawTransaction')) {
        sent++;
        // Taken by the node, its answer lost, and the network gone with it.
        offline = sent === cutAfter;
        if (offline) throw new TypeError('Failed to fetch');
      }
      return new Response(text);
    });
    sent = 0;
    cutAfter = 0;
    offline = false;
    await state().resetLiveWallet();
    await state().init();
    await mod.liveService().import(words, '', 'mainnet', 'Evrmore');
    const store = (await storage.get<{ wallets: WalletEntry[] }>('liveWallets'))!;
    Object.assign(store.wallets[0], { addressCount: 4, changeCount: 2 });
    await storage.set('liveWallets', store);
    await state().importWallet(words, '', 'Base', 'evm:base');
    await vi.waitFor(() => expect(state().evm.activeChainKey).toBe('base'), 10_000);
    state().stopAutoRefresh();
    me = state().address!;
    // anvil makes up a tip of 1 gwei, a hundred times Base's own price.
    await give(me, ONE / 200n);

    await allot(owed, 5n * ONE);
    await allot(holding, 7n * ONE);
    await allot(locked, 3n * ONE);
    const [accrue, mint, lock] = ['accrueRewards(uint256)', 'rewardMint(address,uint256)', 'setLock(address,uint8,uint24)'].map(selector);
    await as(HUB, SATORI_BASE_TOKEN, `${accrue}${word(ONE)}`);
    await as(HUB, SATORI_BASE_TOKEN, `${mint}${word(holding)}${word(ONE)}`);
    await as(HUB, SATORI_BASE_TOKEN, `${lock}${word(locked)}${word(0n)}${word(BigInt(Math.floor(Date.now() / 86_400_000)) + 3n)}`);
  }, 60_000);

  let sent = 0;
  let cutAfter = 0;
  let offline = false;

  it('three keys owed, one of them holding, one locked', async () => {
    await table('BEFORE');
    const start = await eth(me);
    const plan = await press();
    await table('AFTER');
    log(`plan: ${plan.transactions} transactions, ${sat(plan.amountBase)} SATORI, fee ${Number(plan.feeBase) / 1e18} to ${Number(plan.maxFeeBase) / 1e18} ETH, locked ${sat(plan.locked[0].amountBase)}`);
    const nonce = fromQuantity(await rpc.call('eth_getTransactionCount', [me, 'latest']));
    log(`sent ${nonce} transactions, ETH spent ${Number(start - (await eth(me))) / 1e18}`);
    let gas = 0n;
    let block = await rpc.call<{ transactions: { from: string; hash: string }[]; number: string }>('eth_getBlockByNumber', ['latest', true]);
    for (let n = 0n; n < nonce; ) {
      for (const tx of block.transactions) {
        if (tx.from.toLowerCase() !== me.toLowerCase()) continue;
        const r = await rpc.call<{ gasUsed: string; to: string }>('eth_getTransactionReceipt', [tx.hash]);
        log(`   gas ${fromQuantity(r.gasUsed)} to ${r.to}`);
        gas += fromQuantity(r.gasUsed);
        n++;
      }
      block = await rpc.call('eth_getBlockByNumber', [toQuantity(fromQuantity(block.number) - 1n), true]);
    }
    log(`gas in all ${gas}`);

    expect(plan).toMatchObject({ transactions: 5, amountBase: 13n * ONE, unread: [], shortfall: null });
    expect(nonce).toBe(5n);
    expect(await held(me)).toBe(13n * ONE);
    expect([await held(owed), await held(holding), await claimable(owed), await claimable(holding)]).toEqual([0n, 0n, 0n, 0n]);
    // Claimed to itself, and there until the lock ends.
    expect(await held(locked)).toBe(3n * ONE);
    expect(await read(SATORI_REWARD_CONTRACTS.airdrop, encodeAirdropAllocation(owed))).toBe(5n * ONE);
    expect(await Promise.all([owed, holding, locked].map(eth))).toEqual([0n, 0n, 0n]);
    expect(start - (await eth(me))).toBeLessThanOrEqual(plan.feeBase);
  }, 60_000);

  it.each([
    [1, 'the claim'],
    [2, 'a permit'],
  ])('cut off right after transaction %i, %s, and pressed again: each thing is done once', async (count, name) => {
    cutAfter = count;
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], shouldAdvanceTime: true, advanceTimeDelta: 20 });
    let over = false;
    const run = press().finally(() => (over = true));
    const failed = expect(run).rejects.toThrow();
    while (!over) {
      // The clock runs fast only once the line is cut: before that a real node is being waited for.
      if (offline) await vi.advanceTimersByTimeAsync(500);
      await new Promise((r) => setImmediate(r));
    }
    await failed;
    vi.useRealTimers();
    log(`CUT after ${name}: "${state().satoriRewards.sweep.error}"`);
    offline = false;
    cutAfter = 0;
    await table('   then');
    const allowed = await read(SATORI_BASE_TOKEN, encodeAllowance(owed, me));
    expect(allowed).toBe(count === 2 ? 5n * ONE : 0n);
    const plan = await press();
    const nonce = fromQuantity(await rpc.call('eth_getTransactionCount', [me, 'latest']));
    log(`PRESSED AGAIN: ${plan.transactions} transactions more, ${nonce} in all; open account holds ${sat(await held(me))}`);
    expect(plan.transactions).toBe(5 - count);
    expect(nonce).toBe(5n);
    expect(await held(me)).toBe(13n * ONE);
    // One permit for each key, ever.
    for (const key of [owed, holding]) expect(await read(SATORI_BASE_TOKEN, encodePermitNonces(key))).toBe(1n);
  }, 60_000);
});
