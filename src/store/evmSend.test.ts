// evmSend.ts end to end THROUGH THE REAL EVM MODULES against a fake Base node:
// build a plan (fees at every level with the L1 surcharge, caps, balances),
// then broadcast it (gate, caps, nonce, sign, eth_sendRawTransaction, nonce
// bookkeeping). No network; the engine's flag-guarded import is mocked to
// return the barrel.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

const hoisted = vi.hoisted(() => ({ evmEnabled: true }));

vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return {
    ...actual,
    loadEvmModules: async () => (hoisted.evmEnabled ? await import('../services/chain/evm') : null),
  };
});

import { broadcastEvmPlan, buildEvmSendPlan, resetUnansweredEvmSendsForTests, satoriLockText, withEvmFeeLevel, resolveEvmSendAsset } from './evmSend';
import { lossyNode } from '../test/lossyNode';
import { EvmWalletDataProvider, createEvmRpcClient, evmChainByKey, signTx, decodeSignedTx, EvmNonceTracker, encodeTransfer, privateKeyToEvmKey, toHexData } from '../services/chain/evm';
import type { EvmChainInfo } from './evmChains';
import type { LiveAssetBalance } from '../services/chain/electrumProvider';

const FROM = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const FROM_KEY = hexToBytes('1ab42cc412b618bdea3a599e3c9bae199ebf030895b039e9db1e30dafb12b727');
const TO = '0x3535353535353535353535353535353535353535';
const OTHER_TO = '0x4545454545454545454545454545454545454545';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const ORACLE = '0x420000000000000000000000000000000000000f';

const BASE: EvmChainInfo = {
  key: 'base',
  chainId: 8453,
  displayName: 'Base',
  nativeTicker: 'ETH',
  nativeDecimals: 18,
  explorerTxUrl: 'https://basescan.org/tx/{txid}',
  homepage: 'https://example.test',
  young: false,
  recentlyAdded: false,
  feeModel: 'eip1559',
  l1DataFee: true,
  indexer: null,
  alchemy: false,
  trustWalletChain: null,
  tokenListSlug: null,
  defaultTokens: [{ address: USDC, symbol: 'USDC', decimals: 6 }],
};

const ASSETS: LiveAssetBalance[] = [
  { name: 'ETH', amountBase: 10n ** 16n, scale: 18, decimals: 18, isNative: true }, // 0.01 ETH
  { name: 'USDC', amountBase: 5_000_000n, scale: 6, decimals: 6, isNative: false }, // 5 USDC
];

const word = (hex: string) => hex.padStart(64, '0');

interface Req { id: number; method: string; params: unknown[] }

/** A scripted Base node: chain id, fee market, gas estimate, L1 oracle, nonce
 *  and broadcast, all by METHOD; every request is recorded. */
function fakeBase(opts: { pending?: () => bigint; estimateReverts?: boolean; sendRejects?: boolean; gasPriceWei?: bigint; satoriLockRound?: bigint; estimateError?: string } = {}) {
  const seen: Req[] = [];
  const baseFee = '0x4c4b40'; // 5,000,000 wei
  const answer = (req: Req): Record<string, unknown> => {
    seen.push(req);
    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id, result });
    const err = (message: string, code = 3) => ({ jsonrpc: '2.0', id: req.id, error: { code, message } });
    switch (req.method) {
      case 'eth_chainId':
        return ok('0x2105');
      case 'eth_estimateGas':
        if (opts.estimateError) return err(opts.estimateError, -32003);
        return opts.estimateReverts ? err('execution reverted: ERC20: transfer amount exceeds balance') : ok('0x5208');
      case 'eth_feeHistory':
        return ok({
          baseFeePerGas: [baseFee, baseFee, baseFee, baseFee, baseFee, baseFee],
          reward: Array.from({ length: 5 }, () => ['0xf4240', '0x10c8e0', '0x2dc6c0']),
        });
      case 'eth_gasPrice':
        return ok('0x' + (opts.gasPriceWei ?? 6_000_000n).toString(16));
      case 'eth_call': {
        const call = req.params[0] as { to: string; data: string };
        if (call.to.toLowerCase() === ORACLE) return ok('0x' + word('2f0d')); // 12045 wei L1 fee
        if (opts.satoriLockRound !== undefined && call.data.startsWith('0x481d7b10')) return ok('0x' + word(opts.satoriLockRound.toString(16)));
        return err('execution reverted');
      }
      case 'eth_getTransactionCount':
        return ok('0x' + (opts.pending ? opts.pending() : 7n).toString(16));
      case 'eth_getTransactionReceipt':
        return ok(null);
      case 'eth_sendRawTransaction': {
        if (opts.sendRejects) return err('nonce too low', -32000);
        const raw = hexToBytes((req.params[0] as string).slice(2));
        return ok('0x' + bytesToHex(keccak_256(raw)));
      }
      default:
        return err('method not found', -32601);
    }
  };
  const fetchImpl = async (_url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as Req | Req[];
    const out = Array.isArray(body) ? body.map(answer) : answer(body);
    return new Response(JSON.stringify(out), { status: 200 });
  };
  const node = lossyNode(fetchImpl);
  const provider = new EvmWalletDataProvider(createEvmRpcClient(evmChainByKey('base')!, { fetchImpl: node.fetch }));
  return { provider, seen, node, fetchImpl };
}

