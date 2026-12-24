// For shared wallets on Evrmore: what other members' phones leave on the relays of one's payments
// (store/groupPayments.ts; fakeRelays.ts, for the test's vi.mock of services/nostr/relays), and the Electrum server
// of these and of the list (store/groupList.ts), whose coins can be spent. The keys are fakeGroups.ts's.

import { concatBytes, hexToBytes } from '@noble/hashes/utils';
import { EVRMORE_MAINNET, type ChainNetwork } from '../services/chain/chainParams';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { scriptToElectrumScripthash } from '../services/chain/keys';
import { proposeSpend, reviewProposal, signProposal, type ProposalRecord, type Review, type SpendRequest } from '../services/chain/multisig';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { p2shAssetScript, p2shOutputScript, readP2shUtxos, txFromHex } from '../services/chain/p2sh';
import { noLetters, paymentLetters, paymentsFrom, signatureLetters } from '../services/nostr/groupNotes';
import { KIND, type Kind } from '../services/nostr/kinds';
import { nameOnRelays } from '../services/nostr/note';
import { serializeSignedTx, unsignedTx, type TxOut } from '../services/chain/txBuilder';
import { CoinSendHeldError, isCleanBroadcastRejection, saysAlreadyOut, UnansweredCoinSendError } from '../services/chain/unansweredSend';
import { openedNote, RelaySettings, UNREADABLE_ASSET, writtenBy, type FakeKey } from './fakeGroups';
import { fakeRelays, type RelayCall } from './fakeRelays';

/** The relays as the payments see them: made anew, holding nothing. */
export function fakeProposalRelay() {
  fakeRelays.reset();
  return Object.assign(new RelaySettings(), {
    /** What other members' phones write of a payment: the payment by the member it names as proposer, else by its
     *  first member, and each signature and no by the phone of the member it is of. */
    post(record: ProposalRecord) {
      const members = record.participantPubkeys;
      fakeRelays.given([
        ...writtenBy(members.includes(record.proposerPubkey) ? record.proposerPubkey : members[0], paymentLetters(record)),
        ...Object.keys(record.signatures[0] ?? {}).flatMap((signer) => writtenBy(signer, signatureLetters(record, signer))),
        ...(record.rejectorPubkeys ?? []).flatMap((rejector) => writtenBy(rejector, noLetters(record.id, members, rejector))),
      ]);
    },
    /** The payments the relays hold, by id, as a member reads them. */
    held: (): Map<string, ProposalRecord> => new Map(paymentsFrom(fakeRelays.notes().flatMap(openedNote)).map((p) => [p.id, p])),
    /** Each time this phone told a payment. */
    posts: (): RelayCall[] => fakeRelays.calls.filter((call) => 'publish' in call && call.publish.some((n) => n.kind === KIND.SHARED_PAYMENT)),
    /** Every relay loses what `writer` wrote of this kind. */
    lose(kind: Kind, writer: string) {
      fakeRelays.notes().filter((n) => n.kind === kind && n.pubkey === nameOnRelays(writer)).forEach(fakeRelays.lose);
    },
    /** Every relay loses all it had. */
    clear() {
      fakeRelays.notes().forEach(fakeRelays.lose);
    },
  });
}

export type FakeProposalRelay = ReturnType<typeof fakeProposalRelay>;

interface Row {
  tx_hash: string;
  tx_pos: number;
  height: number;
  value: number;
}

/** What an address is filed under: the lock alone, whatever asset follows it. */
const filedUnder = (script: Uint8Array) => scriptToElectrumScripthash(script.slice(0, script[0] === 0x76 ? 25 : 23));

/** An Electrum server over a chain of its own: what is paid in can be spent once, and a transaction it takes is
 *  in the mempool until mine(). */
