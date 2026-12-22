// What Magic kept of payment channels, multisigs and the multisigs' waiting transactions, as typed
// records (the Android app is an update of Magic; platforms/android/.../MagicRecordsPlugin.kt gives
// the copies the first start sealed).
//
// The shapes are those of Magic's own toJson and fromJson. Each list is a JSON object, name to record:
// the P2SH address for a channel or a multisig, the transaction's id for a waiting one. A record with
// a field of the wrong shape is left out and named in `unread`, never the list with it: a person must
// learn that something of theirs could not be read. Nothing here checks a script or a signature.

import { nativeMagicRecords } from '#platform-native';
import type { MagicCopies, NativeMagicRecords } from '../platform/types';
import type { ChainId } from './chain/chainParams';

export interface MagicUtxo {
  txid: string;
  vout: number;
  valueSats: bigint;
  confirmedHeight: number | null;
  /** Null: the chain's own coin. */
  symbol: string | null;
}

export interface MagicChannel {
  chainId: ChainId;
  /** The channel's P2SH address, as Magic worked it out. */
  address: string;
  myRole: 'sender' | 'receiver';
  senderPubkey: string;
  receiverPubkey: string;
  senderAddress: string;
  receiverAddress: string;
  /** The script's timeout: Magic sets one of the two. */
  timeoutBlocks: number | null;
  timeoutMinutes: number | null;
  /** The coins Magic last saw in it. */
  utxos: MagicUtxo[];
  latestCommitmentHex: string | null;
  latestSenderSigsHex: string[] | null;
  /** Sats by asset name; the chain's own coin is 'EVR', on Ravencoin too. */
  offeredAmounts: Record<string, bigint>;
  remainderSats: bigint | null;
  createdAt: string;
  hidden: boolean;
}

export interface MagicMultisig {
  chainId: ChainId;
  /** The multisig's P2SH address, as Magic worked it out. */
  address: string;
  participantPubkeys: string[];
  threshold: number;
  label: string | null;
  utxos: MagicUtxo[];
  createdAt: string;
  hidden: boolean;
}

export interface MagicMultisigTransaction {
  chainId: ChainId;
  id: string;
  p2shAddress: string;
  /** The transaction as far as it is signed. */
  partialTxHex: string;
  proposerPubkey: string;
  description: string | null;
  /** One entry an input: signature hex by signer's pubkey. */
  signatures: Record<string, string>[];
  threshold: number;
  createdAt: string;
  rejectorPubkeys: string[];
  dismissed: boolean;
  /** Set once it no longer waits: sent, rejected, cancelled or its coins spent. */
  terminalAt: string | null;
  broadcastTxid: string | null;
}

/** Something of Magic's that could not be read. */
export interface MagicUnread {
  kind: 'channel' | 'multisig' | 'transaction';
  /** Magic's name for the chain; `chainId` is null when this wallet has no such chain. */
  chain: string;
  chainId: ChainId | null;
  /** The record's address (a transaction's id); null when it is the whole list of this kind and chain. */
  name: string | null;
  /** `locked`: the phone cannot open the copy. `damaged`: not what Magic writes at all. `field`: one
   *  field of the record is wrong. `chain`: a chain this wallet does not have. */
  why: 'locked' | 'damaged' | 'field' | 'chain';
  field?: string;
}

export interface MagicRecords {
  channels: MagicChannel[];
  multisigs: MagicMultisig[];
  transactions: MagicMultisigTransaction[];
  unread: MagicUnread[];
}

const KINDS: Record<string, MagicUnread['kind']> = { channels: 'channel', multisigs: 'multisig', multisigTransactions: 'transaction' };
const CHAINS: Partial<Record<string, ChainId>> = {
  evrmore_mainnet: 'evrmore-mainnet',
  evrmore_testnet: 'evrmore-testnet',
  ravencoin_mainnet: 'ravencoin-mainnet',
};

type Json = Record<string, unknown>;
type Is<T> = (value: unknown) => value is T;

