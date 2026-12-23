// For one shared wallet's payments on Evrmore (store/groupPayments.ts): a relay that keeps proposals as the Satori
// app's own server does, behind fetch, and an Electrum server whose coins can be spent. The keys are fakeGroups.ts's.

import { EVRMORE_MAINNET, type ChainNetwork } from '../services/chain/chainParams';
import type { ElectrumClient } from '../services/chain/electrumTypes';
import { scriptToElectrumScripthash } from '../services/chain/keys';
import type { ProposalRecord } from '../services/chain/multisig';
import { ELECTRUM_METHODS } from '../services/chain/network';
import { p2shAssetScript, p2shOutputScript, txFromHex } from '../services/chain/p2sh';
import { SATORI_RELAY_URL } from '../services/chain/satoriRelay';
import { serializeSignedTx, unsignedTx, type TxOut } from '../services/chain/txBuilder';
import { CoinSendHeldError, isCleanBroadcastRejection, saysAlreadyOut, UnansweredCoinSendError } from '../services/chain/unansweredSend';

interface RelayCall {
  method: string;
  path: string;
  body?: unknown;
}

type Held = Omit<ProposalRecord, 'participantPubkeys'> & { participantPubkeys?: string[] };

/** The relay's proposals. As the server: a second post under an id replaces the body and adds signatures, the
 *  first one posted under a key staying; a no stays; anyone can delete. */
export function fakeProposalRelay() {
  const held = new Map<string, Held>();
  const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  const relay = {
    calls: [] as RelayCall[],
    /** `down`: no answer. A number: that HTTP status. */
    fault: null as null | 'down' | number,
    /** Each answer waits for this. */
    hold: Promise.resolve() as Promise<unknown>,
    /** Called as a request arrives, before it is answered. */
    onCall: (() => undefined) as (call: RelayCall) => unknown,
    held,
    /** What anyone can do: post a record. */
    post(record: Held): Held {
      const was = held.get(record.id);
      const merged: Held = was
        ? {
            ...was,
            partialTxHex: record.partialTxHex || was.partialTxHex,
            description: record.description ?? was.description,
            signatures: Array.from({ length: Math.max(was.signatures.length, record.signatures.length) }, (_, i) => ({
              ...(record.signatures[i] ?? {}),
              ...(was.signatures[i] ?? {}),
            })),
            participantPubkeys: record.participantPubkeys?.length ? record.participantPubkeys : was.participantPubkeys,
            rejectorPubkeys: [...new Set([...(was.rejectorPubkeys ?? []), ...(record.rejectorPubkeys ?? [])])],
          }
        : { ...record, rejectorPubkeys: record.rejectorPubkeys ?? [] };
      held.set(merged.id, merged);
      return merged;
    },
    posts: () => relay.calls.filter((c) => c.method === 'POST' && c.path === '/multisig/transaction'),
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (!url.startsWith(SATORI_RELAY_URL)) throw new Error(`not the relay: ${url}`);
      const call = { method: init?.method ?? 'GET', path: url.slice(SATORI_RELAY_URL.length), body: init?.body ? JSON.parse(String(init.body)) : undefined };
      relay.calls.push(call);
      const { fault } = relay;
      await relay.onCall(call);
      await relay.hold;
      if (fault === 'down') throw new TypeError('fetch failed');
      if (typeof fault === 'number') return answer({ error: 'no' }, fault);
      const one = call.path.match(/^\/multisig\/transaction\/([^/]+)(\/reject)?$/);
      if (call.method === 'POST' && call.path === '/multisig/transaction') return answer(relay.post(call.body as Held));
      if (call.method === 'POST' && call.path === '/multisig/transactions/batch') {
        const asked = new Set((call.body as { pubkeys?: string[] }).pubkeys ?? []);
        return answer([...held.values()].filter((r) => r.participantPubkeys?.some((key) => asked.has(key))));
      }
      if (call.method === 'POST' && one?.[2]) {
        const record = held.get(one[1]);
        if (!record) return answer({ error: 'Not found' }, 404);
        record.rejectorPubkeys = [...new Set([...record.rejectorPubkeys, (call.body as { rejectorPubkey: string }).rejectorPubkey])];
        return answer(record);
      }
      if (call.method === 'DELETE' && one && !one[2]) {
        held.delete(one[1]);
        return answer({ ok: true });
      }
      return answer({ error: 'Not found' }, 404);
    },
  };
  return relay;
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
    raws,
    /** One transaction that pays the address of `script`: coins, and each asset by its name. Its txid. */
    pay(script: Uint8Array, coin: bigint, assets: Record<string, bigint> = {}): string {
      const outs: TxOut[] = [
        { valueSats: coin, scriptPubKey: p2shOutputScript(script) },
        ...Object.entries(assets).map(([name, amount]) => ({ valueSats: 0n, scriptPubKey: p2shAssetScript(script, name, amount, net) })),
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
          const divisions = chain.divisions[params[0] as string];
          result = divisions === undefined ? {} : { divisions, sats_in_circulation: 1, reissuable: 0, has_ipfs: 0 };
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

/** The wallet's service as far as a shared wallet's payments use it, for vi.mock of chain/liveWallet. `wallet`
 *  says whose keys and which server, and with `held` the words of a send the wallet holds back. Its broadcast is
 *  the wallet's own in small: gated and single use; bytes that are out already are sent; a clean refusal is
 *  thrown; an answer that never came is looked for by the txid and, not seen, thrown as unanswered. */
export function fakeLiveWallet(wallet: {
  access: null | (() => Promise<unknown>);
  client: null | { request(method: string, params: unknown[]): Promise<unknown> };
  held?: string | null;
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