const sign = (request: Parameters<typeof signTx>[0]) => signTx(request, FROM_KEY);
/** A second account's key. */
const OTHER_KEY = new Uint8Array(32).fill(7);

beforeEach(() => {
  hoisted.evmEnabled = true;
  resetUnansweredEvmSendsForTests();
});

describe('buildEvmSendPlan', () => {
  it('1. native ETH on Base: three priced levels, the L1 surcharge, an unsigned {to,value,data,gas} and no shortfall', async () => {
    const { provider, seen } = fakeBase();
    const plan = await buildEvmSendPlan({
      provider,
      chain: BASE,
      from: FROM,
      assets: ASSETS,
      input: { to: TO.toLowerCase(), amountText: '0.001', assetId: 'ETH' },
    });
    expect(plan.to).toBe(TO);
    expect(plan.asset).toEqual({ kind: 'native', ticker: 'ETH', decimals: 18 });
    expect(plan.amountBase).toBe(10n ** 15n);
    expect(plan.level).toBe('normal');
    expect(plan.quote.l1DataFee).toBe(12045n);
    expect(plan.quote.gasLimit).toBe(25200n);
    expect(plan.quote.fee).toEqual({ type: 'eip1559', maxFeePerGas: 11_100_000n, maxPriorityFeePerGas: 1_100_000n });
    expect(plan.quote.maxTotal).toBe(25200n * 11_100_000n + 12045n);
    expect(plan.quotes.slow.fee).toMatchObject({ maxPriorityFeePerGas: 1_000_000n });
    expect(plan.quotes.fast.fee).toMatchObject({ maxPriorityFeePerGas: 3_000_000n });
    expect(plan.unsigned).toEqual({
      chainId: 8453,
      to: TO,
      value: 10n ** 15n,
      data: new Uint8Array(),
      gasLimit: 25200n,
      fee: plan.quote.fee,
    });
    expect(plan.shortfall).toBe(null);
    expect(plan.capRefusal).toBe(null);
    // The gas estimate was asked for THIS transaction.
    const est = seen.find((r) => r.method === 'eth_estimateGas')!.params[0] as Record<string, string>;
    expect(est.from.toLowerCase()).toBe(FROM.toLowerCase());
    expect(est.to.toLowerCase()).toBe(TO.toLowerCase());
    expect(est.value).toBe('0x38d7ea4c68000');
  });

  it('2. USDC on Base: a zero-value call to the contract carrying transfer(to, amount) calldata', async () => {
    const { provider } = fakeBase();
    const plan = await buildEvmSendPlan({
      provider,
      chain: BASE,
      from: FROM,
      assets: ASSETS,
      input: { to: TO, amountText: '1.5', assetId: USDC, level: 'fast' },
    });
    expect(plan.asset).toEqual({ kind: 'token', address: USDC, symbol: 'USDC', decimals: 6 });
    expect(plan.amountBase).toBe(1_500_000n);
    expect(plan.unsigned.to).toBe(USDC);
    expect(plan.unsigned.value).toBe(0n);
    expect(toHexData(plan.unsigned.data)).toBe(toHexData(encodeTransfer(TO, 1_500_000n)));
    expect(plan.level).toBe('fast');
    expect(plan.shortfall).toBe(null);
  });

  it('3. shortfalls: amount + max fee above the native balance; token amount above the token balance; no gas for a token', async () => {
    const { provider } = fakeBase();
    const tooMuch = await buildEvmSendPlan({ provider, chain: BASE, from: FROM, assets: ASSETS, input: { to: TO, amountText: '0.01', assetId: 'ETH' } });
    expect(tooMuch.shortfall).toMatch(/Not enough ETH/);
    const tooManyTokens = await buildEvmSendPlan({ provider, chain: BASE, from: FROM, assets: ASSETS, input: { to: TO, amountText: '6', assetId: USDC } });
    expect(tooManyTokens.shortfall).toMatch(/Not enough USDC/);
    const noGas = await buildEvmSendPlan({
      provider,
      chain: BASE,
      from: FROM,
      assets: [{ ...ASSETS[0], amountBase: 0n }, ASSETS[1]],
      input: { to: TO, amountText: '1', assetId: USDC },
    });
    expect(noGas.shortfall).toMatch(/Not enough ETH to pay the network fee/);
  });

  it('4. refusals before any node call: bad address, unknown asset, bad amount', async () => {
    const { provider, seen } = fakeBase();
    const base = { provider, chain: BASE, from: FROM, assets: ASSETS };
    await expect(buildEvmSendPlan({ ...base, input: { to: '0x1234', amountText: '1', assetId: 'ETH' } })).rejects.toMatchObject({ code: 'invalid-address' });
    // Wrong-checksum mixed case is a typo, not an address.
    await expect(buildEvmSendPlan({ ...base, input: { to: '0x9858EfFD232B4033E47d90003D41EC34EcaEda9A', amountText: '1', assetId: 'ETH' } })).rejects.toMatchObject({ code: 'invalid-address' });
    await expect(buildEvmSendPlan({ ...base, input: { to: TO, amountText: '1', assetId: 'DOGE' } })).rejects.toMatchObject({ code: 'unknown-asset' });
    await expect(buildEvmSendPlan({ ...base, input: { to: TO, amountText: '0', assetId: 'ETH' } })).rejects.toMatchObject({ code: 'invalid-amount' });
    await expect(buildEvmSendPlan({ ...base, input: { to: TO, amountText: 'abc', assetId: 'ETH' } })).rejects.toMatchObject({ code: 'invalid-amount' });
    expect(seen.filter((r) => r.method !== 'eth_chainId')).toHaveLength(0);
  });

  it('5. a reverting estimate becomes quote-failed with the node message; no engine becomes no-engine', async () => {
    const { provider } = fakeBase({ estimateReverts: true });
    await expect(
      buildEvmSendPlan({ provider, chain: BASE, from: FROM, assets: ASSETS, input: { to: TO, amountText: '1', assetId: USDC } }),
    ).rejects.toMatchObject({ code: 'quote-failed', message: expect.stringMatching(/exceeds balance/) });
    hoisted.evmEnabled = false;
    await expect(
      buildEvmSendPlan({ provider, chain: BASE, from: FROM, assets: ASSETS, input: { to: TO, amountText: '1', assetId: 'ETH' } }),
    ).rejects.toMatchObject({ code: 'no-engine' });
  });

  it('6. withEvmFeeLevel re-prices without a new quote', async () => {
    const { provider, seen } = fakeBase();
    const plan = await buildEvmSendPlan({ provider, chain: BASE, from: FROM, assets: ASSETS, input: { to: TO, amountText: '0.001', assetId: 'ETH' } });
    const before = seen.length;
    const fast = await withEvmFeeLevel(plan, 'fast', BASE, ASSETS);
    expect(fast.level).toBe('fast');
    expect(fast.quote).toBe(plan.quotes.fast);
    expect(fast.unsigned.fee).toEqual(plan.quotes.fast.fee);
    expect(seen.length).toBe(before);
  });

  it('7. resolveEvmSendAsset: native by ticker (any case), token by contract (defaults AND tracked/discovered), unknown otherwise', () => {
    const isAddr = (s: string) => /^0x[0-9a-fA-F]{40}$/.test(s);
    expect(resolveEvmSendAsset(BASE, 'eth', ASSETS, isAddr)).toEqual({ kind: 'native', ticker: 'ETH', decimals: 18 });
    expect(resolveEvmSendAsset(BASE, USDC, ASSETS, isAddr)).toEqual({ kind: 'token', address: USDC, symbol: 'USDC', decimals: 6 });
    expect(resolveEvmSendAsset(BASE, 'USDC', ASSETS, isAddr)).toBe(null); // symbols never identify a token
    expect(resolveEvmSendAsset(BASE, TO, ASSETS, isAddr)).toBe(null); // an untracked contract cannot be scaled
    // An imported / added token (seen in the field: "Unknown asset on BNB Chain: MNEB").
    const MNEB = '0x4444444444444444444444444444444444444444';
    expect(resolveEvmSendAsset(BASE, MNEB, ASSETS, isAddr, [{ address: MNEB, symbol: 'MNEB', decimals: 9 }])).toEqual({
      kind: 'token',
      address: MNEB,
      symbol: 'MNEB',
      decimals: 9,
    });
  });

  it('7b. buildEvmSendPlan sends an imported token by contract with the tracked decimals', async () => {
    const { provider } = fakeBase();
    const MNEB = '0x4444444444444444444444444444444444444444';
    const plan = await buildEvmSendPlan({
      provider,
      chain: BASE,
      from: FROM,
      assets: [...ASSETS, { name: 'MNEB', amountBase: 10n ** 12n, scale: 9, decimals: 9, isNative: false }],
      input: { to: TO, amountText: '2.5', assetId: MNEB },
      extraTokens: [{ address: MNEB, symbol: 'MNEB', decimals: 9 }],
    });
    expect(plan.asset).toEqual({ kind: 'token', address: MNEB, symbol: 'MNEB', decimals: 9 });
    expect(plan.amountBase).toBe(2_500_000_000n);
    expect(plan.unsigned.to).toBe(MNEB);
    expect(plan.unsigned.value).toBe(0n);
    expect(toHexData(plan.unsigned.data)).toBe(toHexData(encodeTransfer(TO, 2_500_000_000n)));
    expect(plan.shortfall).toBe(null);
  });
});

