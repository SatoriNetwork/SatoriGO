// Shared wallets on a real Evrmore node: regtest only, with mainnet's rules for
// what is relayed. Each case funds a group of throwaway keys, proposes, reviews
// and signs a payment with the wallet's engine, and asks the node whether it
// takes it. Where MAGIC_SIGN is set, Magic's own code signs one half.
//
// Run:
//   EVRMORE_CLI='evrmore-cli -regtest -datadir=<dir> -rpcport=<port>' \
//   MAGIC_SIGN='<command that reads a signing job on stdin and prints the signatures>' \
//   npx vite-node scripts/multisig-regtest.ts
//
// The node needs -addressindex -assetindex -txindex, a funded wallet, and
// -acceptnonstdtxn=0 to mean what mainnet would. The signing job is
// {chain, key, record}; the answer {signatures, finalHex?}.

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import * as secp256k1 from '@noble/secp256k1';
import { EVRMORE_TESTNET as NET } from '../src/services/chain/chainParams';
import type { ElectrumClient } from '../src/services/chain/electrumTypes';
import { scriptToElectrumScripthash } from '../src/services/chain/keys';
import {
  finalTransaction,
  joinSignatures,
  makeGroup,
  proposeSpend,
  reviewProposal,
  signProposal,
  spentCoins,
  type Group,
  type ProposalRecord,
  type Review,
  type SpendRequest,
} from '../src/services/chain/multisig';
import { p2shOutputScript, p2shScriptSig, readP2shUtxos, txFromHex } from '../src/services/chain/p2sh';
import { serializeSignedTx } from '../src/services/chain/txBuilder';

const EVR = 100_000_000n;
const [cli, ...cliFlags] = (process.env.EVRMORE_CLI ?? '').split(' ').filter(Boolean);
if (!cli || !cliFlags.includes('-regtest')) throw new Error('set EVRMORE_CLI to an evrmore-cli command with -regtest');
const magicSign = (process.env.MAGIC_SIGN ?? '').split(' ').filter(Boolean);

