// Stake, a vote and Unstake to the end on a local fork of Base mainnet, against Satori's own contracts: the section's
// logic and its provider (shell/walletProvider.js), then the wallet's own check (sectionAsk), and its gas plan, signer
// and broadcast, called as its Sign screen calls them. The two keys are made for the run.
//
// Opt-in only, with an anvil of your own:
//   anvil --fork-url https://mainnet.base.org --block-time 2 --port 8633
//   NO_FAR=1 SATORI_SECTION_FORK=http://127.0.0.1:8633 npx vitest run src/asks.fork.test.js
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createPublicClient, createTestClient, createWalletClient, erc20Abi, http, parseEther, zeroAddress } from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import { hubAbi, rewardsAbi, votingAbi } from './chain/abi.js';
import { DEFAULTS, SATORI_POOL } from './chain/config.js';
import { publicKey, evmAddress, signDigest } from './keys/keys.js';
import { connectedWallet } from './keys/connect.js';
import { walletProvider } from './shell/walletProvider.js';
import { createBase } from './neuron/base.js';
import { memoryDb } from '../test/memory-db.js';

const FORK = process.env.SATORI_SECTION_FORK;
const E18 = parseEther('1');

// the app's build (platform/env.js) and the Kotlin module the provider asks
vi.mock('./platform/env.js', () => ({ env: { VITE_CHAIN_ID: '8453' } }));
const ask = vi.hoisted(() => vi.fn());
vi.mock('react-native', () => ({ NativeModules: { SatoriFrame: { ask } } }));
// the wallet's build, for its modules loaded below: as its own tests have it (vitest.config.ts at the root), its EVM
// engine on
vi.hoisted(() => Object.assign(globalThis, { __EVM_ENABLED__: true, __EVM_GATEWAY_URL__: '', __EVM_CLIENT_TOKEN__: '',
  __ALCHEMY_API_KEY__: '', __NATIVE__: false, __IOS__: false }));
vi.mock('#platform-native', () => import('../../src/platform/native.off'));

const bytes = (hex) => Uint8Array.from(Buffer.from(hex.slice(2), 'hex'));