export function fakeSpendingChain(net: ChainNetwork = EVRMORE_MAINNET) {
  const raws = new Map<string, string>();
  const unspent = new Map<string, Row[]>();
  const history = new Map<string, { tx_hash: string; height: number }[]>();
  let paid = 0;
  let tip = 100;

  function file(txid: string, rawHex: string, outs: readonly TxOut[], height: number, touched: string[] = []) {
    raws.set(txid, rawHex);
    // The amounts the server says are not believed: each is read from its transaction.
    outs.forEach((out, tx_pos) => {
      const at = filedUnder(out.scriptPubKey);
      unspent.set(at, [...(unspent.get(at) ?? []), { tx_hash: txid, tx_pos, height, value: 1 }]);
      touched.push(at);
    });
    for (const at of new Set(touched)) history.set(at, [...(history.get(at) ?? []), { tx_hash: txid, height }]);
  }

  /** As a node: every input is there to spend, or it is refused by the network's rules. */
  function accept(rawHex: string): string {
    const tx = txFromHex(rawHex);
    const { txid } = serializeSignedTx(tx);
    if (raws.has(txid)) throw new Error(`Electrum error: the transaction was rejected by network rules.\n\ntransaction already in block chain\n[${rawHex}] (code 1)`);
    const spent = tx.inputs.map((input) => {
      for (const [at, rows] of unspent) if (rows.some((r) => r.tx_hash === input.txid && r.tx_pos === input.vout)) return at;
      throw new Error(`Electrum error: the transaction was rejected by network rules.\n\nbad-txns-inputs-missingorspent\n[${rawHex}] (code 1)`);
    });
    tx.inputs.forEach((input, i) => {
      unspent.set(spent[i], unspent.get(spent[i])!.filter((r) => !(r.tx_hash === input.txid && r.tx_pos === input.vout)));
    });
    file(txid, rawHex, tx.outputs, 0, spent);
    return txid;
  }

  const chain = {
    /** Each request, as it arrives. */
    calls: [] as { method: string; params: unknown[] }[],
    /** No answer to anything. */
    down: false,
    /** Called before a request is answered, and after it was carried out: throwing there is an answer lost. */
    before: (() => undefined) as (method: string, params: unknown[]) => unknown,
    after: (() => undefined) as (method: string, params: unknown[]) => unknown,
    /** An asset's divisions, by its name. */
    divisions: {} as Record<string, number>,
    /** All the server says of an asset, by its name, where a test needs more than its divisions. */
    assets: {} as Record<string, unknown>,
    raws,
    scripthash: (script: Uint8Array) => scriptToElectrumScripthash(p2shOutputScript(script)),
    /** The script hashes whose coins were asked for. */
    get asked(): string[] {
      return chain.calls.filter((call) => call.method === ELECTRUM_METHODS.listUnspent).map((call) => call.params[0] as string);
    },
    /** One transaction that pays the address of `script`: coins, each asset by its name, and `unreadable` outputs
     *  this wallet cannot read. Its txid. */
    pay(script: Uint8Array, coin: bigint, assets: Record<string, bigint> = {}, unreadable = 0): string {
      const outs: TxOut[] = [
        { valueSats: coin, scriptPubKey: p2shOutputScript(script) },
        ...Object.entries(assets).map(([name, amount]) => ({ valueSats: 0n, scriptPubKey: p2shAssetScript(script, name, amount, net) })),
        ...Array.from({ length: unreadable }, () => ({ valueSats: 0n, scriptPubKey: concatBytes(p2shOutputScript(script), hexToBytes(UNREADABLE_ASSET)) })),
      ];
      const tx = serializeSignedTx(unsignedTx([{ txid: (++paid).toString(16).padStart(64, '0'), vout: 0 }], outs));
      file(tx.txid, tx.rawHex, outs, ++tip);
      return tx.txid;
    },
    /** What another member's phone does: sends a signed transaction. */
    accept,
    /** The mempool goes into a block. */
    mine() {
      tip++;
      for (const rows of [...unspent.values(), ...history.values()]) for (const r of rows) if (r.height <= 0) r.height = tip;
    },
    client: {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      request: async (method: string, params: unknown[] = []) => {
        chain.calls.push({ method, params });
        if (chain.down) throw new Error('no answer');
        await chain.before(method, params);
        let result: unknown;
        if (method === ELECTRUM_METHODS.listUnspent) result = [...(unspent.get(params[0] as string) ?? [])];
        else if (method === ELECTRUM_METHODS.getHistory) result = [...(history.get(params[0] as string) ?? [])];
        else if (method === ELECTRUM_METHODS.txBroadcast) result = accept(params[0] as string);
        else if (method === ELECTRUM_METHODS.assetGetMeta) {
          const name = params[0] as string;
          const divisions = chain.divisions[name];
          result = name in chain.assets ? chain.assets[name] : divisions === undefined ? {} : { divisions, sats_in_circulation: 1, reissuable: 0, has_ipfs: 0 };
        } else if (method === ELECTRUM_METHODS.txGet) {
          result = raws.get(params[0] as string);
          if (!result) throw new Error('Electrum error: No such mempool or blockchain transaction');
        } else throw new Error(`unexpected method ${method}`);
        await chain.after(method, params);
        return result as never;
      },
    } as ElectrumClient,
  };
  return chain;
}

