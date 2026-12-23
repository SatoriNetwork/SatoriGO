// The Satori app's relay: where the people in a payment channel (and, beside it, in a shared wallet)
// leave each other what is not on the chain yet. It takes anything from anyone and anyone can delete
// what it holds, so nothing it says is believed here beyond its shape: what a commitment pays is read
// from its transaction and checked against its signatures, never from the amounts sent beside it.
//
// It answers no browser (no CORS headers), so on a phone main.tsx sends these requests through the
// phone's own HTTP (platform/nativeFetch.ts).

export const SATORI_RELAY_URL = 'https://mobile.satorinet.io/v1';

const TIMEOUT_MS = 20_000;
const MAX_ANSWER_CHARS = 8_000_000;
/** A standard transaction is at most 100 kB. */
const MAX_TX_CHARS = 200_000;
const MAX_SIGNATURES = 700;

/** `unreachable`: no answer, so a change may or may not have landed. `refused`: the relay said no.
 *  `answer`: it answered something that is not an answer to the question. */
export class RelayError extends Error {
  constructor(
    readonly kind: 'unreachable' | 'refused' | 'answer',
    detail = '',
  ) {
    super(`relay ${kind}${detail ? `: ${detail}` : ''}`);
    this.name = 'RelayError';
  }
}

/** One request; its JSON, null for an empty body. */
export async function relayRequest(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), TIMEOUT_MS);
  let status: number;
  let text: string;
  try {
    const res = await fetch(SATORI_RELAY_URL + path, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: timeout.signal,
    });
    status = res.status;
    text = await res.text();
  } catch {
    throw new RelayError('unreachable');
  } finally {
    clearTimeout(timer);
  }
  if (status < 200 || status >= 300) throw new RelayError(status >= 500 ? 'unreachable' : 'refused', `HTTP ${status}`);
  if (text.length > MAX_ANSWER_CHARS) throw new RelayError('answer', 'too long');
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new RelayError('answer', 'not JSON');
  }
}

async function acknowledged(method: 'POST' | 'DELETE', path: string, body?: unknown): Promise<void> {
  const answer = await relayRequest(method, path, body);
  if ((answer as { ok?: unknown } | null)?.ok !== true) throw new RelayError('answer', 'not acknowledged');
}

// ---------------------------------------------------------------------------
// Payment channels: one commitment a channel, replaced by each publish.
// ---------------------------------------------------------------------------

export interface RelayCommitment {
  p2shAddress: string;
  senderPubkey: string;
  receiverPubkey: string;
  /** The sender's half-signed spend of the channel. */
  partialTxHex: string;
  /** One signature an input, hex, the sighash byte last. */
  senderSigs: string[];
}

export interface PublishedCommitment extends RelayCommitment {
  /** In sats, by asset name, the chain's own coin as 'EVR' on Ravencoin too, as Magic writes it:
   *  what its receiver is shown. */
  offeredAmounts: Record<string, bigint>;
  remainderSats: bigint;
  fee: bigint;
}

const PUBKEY = /^0[23][0-9a-f]{64}$/i;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{26,36}$/;
const HEX = /^(?:[0-9a-f]{2})+$/i;

const isString = (value: unknown, shape: RegExp, max: number): value is string =>
  typeof value === 'string' && value.length <= max && shape.test(value);

function readCommitment(value: unknown): RelayCommitment | null {
  if (typeof value !== 'object' || value === null) return null;
  const { p2shAddress, senderPubkey, receiverPubkey, partialTxHex, senderSigs } = value as Record<string, unknown>;
  if (!isString(p2shAddress, ADDRESS, 36) || !isString(senderPubkey, PUBKEY, 66) || !isString(receiverPubkey, PUBKEY, 66)) return null;
  if (!isString(partialTxHex, HEX, MAX_TX_CHARS)) return null;
  if (!Array.isArray(senderSigs) || senderSigs.length === 0 || senderSigs.length > MAX_SIGNATURES) return null;
  if (!senderSigs.every((sig) => isString(sig, HEX, 150))) return null;
  return { p2shAddress, senderPubkey, receiverPubkey, partialTxHex, senderSigs: senderSigs as string[] };
}

export async function publishCommitment({ offeredAmounts, remainderSats, fee, ...record }: PublishedCommitment): Promise<void> {
  const offered = Object.entries(offeredAmounts).map(([name, sats]) => [name, Number(sats)] as const);
  const asset = offered.find(([name]) => name !== 'EVR');
  await acknowledged('POST', '/channel/commitment', {
    ...record,
    offeredAmounts: Object.fromEntries(offered),
    payAmountSats: offered[0]?.[1] ?? 0,
    ...(asset ? { assetSymbol: asset[0] } : {}),
    remainderSats: Number(remainderSats),
    fee: Number(fee),
    // The relay asks for it.
    format: 2,
  });
}

