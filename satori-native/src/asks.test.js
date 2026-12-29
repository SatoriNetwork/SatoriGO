// Everything the section asks the wallet to sign, as its logic builds it on Base (8453): each button driven through the
// real logic and the real provider (shell/walletProvider.js), the wallet stood in by a throwaway key that signs what it is
// asked. What was asked is kept in test/fixtures/sectionAsks.json, and the wallet's own check is run on that file
// (src/services/satoriKeys/sectionSeam.test.ts, the wallet's suite): a change on either side that would block a button
// fails one of the two. Where a change here is meant, write the file anew (NO_FAR=1 UPDATE_ASKS=1)
// and run the wallet's test.
// The one request not made here is the link's (app.test.js has the app's own, from the same file).
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashTypedData } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { DEFAULTS } from './chain/config.js';
import { publicKey, evmAddress, signDigest } from './keys/keys.js';
import { connectedWallet } from './keys/connect.js';
import { walletProvider } from './shell/walletProvider.js';
import { createBase } from './neuron/base.js';
import { ROLES } from './neuron/roles.js';
import { adminOps } from './neuron/admin.js';
import { devFeeOps } from './neuron/devfee.js';
import { SAFE_KEYS, proposeSafe, safesOf } from './neuron/safe.js';
import { createChain, toAccount } from './chain/index.js';
import { safeService } from './chain/safe.js';
import { fakeSatori, E18, SAFE, SPLIT_C } from '../test/fake-satori.js';
import { fakeSafeService } from '../test/fake-safe-service.js';
import { memoryDb } from '../test/memory-db.js';

// the app's build (platform/env.js), and the Kotlin module the provider asks
vi.mock('./platform/env.js', () => ({ env: { VITE_CHAIN_ID: '8453' } }));
const ask = vi.hoisted(() => vi.fn());
vi.mock('react-native', () => ({ NativeModules: { SatoriFrame: { ask } } }));

const FILE = new URL('../test/fixtures/sectionAsks.json', import.meta.url);
const kept = JSON.parse(readFileSync(FILE, 'utf8'));
const { wallet: WALLET_KEY, alias: ALIAS_KEY } = kept.keys; // made for this test
const signerOf = (key) => {
  const secret = Uint8Array.from(key.slice(2).match(/../g), (b) => parseInt(b, 16));
  return { evmAddress: evmAddress(publicKey(secret)), signDigest: (h) => signDigest(secret, h) };
};
const account = privateKeyToAccount(WALLET_KEY);
const alias = signerOf(ALIAS_KEY);
const ME = account.address;
const me = ME.toLowerCase();
const OTHER = `0x${'ab'.repeat(20)}`;
const signer = (who) => signerOf(`0x${who.repeat(32)}`); // the Safe's other owners

let node, asked, refuseTyped;
const made = {}; // what each button asked, by its name
ask.mockImplementation(async (address, method, json) => {
  const params = JSON.parse(json);
  if (method === 'eth_signTypedData_v4' && refuseTyped) throw Object.assign(new Error('No typed data here.'), { code: '-32603' });
  const typed = method === 'eth_signTypedData_v4' ? JSON.parse(params[1]) : null;
  // viem's own digest of the typed data: the wallet must sign the same one, or the contract refuses the signature
  asked.push({ account: address, method, params, ...(typed && { digest: hashTypedData(typed) }) });
  if (typed) return account.signTypedData(typed);
  const [tx] = params;
  const nonce = Number(await node.request({ method: 'eth_getTransactionCount', params: [me, 'pending'] }));
  const raw = await account.signTransaction({ to: tx.to, data: tx.data, gas: BigInt(tx.gas), maxFeePerGas: BigInt(tx.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas), chainId: 8453, nonce, type: 'eip1559' });
  return node.request({ method: 'eth_sendRawTransaction', params: [raw] });
});

const central = { url: 'https://central.test', baseConfig: async () => null,
  merkleProof: async () => ({ amountWei: String(E18), proof: [`0x${'11'.repeat(32)}`], root: `0x${'12'.repeat(32)}` }) };

/** The section on ME with its wallet, over a chain arranged by `arrange`; `aliasEth` 0: the wallet pays a claim. */
async function section(arrange = () => {}, { aliasEth = 10n ** 16n } = {}) {
  const f = fakeSatori({ eth: { [me]: 10n ** 17n, [alias.evmAddress.toLowerCase()]: aliasEth } });
  node = f.rpc;
  arrange(f.s);
  const wallet = () => connectedWallet({ address: ME, name: 'Your wallet', provider: walletProvider(ME) });
  const db = await memoryDb();
  const base = createBase({ db, alias, walletAddress: ME, wallet, central: () => central, transport: f.rpc.transport });
  return { s: f.s, f, db, base, wallet };
}
/** Run `fn`, keeping what it asks under `name`. */
async function button(name, fn) {
  asked = [];
  await fn();
  expect(asked.length, `${name} asked nothing`).toBeGreaterThan(0);
  made[name] = [...(made[name] ?? []), ...asked];
}
const methods = () => asked.map((x) => x.method.replace(/^eth_/, ''));
const safeSvc = fakeSafeService({ chainId: 8453 });
beforeEach(() => {
  refuseTyped = false;
  vi.stubGlobal('fetch', vi.fn(safeSvc.fetch));
});