describe.skipIf(!FORK)('the section and the wallet on a fork of Base (SATORI_SECTION_FORK)', () => {
  const secret = bytes(generatePrivateKey()), aliasSecret = bytes(generatePrivateKey());
  const ME = evmAddress(publicKey(secret));
  const alias = { evmAddress: evmAddress(publicKey(aliasSecret)), signDigest: (h) => signDigest(aliasSecret, h) };
  /** What the wallet planned, by the hash it sent. */
  const planned = {};
  let node, base;

  const read = (address, abi, functionName, args) => node.readContract({ address, abi, functionName, args });
  const delegationOf = (who) => read(DEFAULTS.rewards, rewardsAbi, 'predictionDelegateInfo', [who]);
  const satori = () => read(DEFAULTS.token, erc20Abi, 'balanceOf', [ME]);

  /** Each of the action's transactions as the chain has it, said and checked. */
  async function sent(action, steps) {
    for (const { step, by, hash } of steps) {
      const { gas } = await node.getTransaction({ hash });
      const { status, gasUsed } = await node.getTransactionReceipt({ hash });
      const plan = planned[hash];
      process.stdout.write(`>> ${action}: ${step}, by the ${by}: ${status}, gas limit ${gas}, used ${gasUsed}${
        plan ? ` (the wallet's estimate ${plan.estimate}; the section had asked ${plan.asked})` : ''}\n`);
      expect(status).toBe('success');
      // the wallet's own went out with the wallet's limit, not the section's
      if (by === 'wallet') expect(gas).toBe(plan.limit);
    }
  }

  beforeAll(async () => {
    const transport = http(FORK);
    node = createPublicClient({ transport });
    const test = createTestClient({ mode: 'anvil', transport });
    // nothing is sent, and no balance set, unless this is an anvil
    expect(await node.request({ method: 'web3_clientVersion' })).toMatch(/^anvil/);
    expect(await node.getChainId()).toBe(8453);
    for (const who of [ME, alias.evmAddress, SATORI_POOL.address]) await test.setBalance({ address: who, value: E18 / 100n });
    // 10 SATORI for the wallet, out of the market's pool
    await test.impersonateAccount({ address: SATORI_POOL.address });
    const hash = await createWalletClient({ account: SATORI_POOL.address, transport }).writeContract({
      chain: null, address: DEFAULTS.token, abi: erc20Abi, functionName: 'transfer', args: [ME, 10n * E18] });
    expect((await node.waitForTransactionReceipt({ hash })).status).toBe('success');
    await test.stopImpersonatingAccount({ address: SATORI_POOL.address });

    // the wallet's side, loaded only here: a run without the fork needs none of the wallet's packages
    const evm = await import('../../src/services/chain/evm');
    const { sectionAsk, stillAllowed, answerSection } = await import('../../src/services/satoriKeys/sectionAsk');
    const { planEvmCall } = await import('../../src/store/evmCall');
    const { broadcastEvmPlan } = await import('../../src/store/evmSend');
    const chain = evm.evmChainByKey('base');
    const provider = evm.createEvmProvider(chain, { rpc: { endpoints: [FORK] } });
    const keys = { list: async () => [ME.toLowerCase()] };
    const wallets = () => [{ id: 'w1', family: 'evm', address: ME }];

    /** The person's yes on the Sign screen (screens/dapp/DappApprovalEvm.tsx): a signature, or a sent hash. */
    async function yes({ pending, account }) {
      const [tx, typed] = pending.params;
      if (pending.method === 'eth_signTypedData_v4') return evm.signTypedData(evm.parseTypedData(typed), secret);
      const plan = await planEvmCall({ provider, chain, from: account,
        nativeBalanceBase: BigInt(await provider.rpc.call('eth_getBalance', [account, 'latest'])),
        input: { to: tx.to, data: bytes(tx.data), value: BigInt(tx.value ?? 0), description: 'Transaction requested by Satori',
          allowEmptyData: true } });
      expect(plan.capRefusal).toBeNull();
      const { txid } = await broadcastEvmPlan({ provider, plan, nonces: new evm.EvmNonceTracker(),
        sign: (request) => evm.signTx(request, secret), allowBroadcast: true });
      planned[txid] = { estimate: plan.quote.gasEstimate, limit: plan.quote.gasLimit, asked: BigInt(tx.gas) };
      return txid;
    }

    // what SatoriPageHost does with a request of the section's
    ask.mockImplementation(async (address, method, params) => {
      let said;
      const section = { answer: async (answer) => void (said = answer) };
      const passed = await sectionAsk({ id: 1, account: address, method, params }, section, keys, wallets);
      if (passed && await stillAllowed(passed, section, keys, wallets)) {
        await answerSection(passed, { result: await yes(passed) }, section, keys);
      }
      if (said.result === undefined) throw Object.assign(new Error(said.message), { code: String(said.code) });
      return said.result;
    });

    const wallet = () => connectedWallet({ address: ME, name: 'Your wallet', provider: walletProvider(ME) });
    const central = { url: 'https://central.test', baseConfig: async () => null, merkleProof: async () => ({}) };
    base = createBase({ db: await memoryDb(), alias, walletAddress: ME, wallet, central: () => central, transport });
  }, 60_000);

  it('Stake, a vote while staked, Unstake', async () => {
    await sent('stake', (await base.delegate()).steps);
    let [delegate, power] = await delegationOf(ME);
    expect(delegate).toBe(alias.evmAddress);
    expect(await read(DEFAULTS.hub, hubAbi, 'allowedDelegator', [alias.evmAddress])).toBe(ME);
    [, power] = await delegationOf(alias.evmAddress);
    expect(power).toBe(10n * E18);

    const { streamId, gameId } = (await base.voteStreams()).streams.find((s) => s.approved && !s.isDefault);
    const weight = () => read(DEFAULTS.voting, votingAbi, 'weightOf', [gameId]);
    const before = await weight();
    const voted = await base.vote({ stream: streamId, amount: '1' });
    expect(voted.steps.map((s) => s.step)).toEqual(['voteWithPermit(game, amount)']);
    await sent('vote', voted.steps);
    expect(await weight()).toBe(before + E18);
    expect(await satori()).toBe(9n * E18);
    // The token's hook ran in full: the burn left the alias's power too. A limit too low for the hook would fail the
    // vote, or leave this at 10 and the wallet unable to unstake.
    [, power] = await delegationOf(alias.evmAddress);
    expect(power).toBe(9n * E18);

    await sent('unstake', (await base.undelegate()).steps);
    [delegate] = await delegationOf(ME);
    expect(delegate).toBe(zeroAddress);
    [, power] = await delegationOf(alias.evmAddress);
    expect(power).toBe(0n);
  }, 120_000);
});