export type FakeSpendingChain = ReturnType<typeof fakeSpendingChain>;

/** What a member's phone makes: a payment of one coin of EVR out of `spend.group` to `spend.to` as `chain` holds it,
 *  unless `spend` says otherwise, signed by each of `signers`. */
export async function memberProposal(
  chain: FakeSpendingChain,
  spend: Partial<SpendRequest> & Pick<SpendRequest, 'group' | 'to' | 'proposerPubkey'>,
  signers: readonly FakeKey[] = [],
): Promise<Review> {
  const coins = await readP2shUtxos(chain.client, spend.group.script, EVRMORE_MAINNET);
  const record = proposeSpend({ coins, amount: 100_000_000n, satPerByte: 1100n, createdAt: new Date('2026-05-06T07:08:09Z'), net: EVRMORE_MAINNET, ...spend });
  let review = reviewProposal(spend.group, record, new Map(coins.map((c) => [c.txid, chain.raws.get(c.txid)!])), EVRMORE_MAINNET);
  for (const s of signers) review = signProposal(review, review.record, s.privateKey);
  return review;
}

/** Puts on screen the member who has `keys`: what fakeLiveWallet's `wallet` answers with from here. The network is
 *  asked at each call, so that a test can change it under an open page. */
export function asMember(
  wallet: Pick<Parameters<typeof fakeLiveWallet>[0], 'access' | 'client'>,
  chain: FakeSpendingChain,
  keys: readonly FakeKey[],
  net: () => ChainNetwork = () => EVRMORE_MAINNET,
) {
  wallet.access = async () => ({ client: chain.client, net: net(), keys, next: async () => null });
  wallet.client = chain.client;
}

/** The wallet's service as far as a shared wallet's payments use it, for vi.mock of chain/liveWallet. `wallet`
 *  says whose keys and which server, and with `held` the words of a send the wallet holds back. Its broadcast is
 *  the wallet's own in small: gated and single use; bytes that are out already are sent; a clean refusal is
 *  thrown; an answer that never came is looked for by the txid and, not seen, thrown as unanswered. */
export function fakeLiveWallet(wallet: {
  access: null | (() => Promise<unknown>);
  client: null | { request(method: string, params: unknown[]): Promise<unknown> };
  held?: string | null;
  /** The assets the wallet was told to forget what it had read of. */
  forgot?: string[];
}) {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    allowBroadcast = false;
    network() {
      return 'mainnet';
    }
    isUnlocked() {
      return true;
    }
    activeWalletFamily() {
      return 'evrmore';
    }
    lock() {}
    forgetAssetMeta(name: string) {
      wallet.forgot?.push(name);
    }
    async channelAccess() {
      return wallet.access!();
    }
    async broadcast(rawHex: string, txid: string) {
      if (!this.allowBroadcast) throw new BroadcastGatedError('Broadcast is disabled.');
      try {
        if (wallet.held) throw new CoinSendHeldError(wallet.held);
        let answer: unknown = null;
        try {
          answer = await wallet.client!.request(ELECTRUM_METHODS.txBroadcast, [rawHex]);
        } catch (err) {
          if (saysAlreadyOut(err)) return txid;
          if (isCleanBroadcastRejection(err)) throw err;
        }
        if (answer === txid) return txid;
        try {
          await wallet.client!.request(ELECTRUM_METHODS.txGet, [txid]);
          return txid;
        } catch {
          throw new UnansweredCoinSendError('Evrmore', txid);
        }
      } finally {
        this.allowBroadcast = false;
      }
    }
  }
  return { LiveWalletService, BroadcastGatedError };
}