describe('buildEvmSendPlan: the node will not run a send there is not enough money for', () => {
  const refused = (estimateError: string, amountText: string, assetId: string, assets = ASSETS) =>
    buildEvmSendPlan({ provider: fakeBase({ estimateError }).provider, chain: BASE, from: FROM, assets, input: { to: TO, amountText, assetId } });
  const NO_ETH = ASSETS.map((a) => (a.isNative ? { ...a, amountBase: 0n } : a));
  const SHORT_ETH = 'Insufficient ETH balance for this transaction (amount + network fee).';

  it('more of the coin than the wallet has is said in the wallet\'s words, not the node\'s', async () => {
    await expect(refused('EVM error: OutOfFunds', '1', 'ETH')).rejects.toMatchObject({ code: 'insufficient', message: SHORT_ETH });
  });

  it('a node that says the fee is what is missing is answered the same way', async () => {
    await expect(refused('insufficient funds for gas * price + value: have 1 want 2', '0.001', 'ETH')).rejects.toMatchObject({ code: 'insufficient', message: SHORT_ETH });
  });

  it('more of a token than the wallet has names the token and both figures', async () => {
    await expect(refused('execution reverted: ERC20: transfer amount exceeds balance', '10', USDC)).rejects.toMatchObject({
      code: 'insufficient',
      message: 'Not enough USDC: 10 exceeds the balance 5 USDC.',
    });
  });

  it('a token with no coin for the fee names the coin', async () => {
    await expect(refused('insufficient funds for gas * price + value', '1', USDC, NO_ETH)).rejects.toMatchObject({
      code: 'insufficient',
      message: 'Not enough ETH to cover the network fee for this asset transfer.',
    });
  });

  it('the balances alone say the coin is short when the node\'s words do not', async () => {
    await expect(refused('gas required exceeds allowance (0)', '1', 'ETH')).rejects.toMatchObject({ code: 'insufficient', message: SHORT_ETH });
  });

  it('the balances alone say a token has no coin for its fee when the node\'s words do not', async () => {
    await expect(refused('gas required exceeds allowance (0)', '1', USDC, NO_ETH)).rejects.toMatchObject({
      code: 'insufficient',
      message: 'Not enough ETH to cover the network fee for this asset transfer.',
    });
  });

  it('any other refusal of a send that can be paid for reads as the node gave it', async () => {
    await expect(refused('execution reverted: transfers are paused', '0.001', 'ETH')).rejects.toMatchObject({
      code: 'quote-failed',
      message: 'Base refused to simulate this transaction: eth_estimateGas failed: -32003 execution reverted: transfers are paused.',
    });
    // A contract's own words about ITS funds are not about the wallet's.
    await expect(refused('execution reverted: insufficient funds for withdrawal', '0.001', 'ETH')).rejects.toMatchObject({ code: 'quote-failed' });
  });
});