function node(...args: string[]): string {
  return execFileSync(cli, [...cliFlags, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
const json = <T>(...args: string[]): T => JSON.parse(node(...args)) as T;
const mine = () => node('generatetoaddress', '1', node('getnewaddress'));
const coinText = (sats: bigint) => `${sats / EVR}.${String(sats % EVR).padStart(8, '0')}`;

interface Unspent {
  txid: string;
  outputIndex: number;
  satoshis: number;
  assetName?: string;
}

/** What is on an address, as the node's index has it: coins, then assets. */
function unspentAt(address: string): Unspent[] {
  const coins = json<Unspent[]>('getaddressutxos', JSON.stringify({ addresses: [address] }));
  const assets = json<Unspent[]>('getaddressutxos', JSON.stringify({ addresses: [address], assetName: '*' }));
  return [...coins.filter((u) => !u.assetName || u.assetName === 'EVR'), ...assets];
}

const held = (address: string, assetName?: string) =>
  unspentAt(address)
    .filter((u) => (assetName ? u.assetName === assetName : !u.assetName || u.assetName === 'EVR'))
    .reduce((t, u) => t + BigInt(u.satoshis), 0n);

/** The wallet's own reading of the chain, answered by the node. */
const addresses = new Map<string, string>();
const client = {
  isConnected: () => true,
  connect: async () => {},
  close: () => {},
  endpoint: () => null,
  request: async (method: string, params: unknown[]) => {
    if (method === 'blockchain.scripthash.listunspent') {
      return unspentAt(addresses.get(params[0] as string)!).map((u) => ({
        tx_hash: u.txid,
        tx_pos: u.outputIndex,
        height: 1,
        value: u.satoshis,
        asset: u.assetName && u.assetName !== 'EVR' ? u.assetName : null,
      }));
    }
    if (method === 'blockchain.transaction.get') return node('getrawtransaction', params[0] as string);
    throw new Error(`not answered here: ${method}`);
  },
} as unknown as ElectrumClient;

function newKey() {
  const privateKey = new Uint8Array(randomBytes(32));
  return { privateKey, pubkey: bytesToHex(secp256k1.getPublicKey(privateKey, true)) };
}

interface Wallet {
  group: Group;
  /** The members' private keys, in the order the script names them. */
  keys: Uint8Array[];
}

function newGroup(m: number, n: number): Wallet {
  const made = Array.from({ length: n }, newKey);
  const group = makeGroup(m, made.map((k) => k.pubkey), NET);
  addresses.set(scriptToElectrumScripthash(p2shOutputScript(group.script)), group.address);
  return { group, keys: group.pubkeys.map((p) => made.find((k) => k.pubkey === p)!.privateKey) };
}

function fund({ group }: Wallet, ...amounts: bigint[]) {
  for (const amount of amounts) node('sendtoaddress', group.address, coinText(amount));
  mine();
}

let assets = 0;
/** A new asset of 100, `amounts` of it then sent to the group. */
function fundAsset({ group }: Wallet, amounts: bigint[], suffix = ''): string {
  const name = `MSIG${Date.now() % 100_000_000}X${assets++}${suffix}`;
  node('issue', name, '100');
  mine();
  for (const amount of amounts) node('transfer', name, String(amount / EVR), group.address);
  mine();
  return name;
}

const outsider = () => node('getnewaddress');

async function propose(wallet: Wallet, over: Partial<SpendRequest> & Pick<SpendRequest, 'to' | 'amount'>) {
  return proposeSpend({
    group: wallet.group,
    coins: await readP2shUtxos(client, wallet.group.script, NET),
    satPerByte: 1100n,
    proposerPubkey: wallet.group.pubkeys[0],
    createdAt: new Date(),
    net: NET,
    ...over,
  });
}

function review(wallet: Wallet, record: ProposalRecord): Review {
  const ids = txFromHex(record.partialTxHex).inputs.map((i) => i.txid);
  const previous = new Map(ids.map((id) => [id, node('getrawtransaction', id)]));
  return reviewProposal(wallet.group, record, previous, NET);
}

const sign = (reviewed: Review, keys: Uint8Array[]) =>
  keys.reduce((done, key) => signProposal(done, done.record, key), reviewed);

/** Magic's code adds `key`'s signature to the record. */
function magic(record: ProposalRecord, key: Uint8Array) {
  const job = JSON.stringify({ chain: 'evrmore-test', key: bytesToHex(key), record });
  const out = execFileSync(magicSign[0], magicSign.slice(1), { input: job, encoding: 'utf8' });
  return JSON.parse(out) as { signatures: Record<string, string>[]; finalHex?: string };
}

function must(ok: boolean, what: string) {
  if (!ok) throw new Error(what);
}

function accepted(hex: string): { allowed: boolean; why: string } {
  const [r] = json<{ allowed: boolean; 'reject-reason'?: string }[]>('testmempoolaccept', JSON.stringify([hex]));
  return { allowed: r.allowed, why: r['reject-reason'] ?? '' };
}

function refused(hex: string, what: string) {
  const got = accepted(hex);
  must(!got.allowed, `the node took ${what}`);
  console.log(`       node refused ${what}: ${got.why}`);
}

/** The transaction with these signatures on each input, however few. */
function assembled({ group }: Wallet, record: ProposalRecord, signatures: Record<string, string>[]): string {
  const tx = txFromHex(record.partialTxHex);
  tx.inputs.forEach((input, i) => {
    const inOrder = group.pubkeys.map((k) => signatures[i][k]).filter(Boolean);
    input.scriptSig = p2shScriptSig([new Uint8Array(0), ...inOrder.map(hexToBytes)], group.script);
  });
  return serializeSignedTx(tx).rawHex;
}

function send(reviewed: Review) {
  const { rawHex, txid } = finalTransaction(reviewed);
  const got = accepted(rawHex);
  must(got.allowed, `the node refused it: ${got.why}`);
  must(node('sendrawtransaction', rawHex) === txid, 'the txid is not the one said');
  mine();
  const paid = `${rawHex.length / 2} bytes, fee ${coinText(reviewed.feeSats)}`;
  console.log(`       sent ${txid.slice(0, 16)}.. (${paid})`);
}

/** A payment one signature short is refused by the engine and by the node. */
function oneShort(wallet: Wallet, short: Review) {
  must(short.signers.length === wallet.group.threshold - 1 && !short.enough, 'not one short');
  let said = '';
  try {
    finalTransaction(short);
  } catch (e) {
    said = (e as Error).message;
  }
  must(said === 'not-enough-signatures', 'the engine finished it one short');
  refused(assembled(wallet, short.record, short.record.signatures), 'it one signature short');
}

async function plain(m: number, n: number) {
  const wallet = newGroup(m, n);
  fund(wallet, 3n * EVR, 4n * EVR);
  const to = outsider();
  const reviewed = review(wallet, await propose(wallet, { to, amount: 5n * EVR }));
  oneShort(wallet, sign(reviewed, wallet.keys.slice(0, m - 1)));
  send(sign(reviewed, wallet.keys.slice(-m)));
  must(held(to) === 5n * EVR, 'not what was sent');
  must(held(wallet.group.address) === 2n * EVR - reviewed.feeSats, 'not what was left');
}

const cases: [string, () => Promise<void>][] = [
  ['1 of 2, coins', () => plain(1, 2)],
  ['2 of 3, coins', () => plain(2, 3)],
  ['3 of 5, coins', () => plain(3, 5)],
  ['15 of 15, coins', () => plain(15, 15)],
  [
    '3 of 5, an asset and the coin for its fee, to a script address',
    async () => {
      const wallet = newGroup(3, 5);
      const asset = fundAsset(wallet, [3n * EVR, 4n * EVR]);
      fund(wallet, 2n * EVR);
      const other = newGroup(2, 3).group.address;
      const reviewed = review(wallet, await propose(wallet, { to: other, asset, amount: 5n * EVR }));
      oneShort(wallet, sign(reviewed, wallet.keys.slice(0, 2)));
      send(sign(reviewed, [wallet.keys[4], wallet.keys[1], wallet.keys[2]]));
      must(held(other, asset) === 5n * EVR, 'not what was sent');
      must(held(wallet.group.address, asset) === 2n * EVR, 'not the asset left');
      must(held(wallet.group.address) === 2n * EVR - reviewed.feeSats, 'not the coin left');
    },
  ],
  [
    '2 of 3, all the coin',
    async () => {
      const wallet = newGroup(2, 3);
      fund(wallet, 1n * EVR, 2n * EVR, 3n * EVR);
      const to = outsider();
      const reviewed = review(wallet, await propose(wallet, { to, amount: 'all' }));
      send(sign(reviewed, wallet.keys.slice(1)));
      must(held(to) === 6n * EVR - reviewed.feeSats, 'not everything');
      must(held(wallet.group.address) === 0n, 'something left');
    },
  ],
  [
    '2 of 3, all of an asset',
    async () => {
      const wallet = newGroup(2, 3);
      const asset = fundAsset(wallet, [1n * EVR, 2n * EVR]);
      fund(wallet, 2n * EVR);
      const to = outsider();
      send(sign(review(wallet, await propose(wallet, { to, asset, amount: 'all' })), wallet.keys.slice(0, 2)));
      must(held(to, asset) === 3n * EVR && held(wallet.group.address, asset) === 0n, 'not all of it');
    },
  ],
  [
    'a 30 character asset name at the lowest rate, 1 of 2',
    async () => {
      const wallet = newGroup(1, 2);
      const asset = fundAsset(wallet, [5n * EVR], 'Y'.repeat(16));
      fund(wallet, 2n * EVR);
      const reviewed = review(wallet, await propose(wallet, { to: outsider(), asset, amount: 1n * EVR, satPerByte: 1n }));
      send(sign(reviewed, wallet.keys.slice(0, 1)));
    },
  ],
  [
    'change too small to keep goes to the fee',
    async () => {
      const wallet = newGroup(2, 3);
      fund(wallet, 2n * EVR);
      const to = outsider();
      const { feeSats } = review(wallet, await propose(wallet, { to, amount: 1n * EVR }));
      const reviewed = review(wallet, await propose(wallet, { to, amount: 2n * EVR - feeSats - 545n }));
      must(reviewed.outputs.length === 1 && reviewed.feeSats === feeSats + 545n, 'change was kept');
      send(sign(reviewed, wallet.keys.slice(0, 2)));
    },
  ],
  [
    'two proposals over one coin',
    async () => {
      const wallet = newGroup(2, 3);
      fund(wallet, 3n * EVR);
      const first = review(wallet, await propose(wallet, { to: outsider(), amount: 1n * EVR }));
      const second = sign(review(wallet, await propose(wallet, { to: outsider(), amount: 2n * EVR })), wallet.keys.slice(0, 2));
      must((await spentCoins(client, second)).length === 0, 'dead before anything was sent');
      send(sign(first, wallet.keys.slice(0, 2)));
      must((await spentCoins(client, second)).length === 1, 'not seen as dead');
      refused(finalTransaction(second).rawHex, 'the second payment of a spent coin');
    },
  ],
];

if (magicSign.length) {
  cases.push(
    [
      "2 of 3 with an asset, one half ours then one half Magic's",
      async () => {
        const wallet = newGroup(2, 3);
        const asset = fundAsset(wallet, [5n * EVR]);
        fund(wallet, 2n * EVR);
        const to = outsider();
        const ours = sign(review(wallet, await propose(wallet, { to, asset, amount: 3n * EVR })), [wallet.keys[2]]);
        oneShort(wallet, review(wallet, ours.record));
        const theirs = magic(ours.record, wallet.keys[0]);
        const joined = joinSignatures(ours, { ...ours.record, signatures: theirs.signatures });
        must(joined.signers.join() === [wallet.group.pubkeys[0], wallet.group.pubkeys[2]].join(), "Magic's not counted");
        must(finalTransaction(joined).rawHex === theirs.finalHex, "not the transaction Magic finishes");
        send(joined);
        must(held(to, asset) === 3n * EVR, 'not what was sent');
      },
    ],
    [
      "3 of 5, Magic's signature first, then ours",
      async () => {
        const wallet = newGroup(3, 5);
        fund(wallet, 2n * EVR, 2n * EVR);
        const to = outsider();
        const record = await propose(wallet, { to, amount: 3n * EVR });
        const theirs = magic(record, wallet.keys[3]);
        const reviewed = review(wallet, { ...record, signatures: theirs.signatures });
        must(reviewed.signers.join() === wallet.group.pubkeys[3], "Magic's not counted");
        send(sign(reviewed, [wallet.keys[0], wallet.keys[4]]));
        must(held(to) === 3n * EVR, 'not what was sent');
      },
    ],
  );
}

async function main() {
  must(json<{ chain: string }>('getblockchaininfo').chain === 'regtest', 'not a regtest node');
  let failed = 0;
  for (const [name, run] of cases) {
    console.log(`.. ${name}`);
    try {
      await run();
      console.log(`ok   ${name}`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${name}: ${(e as Error).message}`);
    }
  }
  if (!magicSign.length) console.log("NOT RUN: the cases with Magic's code (MAGIC_SIGN is not set)");
  console.log(`${cases.length - failed} of ${cases.length} passed`);
  process.exit(failed || !magicSign.length ? 1 : 0);
}

void main();