class BadField extends Error {
  constructor(readonly field: string) {
    super(field);
  }
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';
const isFlag = (v: unknown): v is boolean => typeof v === 'boolean';
const isInteger = (v: unknown): v is number => Number.isSafeInteger(v);
const isCount = (v: unknown): v is number => isInteger(v) && v >= 0;
const isRole = (v: unknown): v is MagicChannel['myRole'] => v === 'sender' || v === 'receiver';
const isList = (v: unknown): v is unknown[] => Array.isArray(v);
const isTexts = (v: unknown): v is string[] => isList(v) && v.every(isText);
const isSignatures = (v: unknown): v is Record<string, string>[] =>
  isList(v) && v.every((input) => isObject(input) && Object.values(input).every(isText));
// Magic writes every amount as a number.
const isSignedSats = (v: unknown): v is number | bigint => typeof v === 'bigint' || isInteger(v);
const isSats = (v: unknown): v is number | bigint => isSignedSats(v) && v >= 0;
const isAmounts = (v: unknown): v is Record<string, number | bigint> => isObject(v) && Object.values(v).every(isSats);

// Dart writes a 64-bit amount in full and JSON.parse would round one above 2^53, so an integer that
// long goes in as an object, which no text can be, and comes out a bigint. Text is matched first, so
// digits inside it stay as they are.
const TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g;
const LONG_INTEGER = /^-?\d{16,}$/;
const MARK = '\u0000int';

function parseExact(json: string): unknown {
  const marked = json.replace(TOKEN, (token) => (LONG_INTEGER.test(token) ? `{"\\u0000int":"${token}"}` : token));
  return JSON.parse(marked, (_, value: unknown) => {
    if (!isObject(value) || Object.keys(value).length !== 1) return value;
    // A map's keys can come from other people: only what could have been put in here is taken back.
    const digits = value[MARK];
    return isText(digits) && LONG_INTEGER.test(digits) ? BigInt(digits) : value;
  });
}

function need<T>(record: Json, field: string, is: Is<T>): T {
  const value = record[field];
  if (!is(value)) throw new BadField(field);
  return value;
}

/** Left out and null are the same to Magic's fromJson. */
function may<T>(record: Json, field: string, is: Is<T>): T | null {
  return record[field] === undefined || record[field] === null ? null : need(record, field, is);
}

function utxo(value: unknown): MagicUtxo {
  if (!isObject(value)) throw new BadField('utxos');
  return {
    txid: need(value, 'txid', isText),
    vout: need(value, 'vout', isCount),
    valueSats: BigInt(need(value, 'valueSats', isSats)),
    confirmedHeight: may(value, 'confirmedHeight', isInteger),
    symbol: may(value, 'symbol', isText),
  };
}

const utxos = (record: Json): MagicUtxo[] => may(record, 'utxos', isList)?.map(utxo) ?? [];

/** Magic's first channels kept one coin in fields of its own, and still spends that when the list is empty. */
function channelCoins(record: Json): MagicUtxo[] {
  const listed = utxos(record);
  if (listed.length > 0) return listed;
  const txid = may(record, 'fundingTxid', isText);
  const vout = may(record, 'fundingVout', isCount);
  const value = may(record, 'fundingValueSats', isSats);
  if (txid === null || vout === null || value === null) return [];
  return [{ txid, vout, valueSats: BigInt(value), confirmedHeight: may(record, 'fundingConfirmedHeight', isInteger), symbol: null }];
}

function offeredAmounts(record: Json): Record<string, bigint> {
  const amounts = may(record, 'offeredAmounts', isAmounts);
  if (amounts) return Object.fromEntries(Object.entries(amounts).map(([asset, sats]) => [asset, BigInt(sats)]));
  // Older records: one amount and its asset.
  const sats = may(record, 'payAmountSats', isSats);
  return sats ? { [may(record, 'payAssetSymbol', isText) ?? 'EVR']: BigInt(sats) } : {};
}

function channel(record: Json, chainId: ChainId, address: string): MagicChannel {
  const remainder = may(record, 'remainderSats', isSignedSats);
  return {
    chainId,
    address,
    myRole: need(record, 'myRole', isRole),
    senderPubkey: need(record, 'senderPubkey', isText),
    receiverPubkey: need(record, 'receiverPubkey', isText),
    senderAddress: need(record, 'senderAddress', isText),
    receiverAddress: need(record, 'receiverAddress', isText),
    timeoutBlocks: may(record, 'timeoutBlocks', isCount),
    timeoutMinutes: may(record, 'timeoutMinutes', isCount),
    utxos: channelCoins(record),
    latestCommitmentHex: may(record, 'latestCommitmentHex', isText),
    latestSenderSigsHex: may(record, 'latestSenderSigsHex', isTexts),
    offeredAmounts: offeredAmounts(record),
    remainderSats: remainder === null ? null : BigInt(remainder),
    createdAt: need(record, 'createdAt', isText),
    hidden: may(record, 'hidden', isFlag) ?? false,
  };
}

function multisig(record: Json, chainId: ChainId, address: string): MagicMultisig {
  return {
    chainId,
    address,
    participantPubkeys: need(record, 'participantPubkeys', isTexts),
    threshold: need(record, 'threshold', isCount),
    label: may(record, 'label', isText),
    utxos: utxos(record),
    createdAt: need(record, 'createdAt', isText),
    hidden: may(record, 'hidden', isFlag) ?? false,
  };
}

function transaction(record: Json, chainId: ChainId): MagicMultisigTransaction {
  return {
    chainId,
    id: need(record, 'id', isText),
    p2shAddress: need(record, 'p2shAddress', isText),
    partialTxHex: need(record, 'partialTxHex', isText),
    proposerPubkey: need(record, 'proposerPubkey', isText),
    description: may(record, 'description', isText),
    signatures: need(record, 'signatures', isSignatures),
    threshold: need(record, 'threshold', isCount),
    createdAt: need(record, 'createdAt', isText),
    rejectorPubkeys: may(record, 'rejectorPubkeys', isTexts) ?? [],
    dismissed: may(record, 'dismissed', isFlag) ?? false,
    terminalAt: may(record, 'terminalAt', isText),
    broadcastTxid: may(record, 'broadcastTxid', isText),
  };
}

export function parseMagicRecords({ values, unreadable }: MagicCopies): MagicRecords {
  const out: MagicRecords = { channels: [], multisigs: [], transactions: [], unread: [] };

  /** Reports for one list, `channels:<chain>` and the like. */
  const listOf = (store: string) => {
    const [prefix, chain] = store.split(':');
    const kind = KINDS[prefix];
    const chainId = CHAINS[chain] ?? null;
    const unread = (name: string | null, why: MagicUnread['why'], field?: string) =>
      out.unread.push({ kind, chain, chainId, name, why, ...(field === undefined ? {} : { field }) });
    return { kind, chain, chainId, unread };
  };

  for (const store of unreadable) listOf(store).unread(null, 'locked');

  for (const [store, text] of Object.entries(values)) {
    if (text === '') continue;
    const { kind, chain, chainId, unread } = listOf(store);
    let records: unknown;
    try {
      records = parseExact(text);
    } catch {
      records = null;
    }
    if (!isObject(records)) {
      unread(null, 'damaged');
      continue;
    }
    for (const [name, record] of Object.entries(records)) {
      if (!chainId) unread(name, 'chain');
      else if (!isObject(record)) unread(name, 'damaged');
      else {
        try {
          // Magic files a record under its own chain: one that says another is not to be trusted with either.
          if (record.blockchain !== chain) throw new BadField('blockchain');
          if (kind === 'channel') out.channels.push(channel(record, chainId, name));
          else if (kind === 'multisig') out.multisigs.push(multisig(record, chainId, name));
          else out.transactions.push(transaction(record, chainId));
        } catch (e) {
          if (!(e instanceof BadField)) throw e;
          unread(name, 'field', e.field);
        }
      }
    }
  }
  return out;
}

/** What Magic left on this phone; nothing outside the Android app. Rejects when the phone cannot be asked. */
export async function readMagicRecords(source: NativeMagicRecords | null = nativeMagicRecords): Promise<MagicRecords> {
  return parseMagicRecords(source ? await source.read() : { values: {}, unreadable: [] });
}
