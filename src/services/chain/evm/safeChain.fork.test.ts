// Shared wallets against Safe's own contracts, on a local fork of a network the
// wallet has them on: the wallet's own accounts, signing and send path, nothing
// broadcast on a real chain.
//
// Opt-in only, with an anvil of your own. One network a run, Base unless
// EVM_SAFE_CHAIN names another:
//   anvil --fork-url <node> --port 8611
//   EVM_SAFE_FORK=http://127.0.0.1:8611 EVM_SAFE_CHAIN=<name> npx vitest run src/services/chain/evm/safeChain.fork.test.ts
//   name       node
//   base       https://mainnet.base.org
//   ethereum   https://ethereum-rpc.publicnode.com
//   bsc        https://bsc-rpc.publicnode.com
//   avalanche  https://api.avax.network/ext/bc/C/rpc
//   robinhood  https://rpc.mainnet.chain.robinhood.com
// Every run also reads one thing from Ethereum itself: the code of its token.
// EVM_SAFE_EXISTING=0x... also opens that Safe, one made by somebody else.
// A test that is not run says why.

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils';

vi.mock('../engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../engine')>()),
  loadEvmModules: async () => import('./index'),
}));

import { LiveWalletService } from '../liveWallet';
import type { ElectrumClient } from '../electrumTypes';
import { MemoryStorageAdapter, setStorageForTests } from '../../storage';
import { planEvmCall } from '../../../store/evmCall';
import { broadcastEvmPlan, type EvmSendError } from '../../../store/evmSend';
import { loadEvmChainInfos, type EvmChainInfo } from '../../../store/evmChains';
import { evmChainByKey } from './chains';
import {
  SAFE_NEW,
  abiCall,
  encodeCreateProxyWithNonce,
  encodeExecTransaction,
  encodeSetup,
  joinSignatures,
  safePayment,
  safeRejection,
  safeTokenPayment,
  safeTxHash,
  safeTxTypedData,
  type SafeSignature,
  type SafeTx,
} from './safe';
import type { EvmFeeQuoteError } from './fees';
import {
  newSafeCall,
  newSafeOutcome,
  predictNewSafe,
  prepareSafeExec,
  readSafe,
  safeExecOutcome,
  safeRefusal,
  safeSignatures,
  trySafeExec,
  type SafeCall,
  type SafeExec,
  type SafeState,
} from './safeChain';
import { decodeUint256, encodeBalanceOf, encodeTransfer } from './erc20';
import { createEvmProvider } from './evmProvider';
import { EvmNonceTracker } from './nonce';
import { toChecksumAddress } from './keys';
import { fromQuantity, toHexData, toQuantity } from './rpc';

const FORK = process.env.EVM_SAFE_FORK;
const CHAIN = process.env.EVM_SAFE_CHAIN || 'base';
const EXISTING = process.env.EVM_SAFE_EXISTING;
/** Ethereum's WETH9: its code is the token paid with, on every network. */
const WETH9 = '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2';
/** Safe's older factories and singletons, each at one address on every network that has it. */
const OLD = {
  '1.3.0': { factory: '0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2', singleton: '0x3E5c63644E683549055b9Be8653de26E0B4CD36E', handler: '0xf48f2B2d2a534e402487b3ee7C18c33Aec0Fe5e4' },
  '1.1.1': { factory: '0x76E2cFc1F5Fa8F6a5b3fC4c8F4788F0116861F9B', singleton: '0x34CfAC646f301356fAa8B21e94227e3583Fe3F5F', handler: '0xf48f2B2d2a534e402487b3ee7C18c33Aec0Fe5e4' },
};
/** The code of the 1.1.1 factory as Safe published it. Another build of the same source (Robinhood's) makes proxies
 *  with other code, which the wallet does not take for a Safe's. */
const FACTORY_1_1_1 = '0x0f0bb9c13be3b595d6f0fde841d5247a96f7e315bd8b97e1363553bee9a7d995';
const PW = 'password123';
const ETH = 10n ** 18n;
const word = (n: number) => n.toString(16).padStart(64, '0');
/** A token that says everyone holds plenty and refuses every transfer in words: balanceOf answers 2^255, all else
 *  reverts with Error(PAUSED). */