/** Every well-formed commitment the relay holds for these receiver keys. Anyone can address one to
 *  anyone: a channel already known is asked for by its address ([commitmentOf]). */
export async function commitmentsFor(receiverPubkeys: string[]): Promise<RelayCommitment[]> {
  if (receiverPubkeys.length === 0) return [];
  const answer = await relayRequest('POST', '/channel/commitments/batch', { receiverPubkeys });
  if (!Array.isArray(answer)) throw new RelayError('answer', 'not a list');
  const asked = new Set(receiverPubkeys.map((key) => key.toLowerCase()));
  return answer
    .map(readCommitment)
    .filter((c): c is RelayCommitment => c !== null && asked.has(c.receiverPubkey.toLowerCase()));
}

export async function commitmentOf(p2shAddress: string): Promise<RelayCommitment | null> {
  const answer = await relayRequest('GET', `/channel/commitment/${encodeURIComponent(p2shAddress)}`);
  if (answer === null) return null;
  const commitment = readCommitment(answer);
  if (commitment?.p2shAddress !== p2shAddress) throw new RelayError('answer', 'not this channel');
  return commitment;
}

export async function removeCommitment(p2shAddress: string): Promise<void> {
  await acknowledged('DELETE', `/channel/commitment/${encodeURIComponent(p2shAddress)}`);
}

// ---------------------------------------------------------------------------
// Shared wallets (multisig): a group, registered once, and its proposals, each
// under the hash of its unsigned transaction. Magic uses the same records and
// reads a list whole, so what is sent goes through the same checks as what is
// read. Whether a record is true is for its reader: only its shape is seen here.
// ---------------------------------------------------------------------------

export interface RelayGroup {
  /** As Magic names it: 'evrmore_mainnet', 'evrmore_testnet'. */
  blockchain: string;
  p2shAddress: string;
  threshold: number;
  /** In the script's order: Magic derives the address from them as given. */
  participantPubkeys: string[];
  proposerPubkey: string;
  /** ISO 8601. */
  createdAt: string;
}

export interface ProposalToPublish {
  /** The double SHA-256 of the unsigned transaction, its bytes not reversed, as Magic writes it. */
  id: string;
  blockchain: string;
  p2shAddress: string;
  partialTxHex: string;
  proposerPubkey: string;
  /** At most 2000 characters. */
  description: string | null;
  /** One map an input: public key to signature, the sighash byte last. */
  signatures: Record<string, string>[];
  threshold: number;
  createdAt: string;
  /** All the group's keys: the relay delivers by them. */
  participantPubkeys: string[];
}

export interface RelayProposal extends ProposalToPublish {
  /** Who said no. */
  rejectorPubkeys: string[];
}

/** 15 keys are the most that can be paid from; Magic can also make a group of 16. */
const MAX_MEMBERS = 16;
const MAX_DESCRIPTION_CHARS = 2000;
const PROPOSAL_ID = /^[0-9a-f]{64}$/i;
/** Magic finds a signature by its key as written, in lowercase. */
const SIGNER = /^0[23][0-9a-f]{64}$/;
const CHAIN_NAME = /^[a-z_]+$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?(Z|[+-]\d\d:\d\d)?$/;

function readKeys(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_MEMBERS || !value.every((key) => isString(key, PUBKEY, 66))) return null;
  return (value as string[]).map((key) => key.toLowerCase());
}

/** What a group and a proposal both say. */
function readShared(value: unknown) {
  if (typeof value !== 'object' || value === null) return null;
  const { blockchain, p2shAddress, threshold, proposerPubkey, createdAt } = value as Record<string, unknown>;
  if (!isString(blockchain, CHAIN_NAME, 32) || !isString(p2shAddress, ADDRESS, 36)) return null;
  if (typeof threshold !== 'number' || !Number.isInteger(threshold) || threshold < 1 || threshold > MAX_MEMBERS) return null;
  if (!isString(proposerPubkey, PUBKEY, 66) || !isString(createdAt, TIME, 35)) return null;
  return { blockchain, p2shAddress, threshold, proposerPubkey: proposerPubkey.toLowerCase(), createdAt };
}

export function readGroup(value: unknown): RelayGroup | null {
  const shared = readShared(value);
  if (!shared) return null;
  const participantPubkeys = readKeys((value as Record<string, unknown>).participantPubkeys);
  if (!participantPubkeys || shared.threshold > participantPubkeys.length) return null;
  return { ...shared, participantPubkeys };
}