it('is on Base, as the app is built', () => expect(DEFAULTS.chainId).toBe(8453));

describe('Stake, Unstake, a vote, a claim and a game by hand', () => {
  it('Stake, with the invite\'s referrer set on the way', async () => {
    const { base, db } = await section();
    await db.set('referrer', OTHER);
    await button('stake', async () => expect((await base.delegate()).steps.filter((x) => x.by === 'wallet')).toHaveLength(2));
  });

  it('Unstake', async () => {
    const { base } = await section((s) => { s.delegateOf[me] = alias.evmAddress.toLowerCase(); });
    await button('unstake', () => base.undelegate());
  });

  const votable = (s) => {
    s.balance[me] = 10n * E18;
    s.streams[2] = { game: 2, named: false, cadence: 1440, history: [], name: 'gold' };
    s.approved[2] = true;
  };
  it('a vote: the permit, then its transaction', async () => {
    const { base, s } = await section(votable);
    await button('vote', () => base.vote({ stream: 2, amount: '1' }));
    expect(methods()).toEqual(['signTypedData_v4', 'sendTransaction']);
    expect(s.votes).toEqual([expect.objectContaining({ from: me, permit: true })]);
  });

  it('a vote where no permit is signed: approve, then vote', async () => {
    const { base, s } = await section(votable);
    refuseTyped = true;
    await button('vote by approve', () => base.vote({ stream: 2, amount: '1' }));
    expect(methods()).toEqual(['sendTransaction', 'sendTransaction']);
    expect(s.votes).toEqual([expect.objectContaining({ from: me, permit: false })]);
  });

  it('a claim the wallet pays for: rewards, the drop and the airdrop', async () => {
    const { base } = await section((s) => {
      s.rewards[me] = E18;
      s.airdrop[me] = E18;
      s.merkle.drop[me] = { amount: E18, proof: [`0x${'11'.repeat(32)}`] };
    }, { aliasEth: 0n });
    await button('claim', async () => {
      const r = await base.claim();
      expect([r.rewards.by, r.merkle.by, r.airdrop.by]).toEqual(['wallet', 'wallet', 'wallet']);
    });
  });

  it('a game by hand, from a wallet that is not staked, with its referrer', async () => {
    const { base, db } = await section();
    await db.set('referrer', OTHER);
    await button('game by hand', async () => expect((await base.playHand([{ gameId: 1, direction: 1 }])).by).toBe('wallet'));
  });
});

// what the market does with the wallet (neuron/market.js takeBack, setGrace, setPayout), on its channel client
it('the market\'s take back, grace and payout', async () => {
  const { base, wallet } = await section();
  const { channels } = await base.channels();
  const id = `0x${'c1'.repeat(32)}`;
  await button('take back', () => channels.withdrawTo(wallet(), id, E18));
  await button('grace', () => channels.setGrace(wallet(), id, 30 * 86_400));
  await button('payout', () => channels.setPayout(wallet(), id, OTHER));
});

