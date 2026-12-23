// The shape of a shared wallet's record and of a payment's, as a note says it (groupNotes.ts) and as it is given to
// the relays (groupRelay.ts): what is sent goes through the same checks as what is read. Whether a record is true is
// for its reader (chain/multisig.ts): only its shape is seen here.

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
  /** All the group's keys: a note of the payment goes to each. */
  participantPubkeys: string[];
}

export interface RelayProposal extends ProposalToPublish {
  /** Who said no. */
  rejectorPubkeys: string[];
}

/** 15 keys are the most that can be paid from; Magic can also make a group of 16. */
const MAX_MEMBERS = 16;
const MAX_DESCRIPTION_CHARS = 2000;
/** A standard transaction is at most 100 kB. */
const MAX_TX_CHARS = 200_000;
const MAX_SIGNATURES = 700;

const PUBKEY = /^0[23][0-9a-f]{64}$/i;
/** A signature is filed under its signer's key in lowercase, as the engine names members. */
const SIGNER = /^0[23][0-9a-f]{64}$/;
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{26,36}$/;
const HEX = /^(?:[0-9a-f]{2})+$/i;
const PROPOSAL_ID = /^[0-9a-f]{64}$/i;
const CHAIN_NAME = /^[a-z_]+$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?(Z|[+-]\d\d:\d\d)?$/;

const isString = (value: unknown, shape: RegExp, max: number): value is string =>
  typeof value === 'string' && value.length <= max && shape.test(value);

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

function readSignatures(value: unknown): Record<string, string>[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SIGNATURES) return null;
  const maps: Record<string, string>[] = [];
  for (const map of value as unknown[]) {
    if (typeof map !== 'object' || map === null || Array.isArray(map)) return null;
    const entries = Object.entries(map);
    if (entries.length > MAX_MEMBERS) return null;
    if (!entries.every(([key, sig]) => isString(key, SIGNER, 66) && isString(sig, HEX, 150))) return null;
    maps.push(Object.fromEntries(entries.map(([key, sig]) => [key, (sig as string).toLowerCase()])));
  }
  return maps;
}

export function readProposal(value: unknown): RelayProposal | null {
  const shared = readShared(value);
  if (!shared) return null;
  const fields = value as Record<string, unknown>;
  const { id, partialTxHex, description = null, participantPubkeys = [], rejectorPubkeys = [] } = fields;
  if (!isString(id, PROPOSAL_ID, 64) || !isString(partialTxHex, HEX, MAX_TX_CHARS)) return null;
  if (description !== null && (typeof description !== 'string' || description.length > MAX_DESCRIPTION_CHARS)) return null;
  const signatures = readSignatures(fields.signatures);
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