function readSignatures(value: unknown, signer: RegExp): Record<string, string>[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SIGNATURES) return null;
  const maps: Record<string, string>[] = [];
  for (const map of value as unknown[]) {
    if (typeof map !== 'object' || map === null || Array.isArray(map)) return null;
    const entries = Object.entries(map);
    if (entries.length > MAX_MEMBERS) return null;
    if (!entries.every(([key, sig]) => isString(key, signer, 66) && isString(sig, HEX, 150))) return null;
    maps.push(Object.fromEntries(entries.map(([key, sig]) => [key.toLowerCase(), (sig as string).toLowerCase()])));
  }
  return maps;
}

/** `signer`: how a key over a signature may be written. */
export function readProposal(value: unknown, signer = SIGNER): RelayProposal | null {
  const shared = readShared(value);
  if (!shared) return null;
  const fields = value as Record<string, unknown>;
  const { id, partialTxHex, description = null, participantPubkeys = [], rejectorPubkeys = [] } = fields;
  if (!isString(id, PROPOSAL_ID, 64) || !isString(partialTxHex, HEX, MAX_TX_CHARS)) return null;
  if (description !== null && (typeof description !== 'string' || description.length > MAX_DESCRIPTION_CHARS)) return null;
  const signatures = readSignatures(fields.signatures, signer);
  const members = readKeys(participantPubkeys);
  const rejectors = readKeys(rejectorPubkeys);
  if (!signatures || !members || !rejectors) return null;
  return {
    ...shared,
    id: id.toLowerCase(),
    partialTxHex: partialTxHex.toLowerCase(),
    description,
    signatures,
    participantPubkeys: members,
    rejectorPubkeys: rejectors,
  };
}

/** A batch question about these keys. A record that cannot be read, or is not `mine`, is left out
 *  alone. */
async function recordsNaming<T>(
  path: string,
  pubkeys: string[],
  read: (value: unknown) => T | null,
  mine: (record: T, asked: Set<string>) => boolean,
): Promise<T[]> {
  if (pubkeys.length === 0) return [];
  const asked = new Set(pubkeys.map((key) => key.toLowerCase()));
  const answer = await relayRequest('POST', path, { pubkeys: [...asked] });
  if (!Array.isArray(answer)) throw new RelayError('answer', 'not a list');
  return (answer as unknown[])
    .map(read)
    .filter((record): record is T => record !== null && mine(record, asked));
}

export async function publishGroup(group: RelayGroup): Promise<void> {
  const record = readGroup(group);
  if (!record) throw new Error('not a shared wallet the relay may be given');
  await acknowledged('POST', '/multisig/address', record);
}

export function groupsFor(pubkeys: string[]): Promise<RelayGroup[]> {
  return recordsNaming('/multisig/addresses/batch', pubkeys, readGroup, (group, asked) =>
    group.participantPubkeys.some((key) => asked.has(key)),
  );
}

/** The merged record a change to a proposal is answered with. */
async function changedProposal(path: string, body: unknown, id: string): Promise<RelayProposal> {
  const record = readProposal(await relayRequest('POST', path, body));
  if (record?.id !== id) throw new RelayError('answer', 'not this proposal');
  return record;
}

/** A new proposal, or signatures on one: the relay adds them to those it holds. The answer is what it
 *  now holds, where the caller looks for its own signature. */
export async function publishProposal(proposal: ProposalToPublish): Promise<RelayProposal> {
  // A no is said with [rejectProposal] only.
  const record = readProposal({ ...proposal, rejectorPubkeys: [] }, PUBKEY);
  if (!record || record.participantPubkeys.length === 0) throw new Error('not a proposal the relay may be given');
  return changedProposal('/multisig/transaction', record, record.id);
}

/** One that names no members is kept whoever is on it: an older Magic wrote them so, and the relay
 *  files a proposal by its wallet's address. Whose it is, its reader tells by that address. */
export function proposalsFor(pubkeys: string[]): Promise<RelayProposal[]> {
  return recordsNaming(
    '/multisig/transactions/batch',
    pubkeys,
    (value) => readProposal(value),
    (p, asked) =>
      p.participantPubkeys.length === 0 ||
      [...p.participantPubkeys, p.proposerPubkey, ...p.rejectorPubkeys, ...p.signatures.flatMap(Object.keys)].some((key) => asked.has(key)),
  );
}

export async function rejectProposal(id: string, rejectorPubkey: string): Promise<RelayProposal> {
  if (!isString(id, PROPOSAL_ID, 64) || !isString(rejectorPubkey, PUBKEY, 66)) throw new Error('not a proposal to say no to');
  const path = `/multisig/transaction/${id.toLowerCase()}/reject`;
  return changedProposal(path, { rejectorPubkey: rejectorPubkey.toLowerCase() }, id.toLowerCase());
}

export async function removeProposal(id: string): Promise<void> {
  if (!isString(id, PROPOSAL_ID, 64)) throw new Error('not a proposal id');
  await acknowledged('DELETE', `/multisig/transaction/${id.toLowerCase()}`);
}