describe('the special keys', () => {
  const typed = { 'split.share': '10', 'split.hand': OTHER, 'schedule.ratio': '0.999', 'schedule.hand': OTHER, 'publisher.accept': '',
    'publisher.root': `0x${'34'.repeat(32)}`, 'publisher.offer': OTHER, 'appoint.admin': OTHER, 'appoint.split': OTHER,
    'appoint.schedule': OTHER, 'appoint.loader': OTHER, 'appoint.operator': OTHER, 'appoint.floor': '3', 'appoint.top': '4',
    'appoint.bottom': '13', 'appoint.shift': '1', 'appoint.target': '10', 'wiring.controller': OTHER, 'wiring.hook': OTHER,
    'wiring.airdrop': OTHER, 'wiring.bridge': OTHER };

  it('every role action', async () => {
    const all = ROLES.flatMap((r) => r.actions.map((a) => [r.id, a.id]));
    expect(all.map(([r, a]) => `${r}.${a}`)).toEqual(Object.keys(typed)); // a new action gets its value here
    for (const [role, action] of all) {
      const { base } = await section((s) => {
        Object.assign(s, { admin: me, appoint: me, wiring: me, publisher: me });
        if (action === 'accept') Object.assign(s, { publisher: OTHER, pendingPublisher: me });
      });
      await button(`role ${role}.${action}`, () => base.roleAct(role, action, typed[`${role}.${action}`]));
    }
  });

  it('every admin action', async () => {
    const args = { capabilities: [[0, 7]], game: [2, true], relayer: [OTHER], registrationFee: ['1'], reporter: [OTHER],
      registerAdapter: ['game', OTHER, 'an adapter'], transfer: [OTHER] };
    expect(Object.keys(args)).toEqual(Object.keys(adminOps));
    for (const [op, list] of Object.entries(args)) {
      const { base } = await section((s) => {
        s.admin = me;
        s.streams[2] = { game: 2, named: false, cadence: 1440, history: [], name: 'gold' };
      });
      await button(`admin ${op}`, () => base.adminAct(op, ...list));
    }
  });

  it('every Dev Fee action', async () => {
    const mine = (s) => {
      s.splitters[SPLIT_C].slots[0].payee = me;
      s.balance[SPLIT_C] = 10n * E18;
      s.balance[`0x6c5722c65041341c16d892235ea6076f05cf4238`] = 100n * E18; // above C, waiting
    };
    const arranged = {
      claim: [mine, []],
      trigger: [mine, [OTHER]],
      moveSlot: [mine, [OTHER]],
      vote: [mine, [OTHER]],
      unvote: [mine, [OTHER]],
      redirect: [(s) => { s.splitters[SPLIT_C].authority = me; }, [OTHER]],
      offer: [(s) => { s.splitters[SPLIT_C].authority = me; }, [OTHER]],
      accept: [(s) => { s.splitters[SPLIT_C].pending = me; }, []],
      giveUp: [(s) => { s.splitters[SPLIT_C].authority = me; }, []],
    };
    expect(Object.keys(arranged)).toEqual(Object.keys(devFeeOps));
    for (const [op, [arrange, list]] of Object.entries(arranged)) {
      const { base } = await section(arrange);
      if (op === 'unvote') await base.devFeeAct('vote', SPLIT_C, ...list);
      await button(`dev fee ${op}`, () => base.devFeeAct(op, SPLIT_C, ...list));
    }
  });
});

describe('the Safe', () => {
  const rows = Array.from({ length: 40 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}, 1.5`).join('\n');
  const owned = (threshold) => (s) => {
    s.safe.owners.splice(0, 3, ME, signer('33').evmAddress, signer('44').evmAddress);
    s.safe.threshold = threshold;
  };

  it('proposes and executes', async () => {
    const { base } = await section(owned(1n));
    let hash;
    await button('safe propose', async () => ({ safeTxHash: hash } = await base.safePropose(SAFE, 'loader', 'load', rows)));
    await button('safe execute', () => base.safeExecute(SAFE, hash));
  });

  it('signs what another owner proposed', async () => {
    const { base, f } = await section(owned(3n));
    const chain = createChain({ config: DEFAULTS, transport: f.rpc.transport });
    const other = signer('33');
    const safe = (await safesOf(chain, other.evmAddress)).safes[0];
    const service = safeService({ url: DEFAULTS.safeService });
    const nonce = safe.nonce + 0n;
    const { safeTxHash } = await proposeSafe(chain, service, other, { ...safe, nonce }, [], 'root', 'renounce', '');
    await button('safe sign', () => base.safeSign(SAFE, safeTxHash));
  });
});

// The wallet's refusals that are not the person's no reach viem with no code (walletProvider.js), and viem asks again
// what fails so, where it is not told otherwise. A lost answer may be of a transaction already sent.
describe('a refusal that is not the person\'s no', () => {
  const LOST = "Your wallet's answer was lost. Check its activity before you try again.";
  const lost = async () => { throw Object.assign(new Error(LOST), { code: '4900' }); };

  it('asks for a transaction once, and says the wallet\'s words', async () => {
    const { base } = await section((s) => { s.delegateOf[me] = alias.evmAddress.toLowerCase(); });
    ask.mockClear();
    ask.mockImplementationOnce(lost);
    await expect(base.undelegate()).rejects.toThrow(LOST);
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it('asks for a signature once: typed data, and text', async () => {
    const { wallet } = await section();
    const signer = toAccount(wallet());
    for (const sign of [() => signer.signTypedData({ domain: { chainId: 8453 }, types: { A: [{ name: 'a', type: 'uint256' }] },
      primaryType: 'A', message: { a: 1n } }), () => signer.signMessage({ message: 'a link' })]) {
      ask.mockClear();
      ask.mockImplementationOnce(lost);
      await expect(sign()).rejects.toThrow(LOST);
      expect(ask).toHaveBeenCalledTimes(1);
    }
  });
});

afterAll(() => {
  if (process.env.UPDATE_ASKS) writeFileSync(FILE, `${JSON.stringify({ ...kept, asks: { link: kept.asks.link, ...made } }, null, 1)}\n`);
});

it('every request is as the wallet\'s test reads it', () => {
  if (process.env.UPDATE_ASKS) return;
  const { link, ...rest } = kept.asks;
  expect(link).toBeDefined();
  expect(made).toEqual(rest);
});