const PAUSED = 'transfers are paused';
const PAUSED_TOKEN = `0x60003560e01c6370a0823114601b576064602960003960646000fd5b600160ff1b60005260206000f308c379a0${word(32)}${word(PAUSED.length)}${bytesToHex(new TextEncoder().encode(PAUSED)).padEnd(64, '0')}`;

const offline = {
  connect: async () => {},
  isConnected: () => false,
  endpoint: () => 'wss://fake',
  close: () => {},
  request: async () => {
    throw new Error('no Electrum here');
  },
  setPoolChain: () => {},
} as unknown as ElectrumClient;

/** Somewhere nobody has been: what it holds afterwards is what was paid. */
const fresh = () => toChecksumAddress(`0x${bytesToHex(crypto.getRandomValues(new Uint8Array(20)))}`);
const log = (...parts: unknown[]) =>
  console.log(...parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p, (_k, v) => (typeof v === 'bigint' ? `${v}` : v)))));

/** A test not run is named by the runner beside this line, with the reason. */
function skipSaying(skip: () => void, why: string) {
  console.warn(`SKIPPED on ${CHAIN}: ${why}`);
  skip();
}

describe.skipIf(!FORK)(`Safe on a fork of ${CHAIN} (EVM_SAFE_FORK)`, () => {
  const provider = createEvmProvider(evmChainByKey(CHAIN)!, { rpc: { endpoints: [FORK ?? ''] } });
  const rpc = provider.rpc;
  const nonces = new EvmNonceTracker();
  let chain: EvmChainInfo;
  let svc: LiveWalletService;
  /** The wallet's three accounts, one phrase. */
  let accounts: Array<{ id: string; address: string }>;
  let owners: string[];
  let shared: SafeState;
  /** Where the token is put on the fork. */
  const token = fresh();

  const balance = async (who: string) => fromQuantity(await rpc.call('eth_getBalance', [who, 'latest']));
  const tokens = async (who: string) =>
    decodeUint256(await rpc.call<string>('eth_call', [{ to: token, data: encodeBalanceOf(who) }, 'latest']));
  const give = (who: string, wei: bigint) => rpc.call('anvil_setBalance', [who, toQuantity(wei)]);

  async function switchTo(n: number) {
    await svc.switchWallet(accounts[n].id);
    expect(svc.getAddress()).toBe(accounts[n].address);
  }

  async function sign(n: number, safe: string, tx: SafeTx): Promise<string> {
    await switchTo(n);
    return svc.signTypedDataEvm(safeTxTypedData(chain.chainId, safe, tx)).signature;
  }

  const plan = async (n: number, call: SafeCall) => {
    await switchTo(n);
    return planEvmCall({
      provider,
      chain,
      from: accounts[n].address,
      input: { to: call.to, data: call.data, value: call.value, description: 'Safe', allowEmptyData: true },
    });
  };

  async function mined(txid: string) {
    for (let i = 0; i < 100; i++) {
      // Not mined yet, anvil asks the node it forked, and some public nodes refuse that question: ask again.
      if (await rpc.call('eth_getTransactionReceipt', [txid]).catch(() => null)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`${txid} was not mined`);
  }

  async function send(n: number, call: SafeCall) {
    const planned = await plan(n, call);
    expect(planned.capRefusal).toBe(null);
    const { txid } = await broadcastEvmPlan({ provider, plan: planned, nonces, sign: (r) => svc.signEvmTransaction(r), allowBroadcast: true });
    await mined(txid);
    return { txid, plan: planned };
  }

  /** What the screens will do: make the call ready, price it, try it with the
   *  gas it will have, send it, and read how it ended. */
  async function pay(n: number, safe: string, tx: SafeTx, signatures: string[]) {
    const ready = await prepareSafeExec(rpc, safe, tx, signatures, accounts[n].address);
    if ('why' in ready) throw new Error(ready.why);
    const planned = await plan(n, ready);
    expect(await trySafeExec(rpc, accounts[n].address, ready, planned.unsigned.gasLimit)).toBe(null);
    const { txid } = await send(n, ready);
    return safeExecOutcome(rpc, txid, safe, tx);
  }

  async function open(address: string): Promise<SafeState> {
    const got = await readSafe(rpc, address);
    if (typeof got === 'string') throw new Error(got);
    return got;
  }

  /** A Safe of `who` from one of Safe's older factories, or on a singleton given. */
  async function makeOn(factory: string, singleton: string, handler: string, who: string[], threshold: number) {
    const call = { to: factory, value: 0n, data: encodeCreateProxyWithNonce(singleton, encodeSetup(who, threshold, handler), BigInt(Date.now())) };
    const address = await predictNewSafe(rpc, accounts[0].address, call);
    await send(0, call);
    return address;
  }

  /** Goes on only where every contract the test rests on stands. */
  async function needs(skip: () => void, contracts: string[]) {
    for (const at of contracts) {
      if ((await rpc.call<string>('eth_getCode', [at, 'latest'])) === '0x') skipSaying(skip, `no contract at ${at}`);
    }
  }

  /** An EIP-1167 clone: other code that does all another contract does. */
  async function cloneOf(target: string) {
    const at = fresh();
    await rpc.call('anvil_setCode', [at, `0x363d3d373d3d3d363d73${target.slice(2)}5af43d82803e903d91602b57fd5bf3`]);
    return at;
  }

  beforeAll(async () => {
    setStorageForTests(new MemoryStorageAdapter());
    chain = (await loadEvmChainInfos()).find((c) => c.key === CHAIN)!;
    svc = new LiveWalletService(offline);
    await svc.create(PW, { family: 'evm', evmChainKey: CHAIN });
    const first = (await svc.listWallets())[0];
    accounts = [{ id: first.id, address: svc.getAddress() }];
    for (let i = 0; i < 2; i++) {
      const added = await svc.addEvmAccount();
      accounts.push({ id: added.id, address: added.address });
    }
    owners = accounts.map((a) => a.address);
    for (const who of owners) await give(who, ETH);
  }, 120_000);

  it('makes a 2 of 3, priced by the wallet, and reads it back', async () => {
    const call = newSafeCall(CHAIN, owners, 2);
    const predicted = await predictNewSafe(rpc, owners[0], call);
    expect(await readSafe(rpc, predicted)).toBe('no-contract');
    const { txid, plan: planned } = await send(0, call);
    const outcome = await newSafeOutcome(rpc, txid, owners, 2);
    if (outcome.kind !== 'made') throw new Error(outcome.kind);
    shared = outcome.safe;
    expect(shared.address).toBe(predicted);
    expect(shared).toMatchObject({ version: '1.5.0', owners, threshold: 2, nonce: 0n, modules: [], guard: null, foreignHandler: null });
    // A fee to the chain below, on top of the gas, where there is one (Base).
    expect(planned.quote.l1DataFee > 0n).toBe(chain.l1DataFee);
    log('new 2 of 3', shared.address, 'fee wei', { likely: planned.quote.estimatedTotal, most: planned.quote.maxTotal, l1: planned.quote.l1DataFee, gas: planned.unsigned.gasLimit });
    // Held to another threshold, the same making is not what was asked.
    expect(await newSafeOutcome(rpc, txid, owners, 3)).toEqual({ kind: 'wrong', address: predicted });
  }, 120_000);

  it('is funded', async () => {
    await send(0, { to: shared.address, value: ETH / 10n, data: new Uint8Array() });
    expect(await balance(shared.address)).toBe(ETH / 10n);
    const code = await createEvmProvider(evmChainByKey('ethereum')!).rpc.call<string>('eth_getCode', [WETH9, 'latest']);
    await rpc.call('anvil_setCode', [token, code]);
    await send(0, { to: token, value: 50_000_000n, data: abiCall('deposit()') });
    await send(0, { to: token, value: 0n, data: encodeTransfer(shared.address, 50_000_000n) });
    expect(await tokens(shared.address)).toBe(50_000_000n);
  }, 120_000);

  it('pays ETH with two accounts, and refuses too few, the wrong order and a used number', async () => {
    const to = fresh();
    const tx = safePayment(to, ETH / 100n, 0n);
    const one = await sign(0, shared.address, tx);
    const two = await sign(1, shared.address, tx);

    expect(await prepareSafeExec(rpc, shared.address, tx, [one], fresh())).toEqual({ why: 'too-few', have: 1, need: 2 });
    const alone = { safe: shared, to: shared.address, value: 0n, data: encodeExecTransaction(tx, hexToBytes(one.slice(2))) };
    expect(await trySafeExec(rpc, owners[2], { ...alone }, 200_000n)).toMatchObject({ why: 'refused', code: 'GS020' });

    const signed: SafeSignature[] = await safeSignatures(rpc, shared, tx, [two, one]);
    expect(signed).toHaveLength(2);
    const backwards = concatBytes(...[...signed].reverse().map((s) => hexToBytes(s.signature.slice(2))));
    expect(await trySafeExec(rpc, owners[2], { safe: shared, to: shared.address, value: 0n, data: encodeExecTransaction(tx, backwards) }, 200_000n)).toEqual({ why: 'refused', code: 'GS026' });

    expect(await pay(0, shared.address, tx, [two, one])).toEqual({ kind: 'done' });
    expect(await balance(to)).toBe(ETH / 100n);
    expect((await open(shared.address)).nonce).toBe(1n);

    expect(await prepareSafeExec(rpc, shared.address, tx, [one, two], owners[0])).toEqual({ why: 'number-used' });
    const again = { safe: shared, to: shared.address, value: 0n, data: encodeExecTransaction(tx, joinSignatures(signed)) };
    expect(await trySafeExec(rpc, owners[0], again, 200_000n)).toEqual({ why: 'refused', code: 'GS026' });
    await expect(plan(0, again)).rejects.toThrow(/GS026/);
    log('ETH paid; refused: one signature (GS020), wrong order (GS026), used number (GS026)');
  }, 120_000);

  it('pays a token', async () => {
    const to = fresh();
    const tx = safeTokenPayment(token, to, 12_500_000n, 1n);
    const signatures = [await sign(0, shared.address, tx), await sign(1, shared.address, tx)];
    expect(await pay(1, shared.address, tx, signatures)).toEqual({ kind: 'done' });
    expect(await tokens(to)).toBe(12_500_000n);
    expect(await tokens(shared.address)).toBe(37_500_000n);
    log('token paid');
  }, 120_000);

  it('rejects one', async () => {
    const to = fresh();
    const unwanted = safePayment(to, ETH / 100n, 2n);
    const first = await sign(0, shared.address, unwanted);
    const no = safeRejection(shared.address, 2n);
    expect(await pay(0, shared.address, no, [await sign(0, shared.address, no), await sign(1, shared.address, no)])).toEqual({ kind: 'done' });
    expect(await prepareSafeExec(rpc, shared.address, unwanted, [first, await sign(1, shared.address, unwanted)], owners[0])).toEqual({ why: 'number-used' });
    expect(await balance(to)).toBe(0n);
    log('one rejected: its number is used and nothing was paid');
  }, 120_000);

  it('counts an approval made on the chain, and the signature of an owner whose account carries code', async () => {
    const tx = safePayment(fresh(), 1000n, 3n);
    const hash = safeTxHash(chain.chainId, shared.address, tx);
    await send(2, { to: shared.address, value: 0n, data: abiCall('approveHash(bytes32)', [{ uint: BigInt(hash) }]) });
    const approved = await safeSignatures(rpc, shared, tx, []);
    expect(approved.map((s) => s.owner)).toEqual([owners[2]]);
    // Account 2 hands its code to another contract (EIP-7702), as one owner of
    // a real Safe has; its key still signs.
    await rpc.call('anvil_setCode', [owners[1], `0xef0100${token.slice(2)}`]);
    const signed = await safeSignatures(rpc, shared, tx, [await sign(1, shared.address, tx)]);
    expect(signed.map((s) => s.owner).sort()).toEqual([owners[1], owners[2]].sort());
    await rpc.call('anvil_setCode', [owners[1], '0x']);
    expect(await pay(0, shared.address, tx, signed.map((s) => s.signature).filter((s) => !s.endsWith('01')))).toEqual({ kind: 'done' });
    log('on-chain approval and a delegated account counted');
  }, 120_000);

  for (const version of ['1.5.0', '1.3.0'] as const) {
    it(`says a payment that failed inside is not paid, on ${version}`, async ({ skip }) => {
      let safe = shared.address;
      if (version === '1.3.0') {
        await needs(skip, Object.values(OLD['1.3.0']));
        safe = await makeOn(OLD['1.3.0'].factory, OLD['1.3.0'].singleton, OLD['1.3.0'].handler, owners, 2);
        await send(0, { to: safe, value: ETH / 10n, data: new Uint8Array() });
        const to = fresh();
        const tx = safePayment(to, 1000n, 0n);
        expect(await pay(0, safe, tx, [await sign(1, safe, tx)])).toEqual({ kind: 'done' });
        expect(await balance(to)).toBe(1000n);
      }
      const { nonce } = await open(safe);
      const paused = fresh();
      await rpc.call('anvil_setCode', [paused, PAUSED_TOKEN]);
      // Safe's factory takes no coin: the Safe holds enough, and the payment still fails.
      const plainly = safePayment(SAFE_NEW.factory, 1000n, nonce);
      // What the chain says of each: before 1.5.0 Safe's own GS013, on 1.5.0 the payment's own words, or none.
      const failing = [
        ['ETH to a contract that takes none', plainly, ''],
        ['a token whose transfer reverts', safeTokenPayment(paused, fresh(), 1n, nonce), `: ${PAUSED}`],
      ] as const;
      for (const [what, tx, own] of failing) {
        const ready = (await prepareSafeExec(rpc, safe, tx, [await sign(1, safe, tx)], owners[0])) as SafeExec;
        // The wallet's estimate is asked first, then the dry run.
        const priced = await plan(0, ready).then(() => null, (e: unknown) => e as EvmSendError);
        const tried = await trySafeExec(rpc, owners[0], ready, 200_000n);
        log(version, what, '| estimate:', priced?.message, '| dry run:', tried);
        const { reason, detail = '' } = priced?.cause as EvmFeeQuoteError;
        expect(reason).toBe('estimate-reverted');
        expect(detail.endsWith(`execution reverted${version === '1.3.0' ? ': GS013' : own}`), detail).toBe(true);
        expect(safeRefusal(ready.safe, detail)).toEqual({ why: 'payment-fails' });
        expect(tried).toEqual({ why: 'payment-fails' });
      }

      const withGas: SafeTx = { ...plainly, safeTxGas: 60_000n };
      const ready = (await prepareSafeExec(rpc, safe, withGas, [await sign(1, safe, withGas)], owners[0])) as SafeExec;
      expect(await trySafeExec(rpc, owners[0], ready, 200_000n)).toEqual({ why: 'payment-fails' });
      // Sent all the same, to see what the chain then says.
      const before = await balance(safe);
      const { txid } = await send(0, ready);
      expect(await safeExecOutcome(rpc, txid, safe, withGas)).toEqual({ kind: 'payment-failed' });
      expect(await balance(safe)).toBe(before);
      expect((await open(safe)).nonce).toBe(nonce + 1n);
      log(version, 'with safeTxGas, tried: payment-fails; sent anyway: payment-failed, number used');
    }, 180_000);
  }

  it('is not fooled by what only answers like a Safe', async () => {
    const clone = await cloneOf(SAFE_NEW.singletonL2);
    await send(0, { to: clone, value: 0n, data: encodeSetup(owners, 2, SAFE_NEW.fallbackHandler) });
    const says = await rpc.call<string>('eth_call', [{ to: clone, data: toHexData(abiCall('getThreshold()')) }, 'latest']);
    expect(decodeUint256(says)).toBe(2n);
    expect(await readSafe(rpc, clone)).toBe('not-a-safe');
    expect(await readSafe(rpc, token)).toBe('not-a-safe');
    expect(await readSafe(rpc, fresh())).toBe('no-contract');

    // A real Safe proxy in front of a singleton that is not Safe's.
    const theirs = await makeOn(SAFE_NEW.factory, await cloneOf(SAFE_NEW.singletonL2), SAFE_NEW.fallbackHandler, owners, 2);
    const state = await open(theirs);
    expect(state).toMatchObject({ version: null, named: '1.5.0', threshold: 2 });
    const tx = safePayment(fresh(), 0n, 0n);
    expect(await prepareSafeExec(rpc, theirs, tx, [await sign(1, theirs, tx)], owners[0])).toEqual({ why: 'not-signable' });
    log('clone with other code: not-a-safe; proxy on an unknown singleton:', state.version, 'calling itself', state.named);
  }, 180_000);

  it('says a module, a guard and a handler that is not Safe\'s', async () => {
    const safe = await makeOn(SAFE_NEW.factory, SAFE_NEW.singletonL2, SAFE_NEW.fallbackHandler, owners, 2);
    const guard = fresh();
    // Answers 1 to everything, which is yes to "are you a guard?".
    await rpc.call('anvil_setCode', [guard, '0x600160005260206000f3']);
    const module = fresh();
    const handler = fresh();
    let nonce = 0n;
    for (const data of [
      abiCall('enableModule(address)', [{ address: module }]),
      abiCall('setFallbackHandler(address)', [{ address: handler }]),
      abiCall('setGuard(address)', [{ address: guard }]),
    ]) {
      const tx: SafeTx = { ...safeRejection(safe, nonce++), data: toHexData(data) };
      const signatures = [await sign(0, safe, tx), await sign(1, safe, tx)];
      expect(await prepareSafeExec(rpc, safe, tx, signatures, owners[0])).toEqual({ why: 'unsupported' });
      const signed = await safeSignatures(rpc, await open(safe), tx, signatures);
      await send(0, { to: safe, value: 0n, data: encodeExecTransaction(tx, joinSignatures(signed)) });
    }
    const state = await open(safe);
    expect(state).toMatchObject({ version: '1.5.0', modules: [module], guard, foreignHandler: handler });
    log('module, guard, foreign handler:', { modules: state.modules, guard: state.guard, handler: state.foreignHandler });
  }, 180_000);

  it('shows a Safe older than 1.3.0 and signs nothing for it', async ({ skip }) => {
    const old = OLD['1.1.1'];
    await needs(skip, Object.values(old));
    const code = await rpc.call<string>('eth_getCode', [old.factory, 'latest']);
    if (`0x${bytesToHex(keccak_256(hexToBytes(code.slice(2))))}` !== FACTORY_1_1_1) {
      skipSaying(skip, `the factory at ${old.factory} is not Safe's published build: the wallet reads a Safe it makes as not-a-safe`);
    }
    const safe = await makeOn(old.factory, old.singleton, old.handler, owners, 2);
    const state = await open(safe);
    expect(state).toMatchObject({ version: null, named: '1.1.1', owners, threshold: 2 });
    const tx = safePayment(fresh(), 0n, 0n);
    expect(await prepareSafeExec(rpc, safe, tx, [await sign(1, safe, tx)], owners[0])).toEqual({ why: 'not-signable' });
    log('1.1.1 Safe: version', state.version, 'calling itself', state.named, state.owners.length, 'owners');
  }, 120_000);

  it('opens a Safe made by somebody else', async ({ skip }) => {
    if (!EXISTING) skipSaying(skip, 'EVM_SAFE_EXISTING names no Safe to open');
    const state = await open(EXISTING!);
    const carrying: string[] = [];
    for (const owner of state.owners) {
      if ((await rpc.call<string>('eth_getCode', [owner, 'latest'])) !== '0x') carrying.push(owner);
    }
    log('existing Safe', {
      version: state.version,
      owners: state.owners.length,
      threshold: state.threshold,
      nonce: state.nonce,
      modules: state.modules.length,
      guard: state.guard,
      foreignHandler: state.foreignHandler,
      ownersCarryingCode: carrying.length,
    });
    expect(state.version).not.toBe(null);
    expect(state.owners.length).toBeGreaterThanOrEqual(state.threshold);
    // A payment of it that this wallet's account is no owner of: not one signature.
    const tx = safePayment(fresh(), 0n, state.nonce);
    expect(await prepareSafeExec(rpc, state.address, tx, [await sign(0, state.address, tx)], owners[0])).toEqual({ why: 'too-few', have: 0, need: state.threshold });
  }, 120_000);
});