describe('broadcastEvmPlan', () => {
  async function planFor(provider: EvmWalletDataProvider) {
    return buildEvmSendPlan({ provider, chain: BASE, from: FROM, assets: ASSETS, input: { to: TO, amountText: '0.001', assetId: 'ETH' } });
  }

  it('8. the gate: not armed => refused, no nonce read, nothing sent', async () => {
    const { provider, seen } = fakeBase();
    const plan = await planFor(provider);
    const nonces = new EvmNonceTracker();
    await expect(broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: false })).rejects.toMatchObject({ code: 'gated' });
    expect(seen.some((r) => r.method === 'eth_getTransactionCount' || r.method === 'eth_sendRawTransaction')).toBe(false);
  });

  it('9. armed: nonce reserved from the node, signed by the account, broadcast; the raw decodes to the plan; the nonce advances locally', async () => {
    const { provider, seen } = fakeBase({ pending: () => 7n });
    const plan = await planFor(provider);
    const nonces = new EvmNonceTracker();
    const result = await broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: true });
    expect(result.nonce).toBe(7n);
    const sent = seen.find((r) => r.method === 'eth_sendRawTransaction')!;
    expect(sent.params[0]).toBe(result.rawHex);
    const decoded = decodeSignedTx(result.rawHex);
    expect(decoded.tx).toEqual({ ...plan.unsigned, nonce: 7n });
    expect(result.txid).toBe(decoded.hash);
    // A second send while the node still says 7 gets 8: the tracker remembers.
    const again = await broadcastEvmPlan({ provider, plan: await planFor(provider), nonces, sign, allowBroadcast: true });
    expect(again.nonce).toBe(8n);
    expect(nonces.outstanding(8453, FROM)).toEqual([]);
  });

  it('10. a node that rejects the broadcast: broadcast-failed, and the nonce is released for reuse', async () => {
    const { provider } = fakeBase({ sendRejects: true });
    const plan = await planFor(provider);
    const nonces = new EvmNonceTracker();
    await expect(broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: true })).rejects.toMatchObject({
      code: 'broadcast-failed',
      message: expect.stringMatching(/rejected the transaction/),
    });
    expect(nonces.outstanding(8453, FROM)).toEqual([]);
    const ok = fakeBase();
    const next = await broadcastEvmPlan({ provider: ok.provider, plan: await planFor(ok.provider), nonces, sign, allowBroadcast: true });
    expect(next.nonce).toBe(7n);
  });

  it('10a. no network before the send: says nothing was sent, and nothing is held', async () => {
    const { provider, seen, node } = fakeBase();
    const plan = await planFor(provider);
    const nonces = new EvmNonceTracker();
    node.offline = true;
    await expect(broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: true })).rejects.toMatchObject({
      code: 'broadcast-failed',
      message: 'Base is unreachable right now. Nothing was sent.',
    });
    expect(seen.some((r) => r.method === 'eth_sendRawTransaction')).toBe(false);
    node.offline = false;
    expect((await broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: true })).nonce).toBe(7n);
  });

  describe('a send whose answer was lost', () => {
    const NOT_KNOWN = 'Base did not answer, so it is not known yet whether this was sent. Press again to check. It cannot be sent twice.';
    const HELD = 'It is not known yet whether your last transaction on Base was sent. Nothing else can be sent from this account until it is. Try again in a moment.';
    const WAS_SENT = 'Your last transaction on Base was sent. Check Activity before you send another.';
    const signing = () => vi.fn(sign);
    const other = (plan: Awaited<ReturnType<typeof planFor>>) => ({ ...plan, unsigned: { ...plan.unsigned, value: plan.unsigned.value + 1n } });

    it('10b. is not called unsent: not known yet, with its hash', async () => {
      const { provider, node } = fakeBase();
      const plan = await planFor(provider);
      node.lost = true;
      const failure = await broadcastEvmPlan({ provider, plan, nonces: new EvmNonceTracker(), sign, allowBroadcast: true }).catch((e: unknown) => e);
      expect(failure).toMatchObject({ code: 'maybe-sent', txid: decodeSignedTx(node.taken[0]).hash, message: NOT_KNOWN });
    });

    it('10c. pressed again with no network still: refused, and nothing more is signed', async () => {
      const { provider, node } = fakeBase();
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      const signed = signing();
      node.lost = true;
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      node.lost = false;
      node.offline = true;
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      await expect(broadcastEvmPlan({ provider, plan: other(plan), nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(HELD);
      expect(signed).toHaveBeenCalledTimes(1);
      expect(node.taken).toHaveLength(1);
    });

    it('10d. pressed again once the node answers: it is the one transaction, and the next send takes the next nonce', async () => {
      const { provider, node } = fakeBase();
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      const signed = signing();
      node.lost = true;
      const failure = (await broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true }).catch((e: unknown) => e)) as { txid: string };
      node.lost = false;
      const again = await broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true });
      expect(again).toMatchObject({ txid: failure.txid, nonce: 7n, rawHex: node.taken[0] });
      expect(signed).toHaveBeenCalledTimes(1);
      expect(node.taken).toHaveLength(1);
      // Its fate is known now: another send goes, after it.
      expect((await broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true })).nonce).toBe(8n);
      expect(node.taken).toHaveLength(2);
    });

    it('10e. the bytes never reached the node: pressed again, the same bytes go, once', async () => {
      const { provider, node } = fakeBase();
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      const signed = signing();
      node.lost = 'before';
      const failure = (await broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true }).catch((e: unknown) => e)) as { txid: string; message: string };
      expect(failure.message).toBe(NOT_KNOWN);
      expect(node.taken).toHaveLength(0);
      node.lost = false;
      const again = await broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true });
      expect(again).toMatchObject({ txid: failure.txid, nonce: 7n });
      expect(node.taken).toEqual([again.rawHex]);
      expect(signed).toHaveBeenCalledTimes(1);
    });

    it('10f. another transaction is told the first was sent, once, before anything of its own is signed', async () => {
      const { provider, node } = fakeBase();
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      const signed = signing();
      node.lost = true;
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      node.lost = false;
      await expect(broadcastEvmPlan({ provider, plan: other(plan), nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(WAS_SENT);
      expect(signed).toHaveBeenCalledTimes(1);
      expect(node.taken).toHaveLength(1);
      // Told, the person may send the other one: it goes after the first.
      expect((await broadcastEvmPlan({ provider, plan: other(plan), nonces, sign: signed, allowBroadcast: true })).nonce).toBe(8n);
    });

    it('10g. bytes the node refuses and has no trace of were not sent: the press sends anew, on the same nonce', async () => {
      const { provider, node } = fakeBase();
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      node.lost = 'before';
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      node.lost = false;
      node.refuseNext = 'max fee per gas less than block base fee';
      const fresh = await broadcastEvmPlan({ provider, plan: other(plan), nonces, sign, allowBroadcast: true });
      // The same nonce: whatever a node may have said, only one of the two could ever be mined.
      expect(fresh.nonce).toBe(7n);
      expect(node.taken).toEqual([fresh.rawHex]);
    });

    /** Two servers of one chain. The first takes the transaction it is handed and dies before it can
     *  answer; the client then hands the same bytes to the second, which refuses them in `says`. */
    function twoServers(says: string) {
      const { fetchImpl: inner } = fakeBase();
      const world = { says, mined: false, offline: false, firstDead: false, firstTook: [] as string[] };
      const fetchImpl = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        if (world.offline) throw new TypeError('Failed to fetch');
        const body = JSON.parse(String(init?.body)) as Req | Req[];
        const reqs = Array.isArray(body) ? body : [body];
        if (String(url).includes('one.test')) {
          if (world.firstDead) throw new TypeError('Failed to fetch');
          const handed = reqs.find((r) => r.method === 'eth_sendRawTransaction');
          if (!handed) return inner(url, init);
          world.firstTook.push(String(handed.params[0]));
          world.firstDead = true;
          throw new TypeError('Failed to fetch');
        }
        const one = async (req: Req): Promise<unknown> => {
          if (req.method === 'eth_sendRawTransaction') return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: world.says } };
          if (req.method === 'eth_getTransactionReceipt') return { jsonrpc: '2.0', id: req.id, result: world.mined ? { status: '0x1' } : null };
          if (req.method === 'eth_getTransactionByHash') return { jsonrpc: '2.0', id: req.id, result: world.mined ? { hash: req.params[0] } : null };
          return (await inner(url, { ...init, body: JSON.stringify(req) })).json();
        };
        const out = Array.isArray(body) ? await Promise.all(reqs.map(one)) : await one(body);
        return new Response(JSON.stringify(out), { status: 200 });
      };
      const rpc = createEvmRpcClient(evmChainByKey('base')!, { fetchImpl, endpoints: ['https://one.test', 'https://two.test'] });
      return { provider: new EvmWalletDataProvider(rpc), world };
    }

    it('10i. the first server takes it and dies, the second says "already known": it is out, and counted', async () => {
      const { provider, world } = twoServers('already known');
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      const out = await broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: true });
      expect(world.firstTook).toEqual([out.rawHex]);
      expect(out).toMatchObject({ txid: decodeSignedTx(out.rawHex).hash, nonce: 7n });
      expect(nonces.outstanding(8453, FROM)).toEqual([]);
    });

    it('10j. the first server takes it and dies, the second says "nonce too low": not known, never "rejected"; pressed again, it is the one', async () => {
      const { provider, world } = twoServers('nonce too low');
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      const signed = signing();
      const failure = (await broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true }).catch((e: unknown) => e)) as { txid: string };
      expect(failure).toMatchObject({ code: 'maybe-sent', message: NOT_KNOWN });
      // Its nonce is still its own.
      expect(nonces.outstanding(8453, FROM)).toEqual([7n]);
      // It is in a block by now, which is why the second server said what it said.
      world.mined = true;
      const again = await broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true });
      expect(again).toMatchObject({ txid: failure.txid, nonce: 7n, rawHex: world.firstTook[0] });
      expect(signed).toHaveBeenCalledTimes(1);
    });

    it('10k. asked what became of it, a server that refuses after another went silent settles nothing', async () => {
      const { provider, world } = twoServers('transaction underpriced');
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      const signed = signing();
      const realCall = provider.rpc.call.bind(provider.rpc);
      const handOver = vi.spyOn(provider.rpc, 'call').mockImplementation(async (method: string, params?: unknown[]) => {
        if (method === 'eth_sendRawTransaction') world.offline = true; // the hand-over reaches nobody
        return realCall(method, params);
      });
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      handOver.mockRestore();
      expect(world.firstTook).toHaveLength(0);
      world.offline = false;
      // Pressed again: the first server takes the bytes and dies, the second refuses them and has no trace.
      await expect(broadcastEvmPlan({ provider, plan: other(plan), nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(HELD);
      expect(world.firstTook).toHaveLength(1);
      expect(signed).toHaveBeenCalledTimes(1);
    });

    it('10h. holds up only its own account', async () => {
      const { provider, node } = fakeBase();
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      node.lost = true;
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      node.lost = false;
      const theirs = { ...other(plan), from: privateKeyToEvmKey(OTHER_KEY).address };
      const byThem = (request: Parameters<typeof signTx>[0]) => signTx(request, OTHER_KEY);
      const elsewhere = await broadcastEvmPlan({ provider, plan: theirs, nonces, sign: byThem, allowBroadcast: true });
      expect(elsewhere.txid).not.toBe(decodeSignedTx(node.taken[0]).hash);
      expect(node.taken).toHaveLength(2);
    });

    it('10q. the same payment asked again on a new plan is told that the last one went, never called sent', async () => {
      const { provider, node } = fakeBase();
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      const signed = signing();
      node.lost = true;
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      node.lost = false;
      // Alike in every field, the fee too: it may be a second payment, meant as one, days later.
      const again = await planFor(provider);
      expect(again.unsigned).toEqual(plan.unsigned);
      await expect(broadcastEvmPlan({ provider, plan: again, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(WAS_SENT);
      expect(signed).toHaveBeenCalledTimes(1);
      expect(node.taken).toHaveLength(1);
      // Told once. Pressed again it is the person's choice: a second payment, after the first.
      expect((await broadcastEvmPlan({ provider, plan: again, nonces, sign: signed, allowBroadcast: true })).nonce).toBe(8n);
      expect(node.taken).toHaveLength(2);
    });

    it('10l. another recipient, the same amount: not that same payment, and never said to have gone', async () => {
      const { provider, node } = fakeBase();
      const plan = await planFor(provider);
      const elsewhere = await buildEvmSendPlan({ provider, chain: BASE, from: FROM, assets: ASSETS, input: { to: OTHER_TO, amountText: '0.001', assetId: 'ETH' } });
      // Alike in everything but who is paid.
      expect({ ...elsewhere.unsigned, to: plan.unsigned.to }).toEqual(plan.unsigned);
      const nonces = new EvmNonceTracker();
      const signed = signing();
      node.lost = true;
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      node.lost = false;
      await expect(broadcastEvmPlan({ provider, plan: elsewhere, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(WAS_SENT);
      // Only the first ever left, and nothing was signed for the other recipient.
      expect(signed).toHaveBeenCalledTimes(1);
      expect(node.taken).toHaveLength(1);
      expect(decodeSignedTx(node.taken[0]).tx.to.toLowerCase()).toBe(TO.toLowerCase());
    });

    it('10m. a token to another recipient, the same contract and value 0 with other data: not that same payment', async () => {
      const { provider, node } = fakeBase();
      const token = (to: string) => buildEvmSendPlan({ provider, chain: BASE, from: FROM, assets: ASSETS, input: { to, amountText: '1', assetId: USDC } });
      const plan = await token(TO);
      const elsewhere = await token(OTHER_TO);
      // Alike in everything but the data: the contract is who the transaction is to, for both.
      expect(elsewhere.unsigned).toMatchObject({ to: USDC, value: 0n });
      expect({ ...elsewhere.unsigned, data: plan.unsigned.data }).toEqual(plan.unsigned);
      expect(elsewhere.unsigned.data).not.toEqual(plan.unsigned.data);
      const nonces = new EvmNonceTracker();
      const signed = signing();
      node.lost = true;
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      node.lost = false;
      await expect(broadcastEvmPlan({ provider, plan: elsewhere, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(WAS_SENT);
      expect(signed).toHaveBeenCalledTimes(1);
      expect(node.taken).toHaveLength(1);
    });

    it('10n. the node refuses the bytes and cannot say whether it knows their hash: not known, never "not sent"', async () => {
      const { node } = fakeBase();
      const lookups = { fail: false };
      const fetchImpl = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const res = await node.fetch(url, init);
        if (!lookups.fail) return res;
        const body = JSON.parse(String(init?.body)) as Req | Req[];
        const reqs = Array.isArray(body) ? body : [body];
        const got = (await res.json()) as { id: number } | Array<{ id: number }>;
        const answers = (Array.isArray(got) ? got : [got]).map((a) =>
          /^eth_getTransaction(Receipt|ByHash)$/.test(reqs.find((r) => r.id === a.id)?.method ?? '')
            ? { jsonrpc: '2.0', id: a.id, error: { code: -32000, message: 'header not found' } }
            : a,
        );
        return new Response(JSON.stringify(Array.isArray(body) ? answers : answers[0]), { status: 200 });
      };
      const provider = new EvmWalletDataProvider(createEvmRpcClient(evmChainByKey('base')!, { fetchImpl }));
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      const signed = signing();
      node.lost = 'before';
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      node.lost = false;
      node.refuseNext = 'max fee per gas less than block base fee';
      lookups.fail = true;
      // A refusal alone settles nothing: "no trace of its hash" has to be an answer.
      await expect(broadcastEvmPlan({ provider, plan: other(plan), nonces, sign: signed, allowBroadcast: true })).rejects.toThrow(HELD);
      expect(signed).toHaveBeenCalledTimes(1);
      expect(node.taken).toHaveLength(0);
      expect(nonces.outstanding(8453, FROM)).toEqual([7n]);
    });

    it('10o. a server that fails its chain check was never handed the bytes: the refusal of the next one is a plain refusal', async () => {
      const { fetchImpl: inner } = fakeBase();
      const world = { secondLoses: false, refuseNext: null as string | null, handedToFirst: 0 };
      const fetchImpl = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const body = JSON.parse(String(init?.body)) as Req | Req[];
        const reqs = Array.isArray(body) ? body : [body];
        const hands = reqs.some((r) => r.method === 'eth_sendRawTransaction');
        if (String(url).includes('one.test')) {
          // Down, as a gateway can be: it does not even say its chain.
          if (hands) world.handedToFirst++;
          throw new TypeError('Failed to fetch');
        }
        if (hands && world.secondLoses) throw new TypeError('Failed to fetch');
        const one = async (req: Req): Promise<unknown> => {
          if (req.method === 'eth_sendRawTransaction' && world.refuseNext !== null) {
            const message = world.refuseNext;
            world.refuseNext = null;
            return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message } };
          }
          if (req.method === 'eth_getTransactionByHash') return { jsonrpc: '2.0', id: req.id, result: null };
          return (await inner(url, { ...init, body: JSON.stringify(req) })).json();
        };
        const out = Array.isArray(body) ? await Promise.all(reqs.map(one)) : await one(body);
        return new Response(JSON.stringify(out), { status: 200 });
      };
      const rpc = createEvmRpcClient(evmChainByKey('base')!, { fetchImpl, endpoints: ['https://one.test', 'https://two.test'] });
      const provider = new EvmWalletDataProvider(rpc);
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      // The hand-over reaches nobody: the second server is lost to it, the first is down.
      world.secondLoses = true;
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      world.secondLoses = false;
      // Asked what became of it: the first is still down, the second refuses the bytes and knows no such hash.
      world.refuseNext = 'transaction underpriced';
      const fresh = await broadcastEvmPlan({ provider, plan: other(plan), nonces, sign, allowBroadcast: true });
      // Not sent, so the new one goes, on the same nonce. Read as "not known", every refusal would hold
      // the account for as long as the first server is down.
      expect(fresh.nonce).toBe(7n);
      expect(decodeSignedTx(fresh.rawHex).tx.value).toBe(plan.unsigned.value + 1n);
      expect(world.handedToFirst).toBe(0);
    });

    it('10p. a send held on Base does not hold the same address on another chain', async () => {
      const { provider, node } = fakeBase();
      const plan = await planFor(provider);
      const nonces = new EvmNonceTracker();
      node.lost = true;
      await expect(broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: true })).rejects.toThrow(NOT_KNOWN);
      node.lost = false;
      // Ethereum, with a node of its own.
      const { fetchImpl: inner } = fakeBase();
      const handed: string[] = [];
      const fetchImpl = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const body = JSON.parse(String(init?.body)) as Req | Req[];
        const one = async (req: Req): Promise<unknown> => {
          if (req.method === 'eth_chainId') return { jsonrpc: '2.0', id: req.id, result: '0x1' };
          if (req.method === 'eth_sendRawTransaction') handed.push(String(req.params[0]));
          return (await inner(url, { ...init, body: JSON.stringify(req) })).json();
        };
        const out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
        return new Response(JSON.stringify(out), { status: 200 });
      };
      const ethereum = new EvmWalletDataProvider(createEvmRpcClient(evmChainByKey('ethereum')!, { fetchImpl, endpoints: ['https://ethereum.test'] }));
      const there = { ...plan, chainKey: 'ethereum', chainId: 1, unsigned: { ...plan.unsigned, chainId: 1 } };
      const sent = await broadcastEvmPlan({ provider: ethereum, plan: there, nonces, sign, allowBroadcast: true });
      expect(decodeSignedTx(sent.rawHex).tx.chainId).toBe(1);
      // Its node was handed its own transaction, and never Base's.
      expect(handed).toEqual([sent.rawHex]);
      expect(node.taken).toHaveLength(1);
    });
  });

  it('11. a shortfall plan is refused before any node call; a poisoned fee is refused by the caps at signing time', async () => {
    const { provider, seen } = fakeBase();
    const plan = await planFor(provider);
    const nonces = new EvmNonceTracker();
    const before = seen.length;
    await expect(
      broadcastEvmPlan({ provider, plan: { ...plan, shortfall: 'Not enough ETH' }, nonces, sign, allowBroadcast: true }),
    ).rejects.toMatchObject({ code: 'insufficient' });
    // Tampered plan: 100 gwei max fee, over Base's 50 gwei ceiling.
    const poisoned = {
      ...plan,
      unsigned: { ...plan.unsigned, fee: { type: 'eip1559' as const, maxFeePerGas: 100_000_000_000n, maxPriorityFeePerGas: 1n } },
      quote: { ...plan.quote, maxTotal: 25200n * 100_000_000_000n },
    };
    await expect(broadcastEvmPlan({ provider, plan: poisoned, nonces, sign, allowBroadcast: true })).rejects.toThrow(/Refusing to sign/);
    expect(seen.length).toBe(before);
    expect(nonces.outstanding(8453, FROM)).toEqual([]);
  });

  it('12. a signer that produces a different transaction than the plan is caught before broadcast', async () => {
    const { provider, seen } = fakeBase();
    const plan = await planFor(provider);
    const nonces = new EvmNonceTracker();
    const wrongSigner = (request: Parameters<typeof signTx>[0]) => signTx({ ...request, value: request.value + 1n }, FROM_KEY);
    await expect(broadcastEvmPlan({ provider, plan, nonces, sign: wrongSigner, allowBroadcast: true })).rejects.toMatchObject({
      code: 'broadcast-failed',
      message: expect.stringMatching(/does not match the confirmed plan/),
    });
    expect(seen.some((r) => r.method === 'eth_sendRawTransaction')).toBe(false);
    expect(nonces.outstanding(8453, FROM)).toEqual([]);
  });

  it('13. a signature by another account than the plan\'s is not broadcast, and its nonce is free again', async () => {
    const { provider, seen } = fakeBase();
    const plan = await planFor(provider);
    const nonces = new EvmNonceTracker();
    const byAnother = (request: Parameters<typeof signTx>[0]) => signTx(request, OTHER_KEY);
    await expect(broadcastEvmPlan({ provider, plan, nonces, sign: byAnother, allowBroadcast: true })).rejects.toMatchObject({
      code: 'broadcast-failed',
      message: 'The account changed since this was reviewed. Nothing was sent.',
    });
    expect(seen.some((r) => r.method === 'eth_sendRawTransaction')).toBe(false);
    expect(nonces.outstanding(8453, FROM)).toEqual([]);
    // The same nonce goes to the next send of the account that was asked for.
    expect((await broadcastEvmPlan({ provider, plan, nonces, sign, allowBroadcast: true })).nonce).toBe(7n);
  });
});

describe('satoriLockText', () => {
  const NOW = 20761 * 86_400_000;

  it('says nothing for free, unread, or a lock that has run out', () => {
    expect(satoriLockText({ kind: 'free' }, NOW)).toBe(null);
    expect(satoriLockText(null, NOW)).toBe(null);
    expect(satoriLockText({ kind: 'until', freeAtMs: NOW }, NOW)).toBe(null);
  });

  it('names the end, or the delegation', () => {
    expect(satoriLockText({ kind: 'until', freeAtMs: NOW + 1 }, NOW)).toMatch(/^All SATORI on this address is locked until /);
    expect(satoriLockText({ kind: 'delegated' }, NOW)).toMatch(/while it is delegated/);
  });
});

describe('sending SATORI on Base', () => {
  const SATORI = '0xd0a5bFF2789230b0fb1Bd989fc7CE7084c947E17';
  const send = (provider: EvmWalletDataProvider, assetId = SATORI) =>
    buildEvmSendPlan({
      provider,
      chain: BASE,
      from: FROM,
      assets: ASSETS,
      input: { to: TO, amountText: '1', assetId },
      extraTokens: [{ address: SATORI, symbol: 'SATORI', decimals: 18 }],
    });
  const today = () => BigInt(Math.floor(Date.now() / 86_400_000));

  it('is refused in words while the token holds the address locked', async () => {
    await expect(send(fakeBase({ satoriLockRound: today() }).provider)).rejects.toMatchObject({
      code: 'locked',
      message: expect.stringMatching(/locked until .* cannot be sent until the lock ends/),
    });
    await expect(send(fakeBase({ satoriLockRound: 0xffffffn }).provider)).rejects.toMatchObject({
      code: 'locked',
      message: expect.stringMatching(/while it is delegated/),
    });
  });

  it('goes ahead when the lock has passed, or could not be read', async () => {
    expect((await send(fakeBase({ satoriLockRound: today() - 1n }).provider)).amountBase).toBe(10n ** 18n);
    expect((await send(fakeBase().provider)).amountBase).toBe(10n ** 18n);
  });

  it('other assets never ask about the lock', async () => {
    const { provider, seen } = fakeBase({ satoriLockRound: today() });
    await send(provider, USDC);
    expect(seen.some((req) => JSON.stringify(req.params).includes('0x481d7b10'))).toBe(false);
  });
});
