// LiveWalletService — the integration keystone for REAL Evrmore mode.
// Ties together: vault (encrypted seed), HD key derivation, the Electrum
// watch-only provider (reads), and txBuilder (build+sign). It deliberately
// keeps a HARD broadcast gate: building/signing a real transaction is allowed
// and reviewable, but actually broadcasting to mainnet requires explicit arming
//
// The unlocked seed lives only in memory here; only the encrypted VaultRecord
// is persisted (via the app's storage adapter). No plaintext seed touches disk.

import { getStorage, type KeyValueStorage } from '../storage';
import {
  EVRMORE_MAINNET,
  EVRMORE_TESTNET,
  RAVENCOIN_MAINNET,
  BITCOINGOLD_MAINNET,
  LITECOIN_MAINNET,
  WOJAKCOIN_MAINNET,
  BITCOIN_MAINNET,
  BITCOIN_BLAKE2B_MAINNET,
  DOGECOIN_MAINNET,
  NEOXA_MAINNET,
  XFER_MAINNET,
  BLOCKZERO_MAINNET,
  supportsAssets,
  feePolicyFor,
  type EvrmoreNetwork,
} from './chainParams';
import {
  FEE_OPTION_TARGET_BLOCKS,
  assertFeeSane,
  buildFeeEstimate,
  clampFeeRate,
  serverEstimateToSatPerByte,
  type FeeEstimate,
} from './feePolicy';
import {
  deriveAddress,
  deriveWatchedScript,
  WATCHED_PURPOSES,
  type WatchedPurpose,
  type AddressCounts,
  addressToElectrumScripthash,
  p2pkScript,
  scriptToElectrumScripthash,
  addressToHash160,
  decodeSegwitAddress,
  isSpendableAddress,
  addressToScript,
  generateMnemonic,
  validateMnemonic,
  mnemonicToSeed,
  readPhrase,
  privateKeyToDerived,
  publicChain,
  parsePrivateKey,
  type DerivedKey,
} from './keys';
import { signMessageWithKey } from './message';
import { StoreWriteFailedError, isStoreWriteFailed } from './storeWrite';
import { evrmoreAddressesOfWords, type SatoriEvrKeys } from './satoriEvrKeys';
import { defaultName, sameSeed, siblingChain, siblingName } from './siblings';
import { verifyInputAmounts, parseTx } from './verifyUtxo';
import { assetOnChain, planIssue, type AssetOnChain, type IssuePlan, type IssueRequest } from './assetIssuePlan';
import {
  createVault,
  createVaultV2,
  unlockVault,
  unlockVaultString,
  unlockVaultV2,
  unlockVaultV2String,
  isVaultRecordV2,
  rewrapVaultV2,
  readVaultRecord,
  type StoredVaultRecord,
  type VaultRecord,
  type VaultRecordV2,
} from './vault';
import {
  bytesEqual,
  createAppKeyRecord,
  createAppKeyRecordForMaster,
  deriveMasterKey,
  deriveMasterKeyFromRecovery,
  generateMasterKey,
  generateRecoveryCode,
  isAppKeyRecordV2,
  masterKeyMatchesRecord,
  normalizeRecoveryCode,
  PasswordRefused,
  VaultShut,
  recordHasRecovery,
  rewrapAppKeyRecord,
  sealRecoveryBlock,
  verifyAppPassword,
  withoutRecoveryCode,
  zeroKey,
  type AppKeyRecord,
  type AppKeyRecordV2,
  type AppRecoveryBlock,
} from './appKey';
import {
  createBackup,
  readBackup,
  backupFileName,
  NotABackupFileError,
  WrongBackupPasswordError,
} from './backup';
import { openRestoreKey, type RestoreKey } from './restoreKey';
import { putBackRecords, readRecords, recordsAddTo, recordsOf, unprovenRecords, type BackupRecords } from './backupRecords';
import { owingScan } from './restoreScan';
import { addOwnCopies, BROUGHT_COPIES } from '../magicRecords';
import { entriesNotIn, hasMoreAddresses, secretsNotIn, withAddressesOf } from './sameWallet';
import {
  createElectrumClient,
  electrumListUnspent,
} from './electrumClient';
import { ElectrumWalletDataProvider, hasHistory } from './electrumProvider';
import { clientWhile } from './clientWhile';
import { walkGap, type GapWalkResult } from './gapWalk';
import { walkWatched, type WatchedAddresses, type WordsChains } from './watchedAddresses';
import { phoneLockPassed } from '../phoneLock';
import { entryMadeBy, findSeedIds, marksFromUnlock, putSeedIds, seedIdOf, seedIdOfHeld, seedIdOfKey, seedIdOfWords, type Held } from './seedId';
import type { ElectrumClient, ElectrumUtxo } from './electrumTypes';
import {
  selectCoins,
  buildAndSignEvrTx,
  buildAndSignAssetTransfer,
  estimateTxBytes,
  estimateSpendVBytes,
  txid,
  type SignableUtxo,
  type BuiltTx,
} from './txBuilder';
import { assetScriptFor, canPay, lockFor } from './p2sh';
import { buildTransferAssetScriptFromHash160 } from './assetScript';
import { ELECTRUM_METHODS, SATORI_ASSET } from './network';
import {
  broadcastAnswerMatches,
  holdUnansweredCoinSend,
  isCleanBroadcastRejection,
  saysAlreadyOut,
  settleUnansweredCoinSend,
  UnansweredCoinSendError,
} from './unansweredSend';
import type { WalletDataProvider } from '../provider';
import {
  EVM_NETWORK,
  MONERO_NETWORK,
  ZCASH_NETWORK,
  TAO_NETWORK,
  NEB_NETWORK,
  loadEvmModules,
  loadMoneroModules,
  moneroPhraseUsedBefore,
  type WalletEngine,
  type WalletFamily,
  type WalletOrigin,
} from './engine';
// Type only (erased): a VALUE import from monero/ would pull the Monero engine
// into a build made without --monero, which vite.config.ts refuses.
import type { MoneroKeys } from './monero/keys';
// The Zcash and Substrate engines have no build flag (their design notes §13):
// pure TypeScript, no manifest host, no CSP change, so they are static imports
// like the UTXO chain code. Only the key layer and the cache deleters are
// needed here; reads and sends live in the store modules.
import {
  zcashKeysFromSeed,
  zcashWatchFields,
  zcashAddressAt,
  growZcashKeys,
  cloneZcashKeys,
  zeroZcashKeys,
  type ZcashKeys,
} from './zcash/keys';
import { zcashHighestUsed } from './zcash/scan';
import type { ZcashRpc } from './zcash/rpc';
import { deleteZcashHistory } from './zcash/historyCache';
import { miniSecretFromMnemonic, accountFromMiniSecret, zeroSubstrateAccount, type SubstrateAccount } from './substrate/keys';
import { deleteTaoHistory } from './substrate/historyClient';
// The NEB engine: no build flag either (docs/design/neb-engine.md §8). Only
// the key layer and the send-log deleter are needed here.
import { nebSecretFromSeed, nebAccountFromSecret, parseNebSecretHex, nebSecretToHex, zeroNebAccount, type NebAccount } from './neb/keys';
import { deleteNebSends } from './neb/sendLog';
import { GATEWAY_CLIENT_TOKEN, gatewayUrl } from '../gateway';
import { bytesToHex } from '@noble/hashes/utils';
import { derivedKeysOf, type SatoriDerivedKeys } from '#derived-keys';
import { normalizeAssetName } from './assetName';

// Stored per-wallet network id. 'mainnet'/'testnet' are the LEGACY Evrmore ids
// (kept verbatim so existing wallet records still resolve to Evrmore); new
// non-Evrmore chains use their canonical id, e.g. 'ravencoin-mainnet'.
export type LiveNetworkId =
  | 'mainnet'
  | 'testnet'
  | 'ravencoin-mainnet'
  | 'bitcoingold-mainnet'
  | 'litecoin-mainnet'
  | 'wojakcoin-mainnet'
  | 'bitcoin-mainnet'
  | 'dogecoin-mainnet'
  // The `default` arm below silently resolves anything unknown to EVRMORE, so a
  // missing case here would make a Neoxa wallet sign with Evrmore's params
  // rather than fail. That exact bug shipped once, for Dogecoin.
  | 'neoxa-mainnet'
  | 'bitcoinblake2b-mainnet'
  | 'xfer-mainnet'
  | 'blockzero-mainnet';

/** Re-exported from engine.ts (its home): the `network` sentinel of an EVM account. */
export { EVM_NETWORK, MONERO_NETWORK, ZCASH_NETWORK, TAO_NETWORK, NEB_NETWORK };
export type StoredNetworkId =
  | LiveNetworkId
  | typeof EVM_NETWORK
  | typeof MONERO_NETWORK
  | typeof ZCASH_NETWORK
  | typeof TAO_NETWORK
  | typeof NEB_NETWORK;

/** The EVM modules once loaded through the build flag (null in a build without
 *  the engine). Type only; the value arrives via loadEvmModules(). */
type EvmModules = NonNullable<Awaited<ReturnType<typeof loadEvmModules>>>;
/** Same for the Monero engine (the Monero engine design notes §13). */
type MoneroModules = NonNullable<Awaited<ReturnType<typeof loadMoneroModules>>>;

/** What revealSecret() resolves: the one secret that restores THIS entry, in
 *  the form the entry's family exports. A Monero entry answers its 25 legacy
 *  words plus the restore height (Cake and Feather ask for both), never the
 *  BIP39 phrase a sibling was derived from: that phrase has its own reveal on
 *  its own entry (the Monero engine design notes §9). */
export type RevealedSecret =
  | { kind: 'mnemonic'; mnemonic: string }
  | { kind: 'private-key'; wif: string }
  | { kind: 'monero-legacy-seed'; words: string[]; restoreHeight: number };

/** A Monero entry's vault holds one of two things (the Monero engine design
 *  notes §9): the BIP39 phrase it was derived from (a vault-copy sibling of a
 *  seed wallet) or 25 legacy Monero words (an import). The two never collide
 *  on length: BIP39 phrases have 12, 15, 18, 21 or 24 words, a Monero seed has
 *  exactly 25, so the word count is the discriminator and no extra field is
 *  stored. */
export function isLegacyMoneroSecret(mnemonic: string): boolean {
  return mnemonic.trim().split(/\s+/).length === 25;
}

/** Legacy single-wallet record shape (storage key `liveWallet`). Retained only
 *  so the one-time migration can read a pre-multi-wallet install. */
interface LiveWalletMeta {
  version: 1;
  network: LiveNetworkId;
  vault: VaultRecord;
  createdAt: number;
}

/** A wallet is either HD (BIP39 seed, many addresses) or a single imported
 *  private key (one address — how Satori-network wallets are generated). */
export type WalletKind = 'seed' | 'pk';

/** Where a Monero entry's keys come from. 'phrase': derived from the BIP39
 *  phrase of a seed wallet ("Add Monero", cake-exodus scheme, a sibling in
 *  that wallet's seed group). 'words': imported from its own 25 Monero words,
 *  which ARE the spend key: no derivation path, no phrase, no seed group. */
export type MoneroKeySource = 'phrase' | 'words';

/** One entry in the multi-wallet list. Each wallet has its own name, network and
 *  encrypted vault; only its `id` and metadata (never a plaintext secret) leak
 *  out via listWallets(). The vault encrypts a MNEMONIC for `kind:'seed'` or a
 *  WIF private key for `kind:'pk'`. `address` is the public primary (index-0)
 *  address, cached so other wallets' addresses are known without unlocking
 *  (used for the address book / send-to-my-wallet). */
export interface WalletEntry {
  id: string;
  name: string;
  /** UTXO chain id, or EVM_NETWORK ('evm') for an EVM account. */
  network: StoredNetworkId;
  /** v1 (its own password) or v2 (wrapped by the app master key). BOTH are read
   *  forever; a v1 entry is only ever rewritten by the lazy migration below,
   *  and only after the migration has verified itself. */
  vault: StoredVaultRecord;
  createdAt: number;
  /** 'seed' (HD) or 'pk' (single imported key). Legacy entries default to 'seed'. */
  kind?: WalletKind;
  /** Public primary address (may be '' for a migrated wallet until first unlock). */
  address?: string;
  /** When true the vault is encrypted with an EMPTY passphrase — convenient (no
   *  password to unlock or to send) but NOT securely protected at rest. Opt-in.
   *  ONLY EVER TRUE ON A v1 VAULT: migrating to the app key protects the seed
   *  properly, so the flag is cleared and its CONVENIENCE half moves to
   *  `noSendPassword` (the app-password design notes §6). */
  passwordless?: boolean;
  /** "Do not ask for a password when sending", as a property of its own.
   *  Split out of `passwordless` at migration: after the move the seed IS
   *  protected (by the app key), so the old flag can no longer carry both
   *  meanings. Absent = ask, which is what every wallet that never had
   *  `passwordless` has always done. */
  noSendPassword?: boolean;
  /** How many receive addresses (m/44'/coin'/0'/0/0..N-1) this seed wallet has
   *  derived. Absent/legacy = 1. Always 1 for kind:'pk'. */
  addressCount?: number;
  /** How many CHANGE-chain addresses (m/44'/coin'/0'/1/0..N-1) hold history for
   *  this seed wallet. Absent = 0, which is every wallet that was only ever used
   *  here: this wallet sends its own change to the primary receive address. It
   *  grows only when discoverUsedAddresses() proves an internal address was used
   *  by another wallet of the same phrase, or reachKeys() that its key was given
   *  out there. Never set for kind:'pk'. */
  changeCount?: number;
  /** Seed entries of a chain with EvrmoreNetwork.legacyBip44 only: the
   *  BIP-44 legacy addresses (m/44'/coin'/0'/…) the scan found in use. Absent =
   *  none. Never offered for receiving. */
  legacy?: AddressCounts;
  /** Bitcoin seed entries only (EvrmoreNetwork.watchBip49And86): the BIP-49 and
   *  BIP-86 addresses the scan found in use, by purpose. Absent = none. Watched
   *  only: never in the address list, the balance or a send, because this wallet
   *  cannot sign for them. */
  watched?: Partial<Record<WatchedPurpose, AddressCounts>>;
  /** true: the scan has had every answer, so no unlock runs it by itself again.
   *  false: an unlock owes it one whatever the chain (words moved from Magic,
   *  or out of a backup file, restoreScan.ts).
   *  Absent: the chain decides, as Zcash and a legacyBip44 one do (needsWiderScan). */
  widerScanned?: boolean;
  /** What a wider scan not yet finished has had answered, true for an address
   *  with history, by `<account>/<type>/<change>` and then index, so the next
   *  unlock asks only for the rest. Absent once it has. */
  widerScanRead?: Record<string, Record<number, boolean>>;
  /** UTXO seed entries only: the BIP-44 account this entry is, the third level
   *  of every path it derives. Absent = 0. */
  account?: number;
  /** Chain family. ABSENT MEANS 'utxo': every wallet stored before the EVM
   *  engine keeps working with no migration and no store version bump. Read it
   *  through walletFamily() (engine.ts), never by direct comparison. An 'evm'
   *  wallet is ONE account across every EVM chain (coin type 60 derives the
   *  same address on all of them), so `network` stays a UTXO-only field. */
  family?: WalletFamily;
  /** EVM only: the chain key (evm/chains.ts) the UI last showed for this
   *  account. Purely a view preference: it NEVER affects the address. */
  evmChainKey?: string;
  /** EVM seed entries only: the BIP44 ADDRESS index i of m/44'/60'/0'/0/i this
   *  entry is (MetaMask's "Account i+1"). Absent = 0. Never set on 'pk' or
   *  UTXO entries. See the EVM accounts design notes. */
  hdIndex?: number;
  /** EVM seed entries only: the lowercased EIP-55 address of INDEX 0 of this
   *  seed. Public and deterministic; groups the accounts of one seed in the UI
   *  and keeps their passwords in sync. Absent on entries stored before the
   *  feature (backfilled on unlock).
   *
   *  ALSO SET ON A MONERO SIBLING and backfilled onto its source (the Monero
   *  engine design notes §9): "Add Monero" copies the source seed wallet's
   *  vault byte for byte, and a shared group is what makes changePassword and
   *  the app-key migration move both records in one write. A UTXO source
   *  without a group gets its own lowercased primary address as the group id,
   *  which its further accounts share (walletGroups.ts groups them per chain,
   *  once there are two). */
  seedGroup?: string;
  /** Which seed this entry's phrase makes, or which single key it is of
   *  (seedId.ts): absent on one from before it until its words or key are in
   *  hand. Public data that ties wallets together. */
  seedId?: string;
  /** Monero only (the Monero engine design notes §6.6): the block height the
   *  wallet scans from. Public data. Tip minus 20 when "Add Monero" made the
   *  entry, the user's date or height for an import, changed by "Rescan". */
  restoreHeight?: number;
  /** Monero only: which gateway node set the wallet reads through ('main').
   *  Public data. */
  moneroNodeSet?: string;
  /** Monero only: 'phrase' for a sibling derived by "Add Monero", 'words' for
   *  an import from 25 Monero words. Public data. An entry stored before the
   *  field is read from its seed group: a sibling always carries one, an
   *  import never does (summaryOf). */
  moneroKeySource?: MoneroKeySource;
  /** Zcash only (the Zcash engine design notes §6.2, §9): the transparent
   *  watch addresses, /0/0 first. PUBLIC data, cached on the entry so the read
   *  side can refresh a balance without the keys. Written by addZcashAccount,
   *  grown at unlock and by a scan. These are the fifteen release 1.9.0 reads
   *  (zcashWatchFields); `zcashWatchMore` is every other one watched. */
  zcashWatch?: string[];
  zcashWatchMore?: string[];
  /** Zcash only: how many of each chain are watched, past the floor (zcash/keys).
   *  Absent = the floor. */
  zcashCounts?: AddressCounts;
  /** Seed entries: where the phrase came from. 'generated' when create() made
   *  it here, 'imported' when the user typed it. Absent on every entry stored
   *  before this field existed, and READ AS UNKNOWN, which is treated like
   *  'imported' wherever it matters. The one reader today is "Add Monero"
   *  (addMoneroAccount): a phrase that existed before this install can carry
   *  Monero funds from another device or wallet, so its sibling scans from
   *  the release floor; only a phrase generated here can start at today's
   *  tip. Public data. */
  origin?: WalletOrigin;
}

export type { WalletOrigin } from './engine';

/**
 * Upper bound on derived receive addresses per wallet (UI/scan sanity cap).
 *
 * WHY FAR ABOVE THE GAP LIMIT: a cap of 20, the BIP44 gap limit itself, could not
 * hold the RESULT of a proper gap scan. A seed whose highest used index is 19
 * already needs 20 addresses, leaving no room for one the user adds by hand, and
 * a scan could never record a used address above 19 at all.
 *
 * The cost of raising the CAP is not the cost of raising the count: every
 * derived address costs one balance query on every refresh, and `addressCount`
 * only ever grows when addReceiveAddress(), discoverUsedAddresses() or
 * reachKeys() has proven that address is wanted. Normal wallets stay at 1 to 5
 * (a Satori single-key wallet is always exactly 1), so the cap costs their
 * ordinary refresh nothing.
 * 500 is where a heavily used seed from another wallet still works, while
 * a hostile server that claims every address has history can widen a refresh to
 * 500 queries a chain and no further. It caps each chain of each type, Zcash's
 * two included.
 */
export const MAX_RECEIVE_ADDRESSES = 500;

/**
 * Consecutive UNUSED receive addresses that end a discovery scan. 20 is the
 * BIP44 standard, so a seed exported from any other BIP44/BIP84 wallet is found
 * to the same depth that wallet itself would look.
 */
export const GAP_LIMIT = 20;

/**
 * Highest EVM ADDRESS INDEX discoverEvmAccounts() looks at (indexes 1..this).
 *
 * Not the same bound as GAP_LIMIT even though the number matches today: this
 * one is a flat ceiling on a single batched probe, not a run of empties. It is
 * what MetaMask itself offers when it restores a phrase, so a user who created
 * Account 2..20 there finds all of them here, and one address beyond the last
 * used one costs nothing (the whole scan is ONE JSON-RPC batch per chain).
 */
export const EVM_ACCOUNT_SCAN_MAX = 20;

/**
 * Highest receive index a scan will EVER look at, whatever the server claims.
 * Deliberately derived from MAX_RECEIVE_ADDRESSES rather than chosen separately:
 * a used address above the cap could never be derived by allKeys(), so
 * discovering one would persist a count the wallet immediately clamps away,
 * hiding exactly the funds the scan exists to find. Tying them makes the two
 * bounds impossible to drift apart.
 */
export const MAX_SCAN_INDEX = MAX_RECEIVE_ADDRESSES - 1;

/** The most accounts of one UTXO seed the scan walks. */
export const MAX_ACCOUNTS = 20;

/**
 * Consecutive FAILED history reads that abandon a scan. A failed read is
 * inconclusive rather than empty (see discoverUsedAddresses), so without this an
 * offline wallet would walk every index up to the ceiling before giving up.
 * Small enough to fail fast on a dead connection, large enough to ride out one
 * flaky response.
 */
const MAX_CONSECUTIVE_READ_FAILURES = 5;

/** Outcome of a gap-limit receive-address discovery scan. */
export interface AddressScanResult {
  /** How many receive indices were actually queried. */
  scanned: number;
  /** Highest index found to have on-chain history, or -1 when none did. */
  highestUsedIndex: number;
  /** The wallet's derived-address count before the scan. */
  addressCountBefore: number;
  /** The count after (never lower than before, never above the cap). */
  addressCountAfter: number;
  /** Change-chain addresses covered before and after (see changeCount). */
  changeCountBefore: number;
  changeCountAfter: number;
  /** How many change-chain indices were queried (0 when that scan was skipped). */
  changeScanned: number;
  /** Legacy (BIP-44) addresses covered before and after, both chains together. */
  legacyCountBefore: number;
  legacyCountAfter: number;
  /** Used wrapped and taproot addresses covered before and after (watched). */
  watchedCountBefore: number;
  watchedCountAfter: number;
  /** Wallets created for further accounts that had history. */
  accountsAdded: number;
  /** Addresses with history past the counts before, the chain's own type and
   *  legacy, both chains: never the empty ones between. null: the walk cannot
   *  tell (Zcash's stops at the last used one). */
  usedFurther: number | null;
  /** Indices whose history could not be read. Counted, never treated as empty. */
  failedReads: number;
  /** True ONLY when the scan reached the BIP44 gap limit with every index
   *  answered. False means the answer is a lower bound: the hard ceiling stopped
   *  it, the connection died, or at least one address could not be read. */
  complete: boolean;
}

/** A type of address the scan looks at: the chain's own, BIP-44 legacy, or one
 *  of the watched purposes. All but 'native' are added by other wallets. */
type ScanType = 'native' | 'legacy' | WatchedPurpose;

/** One derived address of a seed wallet. */
interface AddressSlot {
  change: 0 | 1;
  index: number;
  legacy?: true;
}

/** What a scan that looks at no other type and no other account answers. */
const NOTHING_ADDED = {
  legacyCountBefore: 0,
  legacyCountAfter: 0,
  watchedCountBefore: 0,
  watchedCountAfter: 0,
  accountsAdded: 0,
} as const;

/** How one chain's walk under the gap rule ended. */
type ChainScan = Pick<GapWalkResult, 'highestUsedIndex' | 'endedOnGapLimit'>;

/** What the scan saw of one account. */
interface AccountWalk {
  account: number;
  /** Receive and change addresses of the chain's own type. */
  native: AddressCounts;
  /** The same for each added type that was looked at. */
  found: Map<ScanType, AddressCounts>;
  /** Some address of some type has history. */
  used: boolean;
  /** Every chain it walked ended on the gap rule. */
  complete: boolean;
}

/** Knobs for discoverUsedAddresses(). */
export interface DiscoverAddressesOptions {
  /** Called after each index is examined, so a UI can show live progress. */
  onProgress?: (progress: { scanned: number; highestUsedIndex: number }) => void;
  /** Called when the scanned account's own receive and change addresses grew and
   *  are stored, while the scan goes on looking elsewhere. */
  onOwnAddresses?: () => void;
  /** Also look for further accounts of these words and create a wallet for
   *  each one with history. Default true. */
  accounts?: boolean;
  /** Nobody asked for this scan (an unlock runs it): further accounts are
   *  looked for past the highest one held only, so one removed below it stays
   *  removed. */
  byItself?: boolean;
  /** The gateway a Zcash wallet's scan asks; no other family reads it. */
  zcash?: ZcashRpc;
}

/** The fixed (empty) passphrase used for a passwordless wallet's vault. Keeps the
 *  storage format uniform (still AES-GCM, never literal plaintext) while requiring
 *  no user secret. This is convenience, not protection — documented to the user. */
const NO_PASSWORD = '';

/** Thrown by unlock() and unlockApp() for what is no refused password. A wallet with no password has no
 *  form, and its lock screen shows these words as they stand. */
const COULD_NOT_OPEN = 'Could not open this wallet. Try again.';

/**
 * What a SEED wallet's vault decrypts to.
 *
 * BACKWARD COMPATIBILITY BY CONSTRUCTION, NOT BY MIGRATION. Every wallet ever
 * written by an earlier build stored the bare mnemonic string, and a wallet with
 * NO BIP39 passphrase still does, byte for byte. Only a wallet that actually has
 * a passphrase is stored as this envelope. So there is no upgrade step that can
 * fail, existing vaults are never rewritten, and an older build can still open
 * every wallet it could open before.
 *
 * The discriminator is safe: a BIP39 mnemonic is wordlist words separated by
 * spaces and a WIF is base58, so neither can ever begin with '{'.
 *
 * The one honest limit: a wallet imported WITH a passphrase cannot be read by an
 * older build. That is not a regression, because an older build could not derive
 * that wallet's addresses in the first place.
 */
interface SeedSecretEnvelope {
  v: 1;
  mnemonic: string;
  /** BIP39 passphrase, the "25th word". Part of KEY DERIVATION, not a password. */
  passphrase: string;
}

/** Vault payload for a seed wallet. Bare mnemonic when there is no passphrase. */
export function encodeSeedSecret(mnemonic: string, passphrase: string): string {
  if (!passphrase) return mnemonic;
  const envelope: SeedSecretEnvelope = { v: 1, mnemonic, passphrase };
  return JSON.stringify(envelope);
}

/** Inverse of encodeSeedSecret. Anything unrecognised is treated as a bare
 *  mnemonic, so a malformed or future payload degrades to today's behaviour
 *  instead of throwing on unlock and locking the user out of their wallet. */
export function decodeSeedSecret(secret: string): { mnemonic: string; passphrase: string } {
  if (!secret.startsWith('{')) return { mnemonic: secret, passphrase: '' };
  try {
    const parsed = JSON.parse(secret) as Partial<SeedSecretEnvelope>;
    if (parsed && parsed.v === 1 && typeof parsed.mnemonic === 'string') {
      return {
        mnemonic: parsed.mnemonic,
        passphrase: typeof parsed.passphrase === 'string' ? parsed.passphrase : '',
      };
    }
  } catch {
    // Not our envelope; fall through and treat the whole string as the mnemonic.
  }
  return { mnemonic: secret, passphrase: '' };
}

/** "Add" met an entry of the address it would make: the store opens that one. */
const alreadyAdded = (walletId: string, seedId: string | undefined) =>
  Object.assign(new Error('already-added'), { walletId, seedId });

/** What an entry's opened vault holds, as seedId.ts reads it. */
const heldIn = (entry: Pick<WalletEntry, 'kind'>, secret: string): Held =>
  entry.kind === 'pk' ? { key: secret } : { words: decodeSeedSecret(secret) };

/** What the app password locked when its person forgot it (magicWayBack.ts), with the record that locks
 *  it. No screen reads it back and nothing but a reset takes it off the phone; a backup file carries it. */
interface SetAside {
  wallets: WalletEntry[];
  appKey?: AppKeyRecord;
}

/** Persisted multi-wallet store (storage key `liveWallets`). */
export interface LiveWalletsStore {
  version: 1;
  wallets: WalletEntry[];
  activeId: string;
  /**
   * The OPTIONAL app-password record (the app-password design notes §3). Absent on
   * every install that never set one, which is why nothing else in this file
   * changes behaviour for those users.
   *
   * DELIBERATELY A FIELD OF THIS OBJECT rather than a storage key of its own.
   * The design says "stored beside the wallet list"; a sibling KEY would make an
   * app-password change two writes, and there is no ordering of those two writes
   * that is safe: write the record first and a failed second write leaves every
   * v2 wallet key wrapped under a master key the record no longer derives; write
   * the wallets first and the same happens in reverse. Both outcomes are
   * unopenable wallets. In one object the change is ONE atomic write, and the
   * only two states are "before" and "after".
   *
   * It holds NO key material: a salt, KDF params and a check blob (see appKey.ts).
   * An older build reads `wallets`/`activeId` and ignores this field, so its
   * presence alone strands nothing.
   */
  appKey?: AppKeyRecord;
  /**
   * MONOTONIC WRITE COUNTER, bumped by every write this file makes. It is what
   * makes a whole-store write a compare-and-swap instead of a hope.
   *
   * WHY IT HAS TO EXIST. Every extension page (popup, side panel, detached
   * window) runs its own LiveWalletService over ONE `liveWallets` object, and a
   * write here replaces that whole object. So "read, spend 300 ms in scrypt,
   * write the snapshot back" erases everything another page did in between: an
   * adversarial review turned that shape into a newly imported wallet, seed and
   * all, simply ceasing to exist. Re-reading before the write narrows the window
   * but cannot close it, because there is still a window. Refusing a write whose
   * base is no longer the current revision closes it: the write cannot land on a
   * store it was not computed from, and updateStore() re-reads and re-applies.
   *
   * WHERE IT LIVES, and why it costs an existing install nothing. It is an
   * optional field of THIS object, exactly like `appKey` above: an older build
   * reads `wallets`/`activeId` and ignores it, so its presence strands nothing,
   * and it touches no `WalletEntry` and no vault. It is written only when the
   * store is written, so installing the update writes nothing and every read
   * path leaves storage byte for byte as it was. A store from a build that never
   * had it reads as revision 0 and gets its 1 on the next write.
   */
  rev?: number;
  /**
   * THE RECORDS OF A RESTORE THAT IS NOT FINISHED (backupRecords.ts). A restore
   * writes them here in the SAME write as its wallets, puts them back under
   * their own keys, then removes this. So it is all or nothing as the wallets
   * are: killed before that write the phone has none of it, killed after it
   * the next start finishes it (finishRestore). An older build passes it by.
   */
  restoring?: BackupRecords;
  /** One element for each forgotten app password, oldest first. */
  setAside?: SetAside[];
}

/** The revision a store is AT. A store that predates the field (or a key that is
 *  not there at all) is revision 0, so the first write under this build is 1. */
function storeRev(store: LiveWalletsStore | undefined | null): number {
  const rev = store?.rev;
  return typeof rev === 'number' && Number.isFinite(rev) ? rev : 0;
}

/**
 * Returned by an updateStore() mutator that has decided there is nothing to
 * write. The store is then left exactly as it is, and no revision is burned.
 */
const NO_WRITE: unique symbol = Symbol('no-write');

/**
 * The one way a NEW entry's vault is written as v2 at birth: sealed under the
 * session's app master key, proven against the store the write lands on
 * (sealUnderSessionKey). Private to this module; only addSiblingWithSessionKey
 * passes it, every other create/import path writes v1 exactly as it always did.
 */
const SESSION_KEY_SEALING = 'session-key' as const;

/** True when every byte is 0: what a key looks like after zeroKey(). */
function isAllZero(bytes: Uint8Array): boolean {
  for (const b of bytes) if (b !== 0) return false;
  return true;
}
type SessionKeySealing = typeof SESSION_KEY_SEALING;

/**
 * Thrown by addSiblingWithSessionKey (and the sealing it drives) when the
 * session's master key cannot be PROVEN for the active wallet and the store
 * being written: no key (app locked), a stale key (another page changed the
 * app password), a v1 / passwordless source, or a key that does not open the
 * source's vault. Nothing has been written when it is thrown. The answer to it
 * is "ask for the password", never "wrong password".
 */
export const SESSION_KEY_UNAVAILABLE = 'session-key-unavailable';

/** Thrown by writeStore() when storage moved under a prepared write. It never
 *  escapes updateStore(), which answers it by re-reading and re-applying. */
class StoreConflictError extends Error {
  constructor() {
    super('store-conflict');
    this.name = 'StoreConflictError';
  }
}

/** How many times updateStore() re-reads and re-applies before giving up. A
 *  conflict means ANOTHER PAGE wrote between this page's read and its write, and
 *  pages write on human actions, so a second conflict is already implausible.
 *  The bound is only here so a pathological loop cannot hang the popup.
 *
 *  Running it out throws StoreWriteFailedError, which is a DIFFERENT type from
 *  the internal conflict above on purpose: it means the store was left untouched
 *  and the user's action did not happen, and every caller owes them that answer
 *  rather than "your password is wrong" or silence. */
const STORE_WRITE_ATTEMPTS = 6;

/** Public, secret-free view of a wallet returned by listWallets(). */
export interface WalletSummary {
  id: string;
  name: string;
  network: string;
  createdAt: number;
  active: boolean;
  /** 'seed' or 'pk' — lets the UI show wallet type + which secrets are revealable. */
  kind: WalletKind;
  /** Public primary address ('' if not yet known for a never-unlocked migrated wallet). */
  address: string;
  /** True when the wallet has no password (unlocks + sends without one). Only
   *  ever true for a v1 vault: see WalletEntry.passwordless. */
  passwordless: boolean;
  /** Present (and true) ONLY for a wallet whose vault is app-key protected (v2).
   *  Absent on every wallet of an install with no app password, which keeps a
   *  v1 summary's key set byte-identical to what it has always been. */
  appProtected?: boolean;
  /** Present (and true) only when the wallet keeps the old "do not ask when
   *  sending" convenience after migrating to the app key (§6). */
  noSendPassword?: boolean;
  /** Chain family, resolved (absent on the entry = 'utxo'). The store scopes
   *  every chain-shaped helper by this, so an EVM account is never fed to the
   *  UTXO chain registry and vice versa. */
  family: WalletFamily;
  /** EVM only: last shown chain key. Undefined for UTXO wallets. */
  evmChainKey?: string;
  /** EVM seed accounts only: address index (MetaMask "Account hdIndex+1"). */
  hdIndex?: number;
  /** Names the seed an account belongs to (WalletEntry.seedGroup). */
  seedGroup?: string;
  /** Which seed or key the entry is of (WalletEntry.seedId). For this app's
   *  screens alone: never to a web page, a gateway or a log. */
  seedId?: string;
  /** UTXO seed entries past the first account only (WalletEntry.account). */
  account?: number;
  /** Monero only: the restore height (WalletEntry.restoreHeight), mirrored so
   *  Settings can show it without a store read. */
  restoreHeight?: number;
  /** Monero only: the gateway node set (WalletEntry.moneroNodeSet). */
  moneroNodeSet?: string;
  /** Monero only: 'phrase' (derived from a seed wallet's phrase, a member of
   *  its seed group) or 'words' (imported from 25 Monero words: no phrase, no
   *  derivation path, no seed group). Always present on a Monero summary. */
  moneroKeySource?: MoneroKeySource;
  /** Zcash only: every public watch address (WalletEntry.zcashWatch and
   *  zcashWatchMore),
   *  mirrored so the read side (zcashBalances.ts) can refresh without a store
   *  read or a key. A copy; never the entry's own array. */
  zcashWatch?: string[];
  /** Present only when the entry recorded it (WalletEntry.origin): 'generated'
   *  for a phrase created on this install, 'imported' for one the user typed.
   *  Absent = unknown, an entry from before the field. The chain switcher's
   *  "Add Monero" step reads it to preset "used with Monero before". */
  origin?: WalletOrigin;
}

/**
 * What changeAppPassword() answers. A bare boolean could not tell "you mistyped
 * the current password" apart from "one wallet's wrapped key is unreadable", and
 * the UI showed the first message for both: the user retyped a password that was
 * already right while the real problem went unnamed.
 */
export type AppPasswordChangeResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'empty-password' // no new password was given
        | 'no-app-password' // there is no app record to change
        | 'wrong-password' // the CURRENT app password is not this one
        | 'wallet-unreadable' // a v2 wallet's key could not be re-wrapped
        | 'write-failed'; // nothing was written; the store is untouched
      /** The wallet that could not be re-wrapped ('wallet-unreadable' only). */
      wallet?: string;
    };

/**
 * What createRecoveryCode() answers (the app-password design notes §13).
 *
 * The code is in the SUCCESS branch and nowhere else, because that string is
 * the only copy that will ever exist: it is not stored, it cannot be shown
 * again, and a caller that drops it has destroyed it.
 */
export type RecoveryCodeResult =
  | { ok: true; code: string }
  | {
      ok: false;
      reason:
        | 'no-app-password' // nothing to attach a code to
        | 'wrong-password' // the app password given is not the one
        | 'wallet-unreadable' // a v2 wallet's key could not be re-wrapped
        | 'write-failed'; // nothing was written; the store is untouched
      wallet?: string;
    };

/** What unlockWithRecoveryCode() answers. */
export type RecoveryUnlockResult =
  | { ok: true }
  | {
      ok: false;
      reason:
        | 'no-app-password'
        | 'no-recovery-code' // this device has no code set
        | 'wrong-code'
        | 'empty-password' // no NEW password was given
        | 'write-failed';
    };

/** What a decrypted backup file turns out to hold. Names only what the user
 *  needs to decide, and it is produced only AFTER the file has been opened, so
 *  none of it is readable from the file itself (§13.7). */
export interface BackupPreview {
  /** When the file was written (ISO 8601, from the envelope). */
  createdAt: string;
  /** The wallets inside it. */
  wallets: WalletSummary[];
  /** Wallets on THIS device whose words or key the file does not have. A replace
   *  destroys these, which is why they are named on the confirmation. */
  losing: WalletSummary[];
  /** Wallets in the file that this device does not have, chain by chain. */
  gaining: WalletSummary[];
  /** Ids of the file's wallets whose words or key this device has, on any chain. */
  alreadyHere: string[];
  /**
   * True when the file's app-key record is the one on this device, so every v2
   * wallet inside it opens under the master key already here and merging is
   * SAFE rather than merely plausible (§13.8).
   */
  canMerge: boolean;
  /** Read with canMerge. Adding brings more than the wallets in `gaining`: more addresses for a wallet
   *  that is here, or a record of a shared wallet or channel that is not, whole or in part. */
  bringsMore: boolean;
  /** True when this device has no wallets at all, so nothing can be lost. */
  deviceEmpty: boolean;
  /** The file's wallets come with the app password they were saved under. */
  hasAppPassword: boolean;
  /** That app password has a recovery code. */
  hasRecoveryCode: boolean;
  /** The wallets' shared wallets and channels (backupRecords.ts) in the file:
   *  it holds some, or none as there were none. 'before': it has no list of
   *  them (an earlier version's, or the extension's 1.9.1), so any there were
   *  are not in it, and the person is told so. */
  records: 'some' | 'none' | 'before';
  /** Among them, the old version's own copies (services/magicRecords.ts). */
  oldVersion?: boolean;
}

/** What restoring a backup answers. */
export type BackupRestoreResult =
  | { ok: true; wallets: number }
  | { ok: false; reason: 'no-pending' | 'merge-unsafe' | 'write-failed' | 'wrong-password' | 'wrong-code' };

/** Storage key for the multi-wallet store. */
const WALLETS_KEY = 'liveWallets';
/** Legacy single-wallet key. Read once for migration; never written again. */
const LEGACY_KEY = 'liveWallet';

/**
 * A backup file is data from OUTSIDE the wallet, so what comes out of it is
 * checked before it is allowed anywhere near a write. Not a deep validation of
 * every field (a wallet entry has many optional ones, and an entry written by a
 * newer build must survive a round trip through an older one) but of the shape
 * the store cannot function without.
 */
function validateRestoredStore(value: unknown): value is LiveWalletsStore {
  if (!value || typeof value !== 'object') return false;
  const store = value as Partial<LiveWalletsStore>;
  if (!Array.isArray(store.wallets)) return false;
  if (store.wallets.length > MAX_RESTORED_WALLETS) return false;
  for (const w of store.wallets) {
    if (!w || typeof w !== 'object') return false;
    if (typeof w.id !== 'string' || !w.id) return false;
    if (typeof w.name !== 'string') return false;
    if (typeof w.network !== 'string') return false;
    if (!w.vault || typeof w.vault !== 'object') return false;
  }
  if (new Set(store.wallets.map((w) => w.id)).size !== store.wallets.length) return false;
  if (store.appKey !== undefined) {
    const k = store.appKey as AppKeyRecord;
    if (!k || (k.version !== 1 && k.version !== 2)) return false;
  }
  // A v2 vault's key is wrapped under the master key of an app record. A file
  // carrying v2 wallets and NO record is a file of wallets nothing can ever
  // open, and restoring it would be handing the user an empty box that looks
  // full. Refuse it as malformed rather than write it.
  if (store.wallets.some((w) => isVaultRecordV2(w.vault)) && !store.appKey) return false;
  return true;
}

/**
 * Is this the SAME app-key record on both sides?
 *
 * The one condition under which merging a backup is safe (§13.8): identical
 * record means identical master key, so every v2 wallet in the file opens with
 * the key this device already has. Compared on the fields that make a record
 * what it is; two independently created records agree on none of them, because
 * both the salt and the check blob's IV are 16 and 12 random bytes.
 *
 * Both sides having NO record is also a match: every wallet is then v1, opening
 * with its own password, and merging cannot strand any of them.
 */
function sameAppKeyLineage(a: AppKeyRecord | undefined, b: AppKeyRecord | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    a.version === b.version &&
    a.salt === b.salt &&
    a.check.iv === b.check.iv &&
    a.check.ciphertext === b.check.ciphertext
  );
}

/** A hostile or corrupt file must not be able to ask for an unbounded loop of
 *  wallet work. Far above any real install (a hundred keys moved from the old
 *  app are two hundred wallets), and a save of more is refused: it would be a
 *  file no restore takes. */
const MAX_RESTORED_WALLETS = 2000;

/** Generate a stable, persisted wallet id. Prefers crypto.randomUUID() when the
 *  runtime exposes it; otherwise falls back to a monotonic counter over the
 *  existing ids (no Date.now()/Math.random() dependency). */
export function genWalletId(existingIds: Set<string>): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    let id: string = crypto.randomUUID();
    while (existingIds.has(id)) id = crypto.randomUUID();
    return id;
  }
  let n = existingIds.size + 1;
  let id = `w-${n}`;
  while (existingIds.has(id)) {
    n += 1;
    id = `w-${n}`;
  }
  return id;
}

// SECURITY: fee rates come from an UNTRUSTED Electrum server (estimatefee), so
// every rate is clamped into the ACTIVE chain's [floor, ceiling] policy band and
// every built tx's absolute fee is independently capped by assertFeeSane — see
// feePolicy.ts for the logic and chainParams.CHAIN_FEE_POLICIES for the measured
// per-chain values. There is deliberately NO global fee constant here anymore:
// the old single 1000 sat/byte ceiling clamped Evrmore's measured 1626 and
// Ravencoin's 1041 estimate to EXACTLY their 1000 relay floor (zero headroom
// against a relay-floor rise) while allowing a hostile server ~1000× Bitcoin's
// real next-block rate. One number cannot serve six chains.

/** Re-exported so UI/store code can type the estimateFeeOptions() result
 *  without reaching into feePolicy.ts directly. */
export type { FeeEstimate, FeeOption } from './feePolicy';

/** Optional fee knobs for the build/estimate methods. */
export interface SendFeeOptions {
  /** Chosen rate in sat/byte — e.g. an option picked from estimateFeeOptions().
   *  ALWAYS re-clamped into the active chain's [floor, ceiling] policy band, so
   *  a UI bug or poisoned store value can neither exceed the anti-drain ceiling
   *  nor undercut the chain's relay floor. Omitted => the wallet probes the
   *  server at the 6-block target as before. */
  feeRateSatPerByte?: bigint;
}

/**
 * The txid of a signed transaction, computed LOCALLY and defensively.
 *
 * Prefers the witness-free serialization, which is what a txid is defined over.
 * If the bytes cannot be parsed for any reason this falls back to hashing them
 * as-is: this runs on the broadcast path, where the transaction is already
 * signed, so refusing to compute an id must never be what stops it being sent.
 */
function localTxidOf(rawHex: string): string {
  try {
    return txid(parseTx(rawHex).strippedHex);
  } catch {
    return txid(rawHex);
  }
}

export interface LiveSendPlan {
  built: BuiltTx;
  toAddress: string;
  amountSats: bigint;
  feeSats: bigint;
  /** Undefined for a plain EVR send; the asset name for an asset transfer. */
  assetName?: string;
  /** For an asset send: the asset's decimals (for display formatting). */
  assetDecimals?: number;
}

export class BroadcastGatedError extends Error {
  constructor() {
    super('Broadcast is disabled. Live sending must be explicitly armed (mainnet safety gate).');
    this.name = 'BroadcastGatedError';
  }
}

// ---------------------------------------------------------------------------
// Broadcast outcome verification
//
// A broadcast RPC failing does NOT always mean the tx wasn't sent. Real
// incident: an Electrum server crashed its broadcast handler (-32603 internal
// server error) AFTER already accepting the tx into its mempool — the wallet
// showed a raw error, but the transaction had actually reached the chain.
//
// Only a CLEAN daemon rejection is a definitive "not sent" outcome: Electrum
// returns `{"code":1,"message":"the transaction was rejected by network
// rules.\n\n<reason>..."}` (verified live against both the Evrmore and
// Ravencoin servers), which electrumClient.ts turns into
// `Error("Electrum error: the transaction was rejected by network rules...
// (code 1)")`. Any OTHER broadcast error (a crash, a timeout, a dropped
// connection) leaves the outcome UNKNOWN, and an unknown outcome must never be
// reported as a plain failure — we poll the chain for the tx before deciding.
// What a server's answer means, and what is done with a send none answered for,
// is unansweredSend.ts.

/** Poll cadence for an UNKNOWN broadcast outcome: 8 attempts with a growing
 *  delay, ~45s total. Overridable via the constructor so tests can shrink it. */
const DEFAULT_BROADCAST_POLL_DELAYS_MS = [1000, 2000, 3000, 4000, 6000, 8000, 10000, 11000];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Blocks a block reward must age before it can be spent. Consensus is 100
 *  (COINBASE_MATURITY) on the Ravencoin family; one more is kept as margin
 *  against a tip the server reports a block ahead of its peers. */
export const COINBASE_MATURITY_BLOCKS = 101;

/** Blocks left before a reward output confirmed at `height` can be spent, with
 *  the chain at `tip`. 0 means spendable now. An output with no usable height
 *  (unconfirmed, or a value the server made up) waits the full term: the one
 *  rule both the send path and the "maturing" note on Home go by. */
export function blocksUntilMature(height: number, tip: number): number {
  if (!Number.isSafeInteger(height) || height <= 0) return COINBASE_MATURITY_BLOCKS;
  return Math.max(0, COINBASE_MATURITY_BLOCKS - (tip - height));
}

/** What a wallet's not-yet-spendable rewards add up to. */
export interface ImmatureRewards {
  /** Sum of the rewards that cannot be spent yet. */
  totalSats: bigint;
  /** How many rewards that is. */
  count: number;
  /** Blocks until the FIRST of them can be spent, and how much that one frees. */
  nextBlocks: number;
  nextSats: bigint;
  /** Blocks until ALL of them can be spent. */
  allBlocks: number;
  /** The chain's target block time, when it is known (for "about N min"). */
  blockSeconds: number | null;
}

/** Pure summary of a list of reward outputs at a given tip. Null when every
 *  one of them is already spendable. */
export function summarizeImmatureRewards(
  outputs: Array<{ value: number; height: number }>,
  tip: number,
  blockSeconds: number | null,
): ImmatureRewards | null {
  let totalSats = 0n;
  let count = 0;
  let nextBlocks = Infinity;
  let nextSats = 0n;
  let allBlocks = 0;
  for (const o of outputs) {
    const left = blocksUntilMature(o.height, tip);
    if (left === 0) continue;
    if (!Number.isSafeInteger(o.value) || o.value < 0) {
      throw new Error(`Untrusted UTXO value is not a safe integer: ${String(o.value)}`);
    }
    const value = BigInt(o.value);
    totalSats += value;
    count += 1;
    if (left < nextBlocks) {
      nextBlocks = left;
      nextSats = value;
    } else if (left === nextBlocks) {
      nextSats += value;
    }
    if (left > allBlocks) allBlocks = left;
  }
  if (count === 0) return null;
  return { totalSats, count, nextBlocks, nextSats, allBlocks, blockSeconds };
}

/**
 * ONE SEED, ONE RECORD (§4 rule 4): every account of one seed holds a COPY of one
 * vault record. These are the entries that move when `entry`'s is rewritten, and
 * one new record goes to all of them: changePassword and the app-key migration.
 *
 * The group names a PHRASE, and one phrase can be imported twice. So a v2 record
 * is left as it is, and so is one `password` does not open: another copy. One it
 * does open must hold `secret`, `entry`'s own, byte for byte, or a member could be
 * handed another wallet's secret: null then, and the caller writes NOTHING.
 */
async function recordsOfOneSecret(
  wallets: WalletEntry[],
  entry: WalletEntry,
  password: string,
  secret: Uint8Array,
): Promise<WalletEntry[] | null> {
  const own = entry.vault as VaultRecord;
  const named = entry.seedGroup ? wallets.filter((w) => w.seedGroup === entry.seedGroup) : [entry];
  const members: WalletEntry[] = [];
  for (const member of named) {
    const v = member.vault;
    if (isVaultRecordV2(v)) continue;
    // Identical bytes need no proof: under one password they are one plaintext.
    if (v.iv !== own.iv || v.ciphertext !== own.ciphertext) {
      const theirs = await unlockVault(v, password).catch(() => null);
      if (!theirs) continue;
      try {
        if (!bytesEqual(theirs, secret)) return null;
      } finally {
        theirs.fill(0);
      }
    }
    members.push(member);
  }
  return members;
}

/** Writes what the open keys watch onto a Zcash entry; true when that changed
 *  it. The list only ever grows. */
function keepZcashWatch(target: WalletEntry, fields: ReturnType<typeof zcashWatchFields>): boolean {
  const length = (e: Pick<WalletEntry, 'zcashWatch' | 'zcashWatchMore'>) =>
    (e.zcashWatch?.length ?? 0) + (e.zcashWatchMore?.length ?? 0);
  if (length(target) >= length(fields)) return false;
  target.zcashWatch = [...fields.zcashWatch];
  target.zcashWatchMore = [...fields.zcashWatchMore];
  return true;
}

export class LiveWalletService implements WalletEngine {
  /** This engine is the UTXO family; the EVM engine sits beside it (engine.ts). */
  readonly family = 'utxo' as const;
  /** ACTIVE seed-wallet: BIP39 seed in memory (null when locked or a pk-wallet). */
  private seed: Uint8Array | null = null;
  /** What satoriEvrKeyAddresses has derived, all of it public, for as long as that seed is open. */
  private readonly evrAsEvm = new WeakMap<Uint8Array, Map<string, import('./evm').EvrmoreAddressAsEvm[]>>();
  /** ACTIVE pk-wallet: raw private key in memory (null when locked or a seed-wallet). */
  private pk: Uint8Array | null = null;
  /**
   * The app MASTER KEY (32 bytes), or null when the app is locked / no app
   * password exists.
   *
   * SAME RULES AS THE SEED, no exceptions: page memory only, never written to
   * storage, never sent to the service worker or a content script, never logged,
   * and ZEROED on lockApp(). It is held as raw bytes rather than as a
   * non-extractable CryptoKey so the buffer can be overwritten on lock (see
   * appKey.ts's header for exactly what that does and does not buy).
   *
   * It deliberately survives lock() (a wallet switch): the whole point of the
   * app password is that choosing another migrated wallet does not ask again.
   * Only lockApp() drops it.
   *
   * IT IS A CLAIM ABOUT A RECORD, NOT A FACT. Every extension page (popup, side
   * panel, detached window) runs its OWN LiveWalletService over ONE shared
   * storage, and changeAppPassword() in any of them replaces `store.appKey`
   * while every other page keeps the key it derived from the record that just
   * went away. So this key is never trusted against a record without first
   * re-establishing the binding: masterKeyForStore() proves it opens the CURRENT
   * record's check blob, and drops it when it does not. Wrapping a wallet key
   * under a stale master key is the one mistake in this file that destroys a
   * seed rather than merely refusing to open one.
   */
  private masterKey: Uint8Array | null = null;
  /**
   * The `salt` of the app record `masterKey` was derived FROM, kept beside it so
   * the key is bound to a record and not merely to a blob.
   *
   * The check blob alone is not that binding. `masterKeyMatchesRecord` proves
   * "this key opens this record's check", and a record whose SALT has been
   * swapped while its check blob was kept still passes: exactly one hostile edit
   * of storage, and the reward for it is permanent. The cached key then wraps a
   * seed into a v2 record in the same write that discards the v1 one, and the
   * salt on disk derives a different key, so no password opens the words again.
   * `store.appKey.salt === this.masterKeySalt` is the other half of the claim,
   * and it costs nothing: the salt is public, it is already in hand, and it is
   * the one field the derivation actually depends on.
   *
   * Null exactly when `masterKey` is null. It holds no secret (a salt is public);
   * it is here only so the two are set and cleared together.
   */
  private masterKeySalt: string | null = null;
  /**
   * A backup file that has been decrypted and described but NOT applied.
   *
   * Held here rather than in the UI because it contains vault records, and for
   * a `passwordless` wallet a vault record is a seed under an empty passphrase.
   * Session-scoped and never persisted: closing the popup forgets it, which is
   * the correct outcome for a restore nobody confirmed.
   */
  private pendingRestore: { store: LiveWalletsStore; preview: BackupPreview; records: BackupRecords } | null = null;
  /** Compression flag of the active pk-wallet's key (matches its source WIF). */
  private pkCompressed = true;
  /** Kind of the ACTIVE wallet, so derive/reveal branch correctly. */
  private activeKind: WalletKind = 'seed';
  private net: EvrmoreNetwork = EVRMORE_MAINNET;
  /** The active wallet's stored network id (LiveNetworkId), tracked alongside
   *  `net`. `net.id` alone can't carry it: Ravencoin mainnet also has net.id
   *  'mainnet', so we keep the canonical LiveNetworkId here for network(). */
  private activeNetworkId: LiveNetworkId = 'mainnet';
  /** Family of the ACTIVE wallet. 'utxo' for every wallet stored before the EVM
   *  engine. When 'evm', `net`/`activeNetworkId` still describe the LAST UTXO
   *  chain (the Electrum side is simply idle) and `activeEvmChainKey` says which
   *  EVM chain the UI is showing; the address does not depend on it. */
  private activeFamily: WalletFamily = 'utxo';
  private activeEvmChainKey: string | null = null;
  /** The ACTIVE entry's EVM address index (its `hdIndex`, absent = 0). Cached
   *  here for the same reason as the network and the family: every derive path
   *  (address, signing key, reveal) is synchronous and cannot re-read the store,
   *  and deriving index 0 for an "Account 2" entry would show and sign for the
   *  WRONG address. Always 0 for a 'pk' or UTXO wallet. */
  private activeHdIndex = 0;
  /** The EVM modules, loaded through the build flag the first time an EVM wallet
   *  is created, imported or unlocked. Null until then, and forever null in a
   *  build without the engine (every EVM operation then refuses clearly). */
  private evm: EvmModules | null = null;
  /** The Monero engine, same rule as `evm` above (loaded on first use through
   *  loadMoneroModules(), forever null in a build without --monero). */
  private monero: MoneroModules | null = null;
  /**
   * ACTIVE Monero wallet: its spend and view keys (null when locked or when
   * the active wallet is another family). SAME RULES AS THE SEED: page memory
   * only, zeroed on lock() and on every activation of another secret. This is
   * the secret a Monero entry unlocks to, in place of `seed`/`pk`: derived at
   * unlock from the vault (BIP39 phrase or 25 words, the Monero engine design
   * notes §2/§3), and what moneroKeysOfActive() copies for the scanner. The
   * BIP39 seed of a sibling entry is NOT kept: a Monero wallet has no UTXO or
   * EVM key to derive, so keeping it would only widen what a leak costs.
   */
  private moneroKeys: MoneroKeys | null = null;
  /**
   * ACTIVE Zcash wallet: its transparent keys (the Zcash engine design
   * notes §9), derived from the BIP39 seed at unlock and zeroed on lock(),
   * exactly like `moneroKeys`. The seed itself is NOT kept for a Zcash entry.
   * zcashKeysOfActive() hands the builder a copy.
   */
  private zcashKeys: ZcashKeys | null = null;
  /**
   * ACTIVE Bittensor wallet: the sr25519 mini secret and its public key (the
   * Bittensor engine design notes §9). Derived from the phrase's ENTROPY plus
   * passphrase at unlock (never from the 64-byte BIP39 seed: Substrate wallets
   * feed PBKDF2 the entropy, §2.1), zeroed on lock(). substrateAccountOfActive()
   * hands the signer a copy.
   */
  private substrateAccount: SubstrateAccount | null = null;
  /**
   * ACTIVE NEB wallet: the 32-byte Ed25519 secret, its public key, lock data
   * and address (docs/design/neb-engine.md §8). Derived from the BIP39 seed at
   * unlock for a seed sibling (SLIP-0010, m/44'/5129538'/0'/0'/0'), or read
   * from the vault for an imported key; zeroed on lock(). nebAccountOfActive()
   * hands the builder a copy.
   */
  private nebAccount: NebAccount | null = null;
  /**
   * The wallet THIS PAGE is on. Every "the ACTIVE wallet" method in this file
   * means this one, and activeWalletId() answers it synchronously.
   *
   * IT IS SESSION STATE, NOT STORE STATE, and that distinction is the whole
   * point. `store.activeId` is ONE field shared by every extension page; the
   * secret in this service's memory, the chain it derives on and the address
   * index it derives at belong to exactly one wallet, the one this page
   * activated. Reading "the active wallet" back out of the shared store let
   * another window's switch repoint a page mid-action: addReceiveAddress()
   * handed the user an address derived from THIS page's seed while raising the
   * OTHER wallet's `addressCount`, so the address shown was never scanned by
   * the wallet that owns it and coins sent there could go unseen. changePassword
   * put the new password on whichever wallet the store called active.
   *
   * WHAT SETS IT: activateEntry(), i.e. every deliberate activation this page
   * makes (create, import, unlock, switch, add account, promotion after a
   * removal). A page that has activated nothing yet -- a freshly constructed
   * service, which is what the popup, the side panel and a dApp approval page
   * each are -- ADOPTS the store's `activeId` on its first read, which is what
   * keeps a fresh service correct. After that it moves only when this page moves
   * it, and re-adopts only when its wallet is gone from the store (another page
   * removed it). On an install with one wallet the two are always the same id.
   */
  private activeId: string | null = null;
  private client: ElectrumClient;
  private provider: ElectrumWalletDataProvider;
  /** Delays (ms) between poll attempts used to resolve an UNKNOWN broadcast
   *  outcome. Defaults to ~45s total spread over 8 attempts; a test may pass
   *  a short array via the constructor to keep the suite fast. */
  private readonly broadcastPollDelaysMs: number[];

  /** The last updateStore of this page, settled or not. */
  private writes: Promise<unknown> = Promise.resolve();

  /** The UTXO account of the active entry (WalletEntry.account). */
  private activeAccount = 0;

  /** How often lockApp() has run (editRecord() and a restore run it too). Work begun before one takes nothing into
   *  memory after it and drops nothing: what is there by then is whoever's has unlocked since. Each door takes the
   *  count before its first await and asks it in the same breath as it takes, with no await between. */
  private locks = 0;

  /** `locks`, for the page: an unlock refused while it moved was not judged. */
  lockCount(): number {
    return this.locks;
  }

  /** HARD SAFETY GATE. Must be set true by an explicit user action before any
   *  real broadcast. Defaults false; building/signing for review is always ok. */
  allowBroadcast = false;

  constructor(
    client: ElectrumClient = createElectrumClient(),
    private readonly options?: { broadcastPollDelaysMs?: number[]; storage?: KeyValueStorage },
  ) {
    this.client = client;
    this.provider = this.newProvider();
    this.broadcastPollDelaysMs = options?.broadcastPollDelaysMs ?? DEFAULT_BROADCAST_POLL_DELAYS_MS;
  }

  /** The watch-only provider of the chain the wallet is on, and of no other: what it has read stays with it, and
   *  once it is replaced it asks nothing. */
  private newProvider(): ElectrumWalletDataProvider {
    const made: ElectrumWalletDataProvider = new ElectrumWalletDataProvider(
      clientWhile(this.client, () => this.provider === made),
      { networkId: 'mainnet', network: this.net },
    );
    return made;
  }

  // --- multi-wallet store -------------------------------------------------

  /** Where this service reads and writes its wallets: the storage in its options, or else the app's own,
   *  asked for at each use. */
  get storage(): KeyValueStorage {
    return this.options?.storage ?? getStorage();
  }

  /** Load the multi-wallet store, migrating a legacy single-wallet install on
   *  first access. Always refreshes the cached active id. */
  private async loadStore(): Promise<LiveWalletsStore> {
    const existing = await this.storage.get<LiveWalletsStore>(WALLETS_KEY);
    if (existing && Array.isArray(existing.wallets)) {
      // THE PAGE KEEPS ITS OWN WALLET (see `activeId`). A page that has not
      // activated one yet adopts the store's, and so does one whose wallet has
      // been removed from under it; otherwise a switch in another window would
      // repoint this page's chain, address index and derivation mid-action.
      const kept =
        this.activeId && existing.wallets.some((w) => w.id === this.activeId) ? this.activeId : null;
      this.activeId = kept ?? (existing.activeId || null);
      // Make the active chain follow the active wallet on load (before any
      // unlock) so network()/marker/magic are correct for a stored RVN wallet.
      const active = existing.wallets.find((w) => w.id === this.activeId);
      if (active) this.activateEntry(active);
      return existing;
    }

    // Migration: a pre-multi-wallet install has a single `liveWallet` record.
    // Wrap it as "Wallet 1" and persist under the new key. The old key is left
    // untouched (harmless) so a downgrade wouldn't lose data.
    const legacy = await this.storage.get<LiveWalletMeta>(LEGACY_KEY);
    if (legacy && legacy.vault) {
      const id = genWalletId(new Set());
      const store: LiveWalletsStore = {
        version: 1,
        wallets: [
          {
            id,
            name: 'Wallet 1',
            network: legacy.network,
            vault: legacy.vault,
            createdAt: legacy.createdAt,
          },
        ],
        activeId: id,
        rev: 1,
      };
      await this.storage.set(WALLETS_KEY, store);
      this.activeId = id;
      return store;
    }

    this.activeId = null;
    return { version: 1, wallets: [], activeId: '' };
  }

  /**
   * THE ONLY WAY ANYTHING IN THIS FILE WRITES THE WALLET STORE, and the reason
   * every caller is correct without having to remember to be.
   *
   * `mutate` is handed a store read MOMENTS ago and changes it in place. What is
   * written is that same object, and only if storage is still at the revision it
   * was read at. If another page wrote in between, the prepared write is thrown
   * away, the store is READ AGAIN and `mutate` is called AGAIN on the fresh one.
   *
   * THE CONTRACT ON `mutate`, and it is the whole discipline:
   *   - it MAY RUN MORE THAN ONCE, so it must decide everything from the store
   *     it is handed. Anything computed from an earlier read (a wallet id, a
   *     wallet count, "the active wallet") is stale by definition and must be
   *     recomputed inside, or pinned by id and re-found inside.
   *   - anything EXPENSIVE (scrypt) that a retry should not repeat belongs
   *     outside, and then what it produced must be re-validated inside against
   *     the fresh store, because it was computed from a store that has moved.
   *   - returning NO_WRITE abandons the write with the store untouched.
   *   - throwing abandons the write and propagates.
   *
   * THIS PAGE'S WRITES GO ONE AT A TIME (`writes`). writeStore checks the
   * revision and then writes, so a second write of ours in between would pass
   * the same check and drop the first. A `mutate` must not call updateStore.
   *
   * WHEN THE RETRIES RUN OUT it throws StoreWriteFailedError, and nothing was
   * written. That is a real answer, not an internal detail: it means another
   * page kept writing and this action did not happen, which is neither the
   * user's mistake nor a success. Callers must not fold it into their own
   * "that did not work" answer, and must not swallow it.
   *
   * What this replaces: `const store = await this.loadStore(); ...; await
   * this.saveStore(store)`, which writes the WHOLE object from a snapshot taken
   * before the slow part and so erases whatever another page did in that window.
   */
  private updateStore<T>(
    mutate: (store: LiveWalletsStore) => T | typeof NO_WRITE | Promise<T | typeof NO_WRITE>,
  ): Promise<T | typeof NO_WRITE> {
    const turn = this.writes.then(() => this.writeInTurn(mutate));
    this.writes = turn.catch(() => undefined);
    return turn;
  }

  private async writeInTurn<T>(
    mutate: (store: LiveWalletsStore) => T | typeof NO_WRITE | Promise<T | typeof NO_WRITE>,
  ): Promise<T | typeof NO_WRITE> {
    for (let attempt = 1; ; attempt++) {
      const store = await this.loadStore();
      const baseRev = storeRev(store);
      const result = await mutate(store);
      if (result === NO_WRITE) return NO_WRITE;
      try {
        await this.writeStore(store, baseRev);
      } catch (err) {
        if (err instanceof StoreConflictError) {
          if (attempt < STORE_WRITE_ATTEMPTS) continue;
          // Out of attempts. Nothing has been written, and the caller is told
          // that in a type it can tell apart from every other failure.
          throw new StoreWriteFailedError();
        }
        throw err;
      }
      return result;
    }
  }

  /** One write of the record, for the way back past a forgotten app password (magicWayBack.ts) alone.
   *  `edit` changes the record as it is then, and says whether to write it. Once written, this page is as
   *  after a restore that replaced the wallets: no wallet open, no master key held. */
  async editRecord(edit: (record: LiveWalletsStore) => boolean): Promise<boolean> {
    const written = await this.updateStore((store) => (edit(store) ? (true as const) : NO_WRITE));
    if (written === NO_WRITE) return false;
    this.activeId = null;
    this.lockApp();
    return true;
  }

  /** `secret`, read out for a page by work begun when `locks` was `since`: not handed over where a lock came
   *  since. Thrown, not null: null says the password was refused. */
  private unlessLocked<T>(since: number, secret: T): T {
    if (since !== this.locks) throw new Error('locked');
    return secret;
  }

  /** `entry` put in use with its secret (`hold`), unless a lock came since `since`: then `zero`, and no more. */
  private take(since: number, entry: WalletEntry, hold: () => void, zero: () => void): void {
    if (since !== this.locks) return zero();
    this.activateEntry(entry);
    hold();
  }

  /**
   * Write `store` back, but ONLY if storage is still at `baseRev`; otherwise
   * refuse, because this object was computed from a store that no longer exists
   * and writing it would delete whatever replaced it.
   *
   * This is a compare-and-swap over a key-value store that has no CAS of its
   * own, so the comparison and the write are two calls, not one. What remains is
   * another page writing between them, against the hundreds of milliseconds of
   * scrypt that the old shape left open; and every path that could lose a seed
   * in that sliver still refuses rather than guesses (the migration re-checks the
   * v1 record it decrypted, changeAppPassword re-checks the record it derived
   * from). Private: updateStore() is the entry point, so no caller can hold a
   * snapshot across a write by accident.
   */
  private async writeStore(store: LiveWalletsStore, baseRev: number): Promise<void> {
    const current = await this.storage.get<LiveWalletsStore>(WALLETS_KEY);
    if (storeRev(current) !== baseRev) throw new StoreConflictError();
    store.rev = baseRev + 1;
    await this.storage.set(WALLETS_KEY, store);
    // DELIBERATELY DOES NOT TOUCH `this.activeId`. A write is not an
    // activation: `store.activeId` here is whatever the SHARED store said,
    // which for a rename or an address-count bump is another page's choice.
    // Every mutator that really does move this page's wallet ends in
    // activateEntry(), which is the one thing that sets it.
  }

  /** The entry THIS PAGE is on, inside `store`. Resolved from the session's own
   *  id, never from the store's shared `activeId` (see `activeId` above). Every
   *  caller hands in a store that came from loadStore(), which is what
   *  guarantees the session id is resolved before this is asked. */
  private sessionEntry(store: LiveWalletsStore): WalletEntry | undefined {
    const id = this.activeId ?? store.activeId;
    return store.wallets.find((w) => w.id === id);
  }

  /** The id of the wallet THIS PAGE is on, adopting the store's active wallet
   *  when this service has activated nothing yet. Null when there is no wallet
   *  to be on. Callers pin this id and then re-find the entry BY ID inside the
   *  write, so a mutator that is re-applied cannot drift onto another wallet. */
  private async sessionWalletId(): Promise<string | null> {
    await this.loadStore();
    return this.activeId;
  }

  /** Point the service at `entry`: its family, and for a UTXO wallet its chain
   *  (Electrum pool, params, magic). Every place that activates a wallet routes
   *  through here so family, chain and the SESSION'S wallet id always follow the
   *  wallet together. */
  private activateEntry(
    entry: Pick<WalletEntry, 'id' | 'network' | 'family' | 'evmChainKey' | 'hdIndex' | 'account'>,
  ): void {
    this.activeId = entry.id;
    this.activeAccount = entry.account ?? 0;
    this.activeFamily = entry.family ?? 'utxo';
    // An entry stored before EVM accounts existed has no hdIndex; it IS index 0.
    this.activeHdIndex = entry.hdIndex ?? 0;
    if (this.activeFamily === 'evm') {
      // The Electrum side stays where it was (idle): an EVM account has no
      // UTXO chain, and re-pointing the pool at 'evm' would resolve to Evrmore.
      this.activeEvmChainKey = entry.evmChainKey ?? null;
      return;
    }
    this.activeEvmChainKey = null;
    // A Monero, Zcash or Bittensor wallet has no UTXO chain either: the
    // Electrum side stays idle exactly as it does for an EVM account (each of
    // them reads and relays through the gateway).
    if (this.activeFamily === 'monero' || this.activeFamily === 'zcash' || this.activeFamily === 'substrate' || this.activeFamily === 'neb') return;
    this.setActiveNetwork(this.utxoNetworkOf(entry.network));
  }

  /** The UTXO chain id of a stored `network`, for a wallet that IS utxo. An EVM,
   *  Monero, Zcash or Bittensor sentinel here is a family-blind caller's bug and
   *  resolves to Evrmore mainnet only for read paths that cannot get here (every
   *  activation is family-gated). */
  private utxoNetworkOf(network: StoredNetworkId): LiveNetworkId {
    return network === EVM_NETWORK || network === MONERO_NETWORK || network === ZCASH_NETWORK || network === TAO_NETWORK || network === NEB_NETWORK
      ? 'mainnet'
      : network;
  }

  /** The EVM modules, loading them through the build flag on first use. Throws a
   *  clear error in a build without the engine, so an EVM wallet can never be
   *  created, unlocked or signed for by a package that does not carry EVM. */
  private async requireEvm(): Promise<EvmModules> {
    if (this.evm) return this.evm;
    const mods = await loadEvmModules();
    if (!mods) throw new Error('This build of Satori GO has no EVM engine.');
    this.evm = mods;
    return mods;
  }

  /** The EVM modules when an EVM wallet is ACTIVE (they were loaded to activate
   *  it); a synchronous accessor for the address/sign paths that cannot await. */
  private evmModules(): EvmModules {
    if (!this.evm) throw new Error('EVM engine not loaded');
    return this.evm;
  }

  /** The Monero engine, loading it through the build flag on first use. Throws
   *  the same shape of error as requireEvm() in a build without --monero, so a
   *  Monero wallet can never be added, imported or unlocked by a package that
   *  does not carry the engine. */
  private async requireMonero(): Promise<MoneroModules> {
    if (this.monero) return this.monero;
    const mods = await loadMoneroModules();
    if (!mods) throw new Error('This build of Satori GO has no Monero engine.');
    this.monero = mods;
    return mods;
  }

  /** The Monero engine when a Monero wallet is ACTIVE (loaded to activate it);
   *  synchronous, for getAddress() and the other paths that cannot await. */
  private moneroModules(): MoneroModules {
    if (!this.monero) throw new Error('Monero engine not loaded');
    return this.monero;
  }

  /**
   * The keys a Monero entry's vault plaintext decodes to (the Monero engine
   * design notes §2 and §3): 25 legacy words are the spend key in another
   * encoding; anything else is the BIP39 phrase (plus its passphrase, through
   * the same envelope every seed wallet uses) under the shipped scheme. The
   * plaintext is the caller's to drop; the keys are a fresh set the caller owns.
   */
  private moneroKeysFromSecret(monero: MoneroModules, secret: string): MoneroKeys {
    const { mnemonic, passphrase } = decodeSeedSecret(secret);
    if (isLegacyMoneroSecret(mnemonic)) return monero.moneroKeysFromLegacyWords(mnemonic);
    return monero.moneroKeysFromBip39(mnemonic, passphrase);
  }

  /** Make a Monero key set the active in-memory secret (zeroing any prior
   *  seed, key or Monero keys). The keys are taken over, not copied. */
  private setActiveMoneroKeys(keys: MoneroKeys): void {
    this.seed?.fill(0);
    this.seed = null;
    this.pk?.fill(0);
    this.pk = null;
    this.dropMoneroKeys();
    this.dropZcashKeys();
    this.dropSubstrateAccount();
    this.dropNebAccount();
    this.moneroKeys = keys;
    this.activeKind = 'seed';
  }

  private dropMoneroKeys(): void {
    if (this.moneroKeys) {
      this.moneroKeys.spendSec.fill(0);
      this.moneroKeys.viewSec.fill(0);
      this.moneroKeys.spendPub.fill(0);
      this.moneroKeys.viewPub.fill(0);
      this.moneroKeys = null;
    }
  }

  /** Make a Zcash key set the active in-memory secret (zeroing any prior seed,
   *  key or engine keys). The keys are taken over, not copied. */
  private setActiveZcashKeys(keys: ZcashKeys): void {
    this.seed?.fill(0);
    this.seed = null;
    this.pk?.fill(0);
    this.pk = null;
    this.dropMoneroKeys();
    this.dropZcashKeys();
    this.dropSubstrateAccount();
    this.dropNebAccount();
    this.zcashKeys = keys;
    this.activeKind = 'seed';
  }

  private dropZcashKeys(): void {
    if (this.zcashKeys) {
      zeroZcashKeys(this.zcashKeys);
      this.zcashKeys = null;
    }
  }

  /** Make a Substrate account the active in-memory secret (same zeroing rule). */
  private setActiveSubstrateAccount(account: SubstrateAccount): void {
    this.seed?.fill(0);
    this.seed = null;
    this.pk?.fill(0);
    this.pk = null;
    this.dropMoneroKeys();
    this.dropZcashKeys();
    this.dropSubstrateAccount();
    this.dropNebAccount();
    this.substrateAccount = account;
    this.activeKind = 'seed';
  }

  private dropSubstrateAccount(): void {
    if (this.substrateAccount) {
      zeroSubstrateAccount(this.substrateAccount);
      this.substrateAccount = null;
    }
  }

  /** Make a NEB account the active in-memory secret (same zeroing rule).
   *  `kind` is the entry's: 'seed' for a sibling, 'pk' for an imported key. */
  private setActiveNebAccount(account: NebAccount, kind: 'seed' | 'pk'): void {
    this.seed?.fill(0);
    this.seed = null;
    this.pk?.fill(0);
    this.pk = null;
    this.dropMoneroKeys();
    this.dropZcashKeys();
    this.dropSubstrateAccount();
    this.dropNebAccount();
    this.nebAccount = account;
    this.activeKind = kind;
  }

  private dropNebAccount(): void {
    if (this.nebAccount) {
      zeroNebAccount(this.nebAccount);
      this.nebAccount = null;
    }
  }

  /**
   * The NEB account a vault plaintext opens to. A seed entry holds the BIP39
   * phrase: SLIP-0010 Ed25519 over its 64-byte seed, account 0 (the path is
   * fixed forever, docs/design/neb-engine.md §2). A key entry holds the 64-hex
   * secret itself. The seed and the intermediate secret are wiped here; the
   * account is a fresh object the caller owns.
   */
  private async nebAccountFromVault(secret: string, kind: 'seed' | 'pk'): Promise<NebAccount> {
    if (kind === 'pk') {
      const raw = parseNebSecretHex(secret);
      try {
        return nebAccountFromSecret(raw);
      } finally {
        raw.fill(0);
      }
    }
    const { mnemonic, passphrase } = decodeSeedSecret(secret);
    if (isLegacyMoneroSecret(mnemonic)) throw new Error('not-a-seed-wallet');
    const seed = await mnemonicToSeed(mnemonic, passphrase);
    try {
      const raw = nebSecretFromSeed(seed);
      try {
        return nebAccountFromSecret(raw);
      } finally {
        raw.fill(0);
      }
    } finally {
      seed.fill(0);
    }
  }

  /**
   * The Substrate account a seed wallet's vault plaintext derives to (the
   * Bittensor engine design notes §2.1): PBKDF2 over the phrase's ENTROPY with
   * the BIP39 passphrase in the salt, never over the 64-byte seed. The
   * plaintext is the caller's to drop; the account is a fresh object the
   * caller owns (zero it with zeroSubstrateAccount when done).
   */
  private substrateAccountFromSecret(secret: string): SubstrateAccount {
    const { mnemonic, passphrase } = decodeSeedSecret(secret);
    const mini = miniSecretFromMnemonic(mnemonic, passphrase);
    try {
      // accountFromMiniSecret COPIES the mini secret; this local is wiped here.
      return accountFromMiniSecret(mini);
    } finally {
      mini.fill(0);
    }
  }

  private netFor(network: LiveNetworkId): EvrmoreNetwork {
    switch (network) {
      case 'testnet':
        return EVRMORE_TESTNET;
      case 'ravencoin-mainnet':
        return RAVENCOIN_MAINNET;
      case 'bitcoingold-mainnet':
        return BITCOINGOLD_MAINNET;
      case 'litecoin-mainnet':
        return LITECOIN_MAINNET;
      case 'wojakcoin-mainnet':
        return WOJAKCOIN_MAINNET;
      case 'bitcoin-mainnet':
        return BITCOIN_MAINNET;
      case 'dogecoin-mainnet':
        return DOGECOIN_MAINNET;
      case 'neoxa-mainnet':
        return NEOXA_MAINNET;
      case 'bitcoinblake2b-mainnet':
        return BITCOIN_BLAKE2B_MAINNET;
      case 'xfer-mainnet':
        return XFER_MAINNET;
      case 'blockzero-mainnet':
        return BLOCKZERO_MAINNET;
      case 'mainnet':
      default:
        return EVRMORE_MAINNET;
    }
  }

  /** Set the active in-memory network (both the resolved params and the canonical
   *  LiveNetworkId that network() reports). Every place that activates a wallet
   *  routes through here so the active chain follows the wallet.
   *
   *  Also retargets the shared Electrum client's server pool. When the chain
   *  actually CHANGES the watch-only provider is replaced by the new chain's, and
   *  we drop the current connection so the next request reconnects against
   *  the new chain's pool (Evrmore and Ravencoin are different hosts with the same
   *  asset dialect; a stale socket must never serve the other chain's reads). */
  private setActiveNetwork(network: LiveNetworkId): void {
    const changed = this.activeNetworkId !== network;
    this.activeNetworkId = network;
    this.net = this.netFor(network);
    this.client.setPoolChain?.(network);
    if (changed) {
      this.provider = this.newProvider();
      try {
        this.client.close();
      } catch {
        // best-effort teardown; the next request reconnects anyway.
      }
    }
  }

  // --- lifecycle (operates on the ACTIVE wallet) --------------------------

  async exists(): Promise<boolean> {
    // The start's first question. A restore that was cut short is finished
    // here, before anything is shown of the wallets it brought.
    await this.finishRestore().catch(() => undefined);
    const store = await this.loadStore();
    return store.wallets.length > 0;
  }

  /**
   * Create a brand-new live wallet, ADD it to the list, make it active and
   * unlock it (seed in memory). Returns the mnemonic ONCE for backup. For the
   * very first wallet this is identical to the old single-wallet behavior.
   *
   * `opts.passphrase` is the BIP39 passphrase (the "25th word"), the SAME field
   * import() takes, routed through the same addWallet(): one way to attach one,
   * not two. Setting it means the returned mnemonic alone no longer restores
   * this wallet, so a caller that offers it owes the user that warning. Omitted
   * or empty is byte-for-byte the old behaviour, down to the bare-mnemonic vault
   * payload encodeSeedSecret() writes.
   */
  async create(
    password: string,
    opts?: {
      network?: LiveNetworkId;
      strength?: 128 | 256;
      name?: string;
      passphrase?: string;
      /** 'evm' creates ONE account that spans every EVM chain, showing
       *  `evmChainKey` first (default: the registry's default chain). */
      family?: WalletFamily;
      evmChainKey?: string;
    },
  ): Promise<{ mnemonic: string }> {
    const mnemonic = generateMnemonic(opts?.strength ?? 128);
    await this.addWallet(
      mnemonic,
      password,
      opts?.network ?? 'mainnet',
      opts?.name,
      opts?.passphrase ?? '',
      { family: opts?.family, evmChainKey: opts?.evmChainKey },
      'generated',
    );
    return { mnemonic };
  }

  /**
   * Import an existing BIP39 mnemonic as a NEW wallet, make it active + unlock.
   *
   * `passphrase` is the BIP39 passphrase (the "25th word"), which is NOT the
   * wallet password: it feeds the seed derivation, so a different passphrase is
   * a different wallet with different addresses. Omitted/empty behaves exactly
   * as before.
   */
  async import(
    mnemonic: string,
    password: string,
    network: LiveNetworkId = 'mainnet',
    name?: string,
    passphrase = '',
    family?: { family?: WalletFamily; evmChainKey?: string; owesScan?: boolean; onSaved?: (id: string) => void },
  ): Promise<void> {
    const trimmed = readPhrase(mnemonic);
    if (!validateMnemonic(trimmed)) throw new Error('Invalid recovery phrase');
    await this.addWallet(trimmed, password, network, name, passphrase, family, 'imported');
  }

  /** Encrypt the mnemonic, append a seed-wallet entry, set it active and unlock it.
   *  `origin` records whether the phrase was generated here or typed in
   *  (WalletEntry.origin); "Add Monero" reads it later. */
  private async addWallet(
    mnemonic: string,
    password: string,
    network: LiveNetworkId,
    name?: string,
    passphrase = '',
    family?: { family?: WalletFamily; evmChainKey?: string; owesScan?: boolean; onSaved?: (id: string) => void },
    origin?: WalletOrigin,
    sealing?: SessionKeySealing,
  ): Promise<void> {
    const since = this.locks;
    const isEvm = family?.family === 'evm';
    // A NEB wallet made or imported from a phrase of its own (not a sibling):
    // the same entry shape addNebAccount writes, with its own vault.
    const isNeb = family?.family === 'neb';
    // Load (and thereby require) the engine BEFORE anything is written: a build
    // without it must fail here, not after a vault exists for an unusable wallet.
    const evm = isEvm ? await this.requireEvm() : null;
    // 'session-key' (addSiblingWithSessionKey only): the vault is a v2 record
    // sealed INSIDE the write under the master key proven against that very
    // store (sealUnderSessionKey). `password` is ignored and the wallet is NOT
    // passwordless: the app password is what opens it. Every other caller takes
    // the v1 branch exactly as before.
    const sessionSealed = sealing === SESSION_KEY_SEALING;
    const passwordless = !sessionSealed && password.length === 0;
    const secretText = encodeSeedSecret(mnemonic, passphrase);
    const v1Vault = sessionSealed ? null : await createVault(secretText, passwordless ? NO_PASSWORD : password);
    const seed = await mnemonicToSeed(mnemonic, passphrase);
    const seedId = seedIdOf(seed);
    let nebAccount: NebAccount | null = null;
    if (isNeb) {
      const raw = nebSecretFromSeed(seed);
      try {
        nebAccount = nebAccountFromSecret(raw);
      } finally {
        raw.fill(0);
      }
    }
    // The id and the default name are the two things that depend on WHAT ELSE is
    // in the store, so they are decided inside the write, on the store the write
    // is actually based on. Another page that added a wallet during the scrypt
    // above would otherwise have handed this one a colliding id.
    let entry: WalletEntry | typeof NO_WRITE;
    try {
      entry = await this.updateStore(async (store) => {
      const vault: StoredVaultRecord = v1Vault ?? (await this.sealUnderSessionKey(store, secretText));
      const id = genWalletId(new Set(store.wallets.map((w) => w.id)));
      const walletName = name?.trim() || defaultName(store.wallets, store.wallets.length + 1, (n) => `Wallet ${n}`);
      let created: WalletEntry;
      if (evm) {
        const chainKey =
          family?.evmChainKey && evm.isEvmChainKey(family.evmChainKey)
            ? family.evmChainKey
            : evm.DEFAULT_EVM_CHAIN_KEY;
        // Same seed, coin type 60, index 0: the address MetaMask shows for these words.
        const address = evm.deriveEvmKey(seed, 0).address;
        created = {
          id,
          name: walletName,
          network: EVM_NETWORK,
          vault,
          createdAt: Date.now(),
          kind: 'seed',
          address,
          passwordless,
          family: 'evm',
          evmChainKey: chainKey,
          // This IS Account 1, and its own address names the group every further
          // account of these words joins (the EVM accounts design notes).
          hdIndex: 0,
          seedGroup: address.toLowerCase(),
          ...(origin ? { origin } : {}),
        };
      } else if (nebAccount) {
        const address = nebAccount.address;
        if (store.wallets.some((w) => (w.family ?? 'utxo') === 'neb' && w.address === address)) {
          throw new Error('You already have a NEB wallet for this recovery phrase.');
        }
        created = {
          id,
          name: walletName,
          network: NEB_NETWORK,
          vault,
          createdAt: Date.now(),
          kind: 'seed',
          address,
          passwordless,
          family: 'neb',
          ...(origin ? { origin } : {}),
        };
      } else {
        const net = this.netFor(network);
        const address = deriveAddress(seed, net, 0, 0, 0).address;
        created = {
          id,
          name: walletName,
          network,
          vault,
          createdAt: Date.now(),
          kind: 'seed',
          address,
          passwordless,
          ...(origin ? { origin } : {}),
          // Words made just now have no history anywhere to look for.
          ...(origin === 'generated' && net.legacyBip44 ? { widerScanned: true as const } : {}),
          ...(family?.owesScan ? { widerScanned: false as const } : {}),
        };
      }
      created.seedId = seedId;
      store.wallets.push(created);
      store.activeId = id;
      return created;
      });
    } catch (e) {
      // Nothing was written: the seed derived above must not outlive the call.
      seed.fill(0);
      if (nebAccount) zeroNebAccount(nebAccount);
      throw e;
    }
    if (entry === NO_WRITE) {
      seed.fill(0);
      if (nebAccount) zeroNebAccount(nebAccount);
      throw new Error('could not save the wallet');
    }
    // Told once it is in the store: whoever must take this wallet back, and no other, needs its id.
    family?.onSaved?.(entry.id);
    this.take(
      since,
      entry,
      () => {
        if (!nebAccount) return this.setActiveSeed(seed);
        // A NEB wallet unlocks to its one account; the BIP39 seed is not kept.
        seed.fill(0);
        this.setActiveNebAccount(nebAccount, 'seed');
      },
      () => {
        seed.fill(0);
        if (nebAccount) zeroNebAccount(nebAccount);
      },
    );
  }

  /**
   * Import a single private key (WIF or 64-char hex) as a NEW wallet, make it
   * active + unlock it. Unlike a seed wallet this has exactly ONE address — the
   * scheme Satori-network wallets use. The vault stores the canonical WIF.
   */
  async importPrivateKey(
    privateKeyInput: string,
    password: string,
    network: LiveNetworkId = 'mainnet',
    name?: string,
    family?: { family?: WalletFamily; evmChainKey?: string; onSaved?: (id: string) => void },
  ): Promise<void> {
    return this.importPrivateKeyAs(privateKeyInput, password, network, name, family);
  }

  /** importPrivateKey, plus the PRIVATE `sealing` choice (see addWallet): only
   *  addSiblingWithSessionKey passes 'session-key'. Kept off the public method
   *  so no caller outside this class can ask for a v2 record. */
  private async importPrivateKeyAs(
    privateKeyInput: string,
    password: string,
    network: LiveNetworkId,
    name: string | undefined,
    family: { family?: WalletFamily; evmChainKey?: string; onSaved?: (id: string) => void } | undefined,
    sealing?: SessionKeySealing,
  ): Promise<void> {
    const since = this.locks;
    if (family?.family === 'evm') {
      return this.importEvmPrivateKey(privateKeyInput, password, name, family.evmChainKey, sealing, family.onSaved);
    }
    const { privateKey, compressed } = parsePrivateKey(privateKeyInput);
    const net = this.netFor(network);
    // An uncompressed key cannot back a usable native-segwit wallet: the P2WPKH
    // address built from it is unspendable under standard relay policy, and no
    // other wallet derives that address, so accepting the import would strand
    // anything sent to it. Refuse at the import boundary with a message the user
    // can act on, rather than letting the address layer throw a byte-count error.
    // Deliberately NOT silently compressing: the compressed key is a DIFFERENT
    // address, so "helpfully" switching would show a funded-looking wallet that
    // is not where this key's coins actually are.
    if (!compressed && net.addressFormat === 'p2wpkh') {
      throw new Error(
        `This is an uncompressed private key. ${net.displayName} uses native segwit addresses, which require a compressed key.`,
      );
    }
    const derived = privateKeyToDerived(privateKey, net, compressed);
    const sessionSealed = sealing === SESSION_KEY_SEALING;
    const passwordless = !sessionSealed && password.length === 0;
    // Store the canonical WIF (not the user's raw input) so unlock() is uniform.
    const v1Vault = sessionSealed ? null : await createVault(derived.wif, passwordless ? NO_PASSWORD : password);
    const created = await this.updateStore(async (store) => {
      const vault: StoredVaultRecord = v1Vault ?? (await this.sealUnderSessionKey(store, derived.wif));
      const id = genWalletId(new Set(store.wallets.map((w) => w.id)));
      const walletName = name?.trim() || defaultName(store.wallets, store.wallets.length + 1, (n) => `Satori wallet ${n}`);
      const entry: WalletEntry = {
        id,
        name: walletName,
        network,
        vault,
        createdAt: Date.now(),
        kind: 'pk',
        address: derived.address,
        passwordless,
        seedId: seedIdOfKey(privateKey),
      };
      store.wallets.push(entry);
      store.activeId = id;
      return entry;
    });
    if (created === NO_WRITE) throw new Error('could not save the wallet');
    family?.onSaved?.(created.id);
    // activateEntry rather than setActiveNetwork(network): same chain, and it is
    // also what makes THIS page's session point at the wallet it just created.
    this.take(since, created, () => this.setActivePk(privateKey, compressed), () => privateKey.fill(0));
  }

  /**
   * Import an EVM private key as a NEW single-address EVM account, make it active
   * and unlock it. Raw hex (64 chars, optional 0x: what MetaMask exports) or a WIF:
   * a WIF wraps the same secp256k1 key, so an Evrmore key lands on the Base address
   * of that key, the one Satori keeps its rewards for (2026-11-04).
   * The vault stores the canonical bare hex so unlock() parses it the same way it
   * parses a seed-wallet's key.
   */
  private async importEvmPrivateKey(
    privateKeyInput: string,
    password: string,
    name?: string,
    evmChainKey?: string,
    sealing?: SessionKeySealing,
    onSaved?: (id: string) => void,
  ): Promise<void> {
    const since = this.locks;
    const evm = await this.requireEvm();
    const { privateKey } = parsePrivateKey(privateKeyInput);
    const key = evm.privateKeyToEvmKey(privateKey);
    const chainKey = evmChainKey && evm.isEvmChainKey(evmChainKey) ? evmChainKey : evm.DEFAULT_EVM_CHAIN_KEY;
    const sessionSealed = sealing === SESSION_KEY_SEALING;
    const passwordless = !sessionSealed && password.length === 0;
    const keyHex = bytesToHex(privateKey);
    const v1Vault = sessionSealed ? null : await createVault(keyHex, passwordless ? NO_PASSWORD : password);
    const entry = await this.updateStore(async (store) => {
      const vault: StoredVaultRecord = v1Vault ?? (await this.sealUnderSessionKey(store, keyHex));
      const id = genWalletId(new Set(store.wallets.map((w) => w.id)));
      const walletName = name?.trim() || defaultName(store.wallets, store.wallets.length + 1, (n) => `Wallet ${n}`);
      const created: WalletEntry = {
        id,
        name: walletName,
        network: EVM_NETWORK,
        vault,
        createdAt: Date.now(),
        kind: 'pk',
        address: key.address,
        passwordless,
        seedId: seedIdOfKey(privateKey),
        family: 'evm',
        evmChainKey: chainKey,
      };
      store.wallets.push(created);
      store.activeId = id;
      return created;
    });
    if (entry === NO_WRITE) throw new Error('could not save the wallet');
    onSaved?.(entry.id);
    this.take(since, entry, () => this.setActivePk(privateKey, true), () => privateKey.fill(0));
  }

  // --- the app password (the app-password design notes §3-§6) -----------------
  //
  // OPTIONAL, AND OFF UNTIL THE USER TURNS IT ON. Every method below is inert
  // on an install with no app record: hasAppPassword() is false, masterKey stays
  // null, and unlock()/verifyPassword()/reveal* take exactly the v1 branches
  // they always took.

  /** Is an app password configured on this device? */
  async hasAppPassword(): Promise<boolean> {
    const store = await this.loadStore();
    return !!store.appKey;
  }

  /**
   * THE ONE STATE THE FORCED SETUP SCREEN EXISTS FOR (the app-password design notes
   * §12): at least one wallet opens with NO password at all, and there is no app
   * password on this device to protect it with.
   *
   * `passwordless: true` means the vault is encrypted with an EMPTY passphrase,
   * so that wallet's seed is effectively at rest in the clear and anyone with
   * this computer can spend from it. An app password is the only thing in this
   * release that fixes it, so a user in this state is REQUIRED to set one before
   * the wallet opens. That was chosen over a dismissible nudge.
   *
   * EXACTLY TWO CONDITIONS, and the third clause is not a third condition:
   * `setAppPassword()` REFUSES while any wallet is already v2 with no app record
   * on disk (a damaged state it deliberately will not bury), so demanding a
   * password there would be demanding something nothing could satisfy: a screen
   * with no way out and no way to the wallet. The trigger and the action it
   * demands must agree, and they do because both ask the same question. That
   * state is unreachable by any path this code has (removeWallet drops the
   * record only with the LAST wallet, when no v2 vault is left), so none of the
   * four real combinations of "passwordless wallet" x "app password" is changed
   * by it.
   *
   * FALSE once an app password exists, even with a passwordless wallet still on
   * v1: that user has a password, was told at their lock screen what moving the
   * wallet over would do, and DECLINED. Re-asking a question already answered is
   * not this screen's job; the transitional prompt keeps offering it.
   */
  async appPasswordRequired(): Promise<boolean> {
    const store = await this.loadStore();
    if (store.appKey) return false;
    if (store.wallets.some((w) => isVaultRecordV2(w.vault))) return false;
    return store.wallets.some((w) => w.passwordless === true);
  }

  /** Is the master key held in memory right now (i.e. the app is unlocked)? */
  appUnlocked(): boolean {
    return this.masterKey !== null;
  }

  /** Replace the in-memory master key, zeroing whatever it displaces. `salt` is
   *  the app record the key was derived FROM; it is kept with the key so the two
   *  can never drift apart, and both go away together. `since` is `locks` as it
   *  was when the work that derived the key began: a lock that came since wins,
   *  and the key is zeroed instead of held. */
  private setMasterKey(key: Uint8Array | null, salt: string | null, since: number): void {
    if (since !== this.locks) return zeroKey(key);
    if (this.masterKey && this.masterKey !== key) zeroKey(this.masterKey);
    this.masterKey = key;
    this.masterKeySalt = key ? salt : null;
  }

  /**
   * Does the cached master key belong to THIS store's app record?
   *
   * Both halves, and both matter: the record's SALT must be the one the key was
   * derived from (this session's claim about which record it holds a key to),
   * and the key must open that record's check blob (proof it really is that
   * key). The check alone is satisfied by a record whose salt was swapped while
   * its check blob was kept; the salt alone is satisfied by any record carrying
   * that salt. Neither is enough on its own, and together they are one AES-GCM
   * open of 36 bytes plus a string compare, cheap enough to do on every use.
   */
  private async masterKeyBelongsTo(store: LiveWalletsStore): Promise<boolean> {
    if (!this.masterKey || !store.appKey) return false;
    if (store.appKey.salt !== this.masterKeySalt) return false;
    return masterKeyMatchesRecord(store.appKey, this.masterKey);
  }

  /**
   * Set the app password for the FIRST time. Refuses if one already exists
   * (that is changeAppPassword's job) or if the password is empty.
   *
   * MIGRATES NOTHING ITSELF. Per §5 this step is deliberately risk-free: it
   * writes one record holding a salt, KDF params and a check blob, and every
   * existing wallet is still exactly the v1 record it was a moment ago. The
   * store then moves those with no password (migratePasswordlessWallets); one
   * with its own password moves later, as it is opened with it.
   *
   * REFUSES WHEN ANY WALLET IS ALREADY v2, even with no app record present. A v2
   * vault's key is wrapped under the master key of the record that is missing;
   * writing a FRESH record over that state does not adopt those wallets, it
   * declares a new key their wrapped keys were never sealed to, and buries the
   * evidence that they were ever protected by anything else. That state is
   * already damaged when it is reached, and this refusal is what keeps it from
   * being made permanent and silent.
   */
  async setAppPassword(password: string): Promise<boolean> {
    if (!password) return false;
    const since = this.locks;
    // Refuse cheaply first, so a ~300 ms derivation is not paid to be discarded.
    const before = await this.loadStore();
    if (before.appKey) return false;
    if (before.wallets.some((w) => isVaultRecordV2(w.vault))) return false;
    let created: { record: AppKeyRecord; masterKey: Uint8Array };
    try {
      created = await createAppKeyRecord(password);
    } catch {
      return false;
    }
    let written: true | typeof NO_WRITE;
    try {
      written = await this.updateStore((store) => {
        // Re-asked on the store this write is BASED on, not on the one read
        // before the scrypt: another page may have set an app password, or
        // migrated a wallet to v2, in that window. Both refusals mean the same
        // thing here as above, and both leave every wallet exactly as it is.
        if (store.appKey) return NO_WRITE;
        if (store.wallets.some((w) => isVaultRecordV2(w.vault))) return NO_WRITE;
        store.appKey = created.record;
        return true as const;
      });
    } catch (err) {
      if (isStoreWriteFailed(err)) {
        // Nothing was written, so this key is a key to nothing (as below), and
        // the reason is not "some wallet here is already protected", which is
        // what a bare `false` makes the store say.
        zeroKey(created.masterKey);
        throw err;
      }
      written = NO_WRITE;
    }
    if (written === NO_WRITE) {
      // Nothing was written, so this key is a key to nothing.
      zeroKey(created.masterKey);
      return false;
    }
    // The user just proved this password, so the session holds its master key:
    // the wallets they open from here migrate without a second prompt. A lock
    // since the press: the record stays written, and no key is held.
    this.setMasterKey(created.masterKey, created.record.salt, since);
    return true;
  }

  /** Derive and hold the master key. False where the password is refused; anything else is thrown. */
  async unlockApp(password: string): Promise<boolean> {
    const since = this.locks;
    const store = await this.loadStore();
    if (!store.appKey) throw new Error(COULD_NOT_OPEN);
    try {
      this.setMasterKey(await deriveMasterKey(store.appKey, password), store.appKey.salt, since);
      if (since !== this.locks) return false;
      this.fillSeedIds();
      return true;
    } catch (err) {
      if (err instanceof PasswordRefused) return false;
      throw err;
    }
  }

  /** Verify the app password WITHOUT changing session state. False if unset. */
  async verifyAppPassword(password: string): Promise<boolean> {
    const store = await this.loadStore();
    if (!store.appKey) return false;
    return verifyAppPassword(store.appKey, password);
  }

  /**
   * Change the app password: re-wrap every v2 wallet key under a new master key
   * and write ONCE.
   *
   * The seed ciphertexts are never touched (rewrapVaultV2 copies them across),
   * and each new wrap is verified with the NEW master key before it is used, so
   * a change cannot leave a wallet unopenable. Wallets still on v1 are left
   * exactly alone: they have their own passwords and migrate later, under the
   * new app password, the same lazy way.
   *
   * On success the master key is DROPPED and the wallet locks (§5): a changed
   * password ends the session it was changed from.
   *
   * FAILURE IS NOT ONE THING. It used to be reported as a bare `false`, which
   * the store rendered as "Incorrect current password." for every cause. A
   * wallet whose wrapped key cannot be re-wrapped (a corrupted or truncated
   * `wrappedKey`) then aborted the change and told the user the password they
   * had just typed correctly was wrong: they retype it forever, the app password
   * can never be changed again, and nothing anywhere names the wallet that is
   * actually broken. The reason is now returned, with the wallet's name where
   * there is one to name.
   */
  async changeAppPassword(
    oldPassword: string,
    newPassword: string,
  ): Promise<AppPasswordChangeResult> {
    if (!newPassword) return { ok: false, reason: 'empty-password' };
    const before = await this.loadStore();
    if (!before.appKey) return { ok: false, reason: 'no-app-password' };
    const fromSalt = before.appKey.salt;
    let oldMaster: Uint8Array;
    try {
      oldMaster = await deriveMasterKey(before.appKey, oldPassword); // throws when wrong
    } catch {
      return { ok: false, reason: 'wrong-password' };
    }
    let created: { record: AppKeyRecord; masterKey: Uint8Array } | null = null;
    let changed = false;
    try {
      // TWO SHAPES, AND THE v2 ONE IS THE CHEAP CASE (the app-password design notes
      // §13.3). A v2 record's master key is random and the password only WRAPS
      // it, so changing the password re-wraps 32 bytes: no vault record is read
      // and none is written, which removes the only operation in this file that
      // could ever damage a seed. It also carries the recovery block across
      // unchanged, which is what makes a recovery code survive a password
      // change at all.
      //
      // A v1 record still works the way it always did: a NEW master key derived
      // from the new password, and every v2 wallet key re-wrapped under it in
      // the same write. That path also promotes the record to v2, so a wallet
      // pays this cost at most once more.
      let newRecord: AppKeyRecord;
      let newMaster: Uint8Array;
      if (isAppKeyRecordV2(before.appKey)) {
        newRecord = await rewrapAppKeyRecord(before.appKey, oldMaster, newPassword);
        newMaster = oldMaster; // the SAME key: v2 changes its wrapping, not it
      } else {
        created = await createAppKeyRecord(newPassword);
        newMaster = created.masterKey;
        newRecord = created.record;
      }
      // Why the RE-WRAP happens inside the write and not before it: the set of
      // v2 wallets is a property of the store, and this method spends two
      // scrypts away from the one it first read. A wallet another page migrated
      // in that window is v2 under the OLD master key, which is in hand here, so
      // it is re-wrapped like any other; and the write can no longer erase a
      // wallet another page imported, because the object written IS the store as
      // it is now.
      let failure: AppPasswordChangeResult | null = null;
      const done = await this.updateStore(async (store) => {
        failure = null; // this attempt decides for itself
        if (!store.appKey) {
          failure = { ok: false, reason: 'no-app-password' };
          return NO_WRITE;
        }
        // The record this change is FROM must still be the record on disk.
        // Another page changing the app password in the window means the
        // password just proved is no longer the current one, and re-wrapping
        // that page's keys under this one's new key would make them unopenable.
        if (
          store.appKey.salt !== fromSalt ||
          !(await masterKeyMatchesRecord(store.appKey, oldMaster))
        ) {
          failure = { ok: false, reason: 'wrong-password' };
          return NO_WRITE;
        }
        // Nothing is ASSIGNED until every re-wrap exists and has verified itself.
        // On a v2 record newMaster IS oldMaster, so there is nothing to re-wrap
        // and this loop is skipped entirely: the wallets are already sealed to
        // the key that is staying.
        const rebuilt: Array<{ entry: WalletEntry; vault: VaultRecordV2 }> = [];
        for (const w of newMaster === oldMaster ? [] : store.wallets) {
          if (!isVaultRecordV2(w.vault)) continue; // v1 wallets are not ours to touch
          try {
            rebuilt.push({ entry: w, vault: await rewrapVaultV2(w.vault, oldMaster, newMaster) });
          } catch {
            // The current password IS right (it opened the record above), so this
            // is this wallet's record being unreadable. Refusing the whole change
            // is still correct (a half-changed store is wallets nobody can open),
            // but the user must be told WHICH wallet, not that they mistyped.
            failure = { ok: false, reason: 'wallet-unreadable', wallet: w.name };
            return NO_WRITE;
          }
        }
        for (const r of rebuilt) r.entry.vault = r.vault;
        store.appKey = newRecord; // ONE write: record + every re-wrapped key
        return true as const;
      });
      if (done === NO_WRITE) return failure ?? { ok: false, reason: 'write-failed' };
      changed = true;
      return { ok: true };
    } catch {
      return { ok: false, reason: 'write-failed' };
    } finally {
      zeroKey(oldMaster);
      if (created) zeroKey(created.masterKey);
      // §5: on a SUCCESSFUL change any cached master key is dropped, so the
      // wallet locks. A failed change (a mistyped current password, a write that
      // did not happen) changed nothing, so it must not lock the user out of a
      // session that is still perfectly valid under the password they still have.
      if (changed) this.lockApp();
    }
  }

  /** Lock the APP: zero the master key, then lock the wallet secret as usual.
   *  This is the user-facing "lock", and the only thing that drops the master
   *  key. A wallet switch uses lock(), which deliberately keeps it. */
  lockApp(): void {
    this.locks++;
    this.setMasterKey(null, null, this.locks);
    this.lock();
  }

  // --- recovery: a code, and a backup file (the app-password design notes §13) -
  //
  // Two answers to one question the wallet could not answer before: what
  // happens when the app password is forgotten. The code answers "I forgot my
  // password"; the file answers "my computer is gone". Neither involves a
  // server, because there is no server that could hold anything (§13.1).

  /** Is a recovery code set on this device? */
  async hasRecoveryCode(): Promise<boolean> {
    const store = await this.loadStore();
    return recordHasRecovery(store.appKey);
  }

  /** When the current recovery code was made (epoch ms), or null if none. */
  async recoveryCodeCreatedAt(): Promise<number | null> {
    const store = await this.loadStore();
    const rec = store.appKey;
    return isAppKeyRecordV2(rec) && rec.recovery ? rec.recovery.createdAt : null;
  }

  /**
   * Make a recovery code, replacing any existing one, and return it ONCE.
   *
   * The returned string is the only copy that will ever exist. Nothing stores
   * it; the record keeps a wrap that only the code opens.
   *
   * TWO PATHS, ONE WRITE. On a v2 record this attaches a second wrap of the
   * master key already in use, and touches no wallet at all. On a v1 record it
   * performs the §13.4 upgrade: a FRESH random master key, every v2 wallet key
   * re-wrapped under it, and the new record, all in one atomic write. The
   * upgrade deliberately does not keep the old key bytes (they are
   * scrypt(the original password), and keeping them would mean a later password
   * change no longer put the old password out of reach).
   *
   * Every scrypt happens BEFORE the write, like changeAppPassword: the mutator
   * does compare-and-swap checks and AES re-wraps only, so the window another
   * page can conflict in stays as small as the existing code makes it.
   */
  async createRecoveryCode(appPassword: string): Promise<RecoveryCodeResult> {
    const since = this.locks;
    const before = await this.loadStore();
    if (!before.appKey) return { ok: false, reason: 'no-app-password' };
    const fromSalt = before.appKey.salt;
    let oldMaster: Uint8Array;
    try {
      oldMaster = await deriveMasterKey(before.appKey, appPassword);
    } catch {
      return { ok: false, reason: 'wrong-password' };
    }
    const code = generateRecoveryCode();
    const now = Date.now();
    let upgraded: { record: AppKeyRecordV2; master: Uint8Array } | null = null;
    let block: AppRecoveryBlock | null = null;
    try {
      if (isAppKeyRecordV2(before.appKey)) {
        block = await sealRecoveryBlock(oldMaster, code, now);
      } else {
        const master = generateMasterKey();
        try {
          const record = await createAppKeyRecordForMaster(master, appPassword);
          upgraded = {
            record: { ...record, recovery: await sealRecoveryBlock(master, code, now) },
            master,
          };
        } catch (err) {
          zeroKey(master);
          throw err;
        }
      }
      let failure: RecoveryCodeResult | null = null;
      const done = await this.updateStore(async (store) => {
        failure = null; // this attempt decides for itself
        if (!store.appKey) {
          failure = { ok: false, reason: 'no-app-password' };
          return NO_WRITE;
        }
        // The record this is based on must still be the record on disk: another
        // page changing the app password in the window means the key in hand is
        // no longer the one the wallets are wrapped to.
        if (
          store.appKey.salt !== fromSalt ||
          !(await masterKeyMatchesRecord(store.appKey, oldMaster))
        ) {
          failure = { ok: false, reason: 'wrong-password' };
          return NO_WRITE;
        }
        if (upgraded) {
          // Nothing is ASSIGNED until every re-wrap exists and has verified
          // itself, exactly as in changeAppPassword. A half-upgraded store is
          // wallets nobody can open.
          const rebuilt: Array<{ entry: WalletEntry; vault: VaultRecordV2 }> = [];
          for (const w of store.wallets) {
            if (!isVaultRecordV2(w.vault)) continue; // v1 wallets are not ours to touch
            try {
              rebuilt.push({
                entry: w,
                vault: await rewrapVaultV2(w.vault, oldMaster, upgraded.master),
              });
            } catch {
              failure = { ok: false, reason: 'wallet-unreadable', wallet: w.name };
              return NO_WRITE;
            }
          }
          for (const r of rebuilt) r.entry.vault = r.vault;
          store.appKey = upgraded.record;
        } else if (block) {
          // v2 already: the master key is unchanged, so this is one extra wrap
          // of it and not a single wallet is rewritten.
          store.appKey = { ...(store.appKey as AppKeyRecordV2), recovery: block };
        }
        return true as const;
      });
      if (done === NO_WRITE) return failure ?? { ok: false, reason: 'write-failed' };
      if (upgraded) {
        // The store now speaks the NEW master key, so this session must too, or
        // its next migration would wrap a seed under a key nothing derives.
        this.setMasterKey(upgraded.master, upgraded.record.salt, since);
        upgraded = null; // handed to the session; not ours to zero any more
      }
      return { ok: true, code };
    } catch (err) {
      if (isStoreWriteFailed(err)) return { ok: false, reason: 'write-failed' };
      return { ok: false, reason: 'write-failed' };
    } finally {
      zeroKey(oldMaster);
      if (upgraded) zeroKey(upgraded.master);
    }
  }

  /** Drop the recovery code. The old code stops opening anything once this is
   *  written. Requires the app password: removing a way back in is exactly as
   *  sensitive as adding one. */
  async removeRecoveryCode(appPassword: string): Promise<boolean> {
    const before = await this.loadStore();
    if (!isAppKeyRecordV2(before.appKey) || !before.appKey.recovery) return false;
    if (!(await verifyAppPassword(before.appKey, appPassword))) return false;
    const fromSalt = before.appKey.salt;
    try {
      const done = await this.updateStore((store) => {
        if (!isAppKeyRecordV2(store.appKey) || !store.appKey.recovery) return NO_WRITE;
        if (store.appKey.salt !== fromSalt) return NO_WRITE;
        store.appKey = withoutRecoveryCode(store.appKey);
        return true as const;
      });
      return done !== NO_WRITE;
    } catch {
      return false;
    }
  }

  /**
   * Open the app with the RECOVERY CODE instead of the password, and set a new
   * password in the same act.
   *
   * There is no "unlock with the code and carry on": the code exists because
   * the password is gone, so leaving without a working password would strand
   * the user again at the next launch. On success the session holds the master
   * key and the app is unlocked, exactly as after a correct password.
   *
   * NO VAULT IS TOUCHED. The master key is unchanged (that is the point of
   * §13.3); only its password wrap is replaced. The recovery code keeps working
   * afterwards, and Settings is where it can be replaced or removed.
   */
  async unlockWithRecoveryCode(code: string, newPassword: string): Promise<RecoveryUnlockResult> {
    if (!newPassword) return { ok: false, reason: 'empty-password' };
    const since = this.locks;
    const before = await this.loadStore();
    if (!before.appKey) return { ok: false, reason: 'no-app-password' };
    if (!recordHasRecovery(before.appKey)) return { ok: false, reason: 'no-recovery-code' };
    // Reject a string that cannot be a code before spending a scrypt on it.
    if (!normalizeRecoveryCode(code)) return { ok: false, reason: 'wrong-code' };
    const fromSalt = before.appKey.salt;
    let master: Uint8Array;
    try {
      master = await deriveMasterKeyFromRecovery(before.appKey, code);
    } catch {
      return { ok: false, reason: 'wrong-code' };
    }
    let next: AppKeyRecordV2;
    try {
      next = await rewrapAppKeyRecord(before.appKey as AppKeyRecordV2, master, newPassword);
    } catch {
      zeroKey(master);
      return { ok: false, reason: 'write-failed' };
    }
    try {
      const done = await this.updateStore(async (store) => {
        if (!store.appKey) return NO_WRITE;
        if (
          store.appKey.salt !== fromSalt ||
          !(await masterKeyMatchesRecord(store.appKey, master))
        ) {
          return NO_WRITE;
        }
        store.appKey = next;
        return true as const;
      });
      if (done === NO_WRITE) {
        zeroKey(master);
        return { ok: false, reason: 'write-failed' };
      }
    } catch {
      zeroKey(master);
      return { ok: false, reason: 'write-failed' };
    }
    this.setMasterKey(master, next.salt, since);
    if (since === this.locks) this.fillSeedIds();
    return { ok: true };
  }

  /**
   * The whole store, encrypted under a password of the FILE's own, as text to
   * save (§13.7). Never the app password: the file exists so that a forgotten
   * app password is survivable, and encrypting it with the forgotten thing
   * would make it useless in exactly that case.
   */
  async exportBackup(filePassword: string): Promise<{ text: string; fileName: string; oldVersionMissed: boolean }> {
    if (!filePassword) throw new Error('A backup password cannot be empty.');
    // What a restore has not put back yet is put back first: the file holds
    // the records from under their own keys, never a restore's leftovers.
    await this.finishRestore();
    const store = await this.loadStore();
    if (store.wallets.length > MAX_RESTORED_WALLETS) {
      throw new Error(
        `There are ${store.wallets.length} wallets here. A backup file holds ${MAX_RESTORED_WALLETS} at most, so no file was saved.`,
      );
    }
    const now = new Date();
    const records = await readRecords(this.storage);
    // The old version's copies too, whether or not a list was ever made of them.
    const oldVersionMissed = await addOwnCopies(records);
    return {
      text: await createBackup(store, filePassword, now, records),
      fileName: backupFileName(now),
      oldVersionMissed,
    };
  }

  /**
   * Open a backup file and describe what restoring it would do. WRITES NOTHING.
   *
   * The decoded store is held here, not handed to the UI: for a `passwordless`
   * wallet the vault is a seed under an empty passphrase, and that belongs in
   * the service that already holds such things rather than in React state.
   */
  async readBackupFile(
    text: string,
    filePassword: string,
  ): Promise<
    | { ok: true; preview: BackupPreview }
    | { ok: false; reason: 'not-a-backup' | 'wrong-password' | 'malformed'; message?: string }
  > {
    let opened: { store: LiveWalletsStore; createdAt: string; records?: unknown };
    try {
      opened = await readBackup<LiveWalletsStore>(text, filePassword);
    } catch (err) {
      if (err instanceof WrongBackupPasswordError) return { ok: false, reason: 'wrong-password' };
      if (err instanceof NotABackupFileError) {
        return { ok: false, reason: 'not-a-backup', message: err.message };
      }
      return { ok: false, reason: 'not-a-backup' };
    }
    const restored = opened.store;
    if (!validateRestoredStore(restored)) return { ok: false, reason: 'malformed' };
    const current = await this.loadStore();
    const notHere = new Set(secretsNotIn(restored.wallets, current.wallets));
    const records = recordsOf(opened.records);
    // What is here as a backup of this phone would hold it, against what an Add would put back (applyRestore).
    const mine = await readRecords(this.storage);
    await addOwnCopies(mine);
    const added = restored.appKey ? records : unprovenRecords(records);
    const preview: BackupPreview = {
      createdAt: opened.createdAt,
      wallets: restored.wallets.map((w) => this.summaryOf(w, null)),
      // What a REPLACE destroys, named so the confirmation can name it.
      losing: secretsNotIn(current.wallets, restored.wallets).map((w) => this.summaryOf(w, null)),
      gaining: entriesNotIn(restored.wallets, current.wallets).map((w) => this.summaryOf(w, null)),
      alreadyHere: restored.wallets.filter((w) => !notHere.has(w)).map((w) => w.id),
      canMerge: sameAppKeyLineage(current.appKey, restored.appKey),
      bringsMore: hasMoreAddresses(current.wallets, restored.wallets) || (await recordsAddTo(mine, added)),
      deviceEmpty: current.wallets.length === 0,
      hasAppPassword: !!restored.appKey,
      hasRecoveryCode: recordHasRecovery(restored.appKey),
      records: opened.records === undefined ? 'before' : Object.keys(records).length > 0 ? 'some' : 'none',
      ...(records[BROUGHT_COPIES] ? { oldVersion: true } : {}),
    };
    this.pendingRestore = { store: restored, preview, records };
    return { ok: true, preview };
  }

  /** The preview of the backup waiting to be applied, if any. */
  pendingRestorePreview(): BackupPreview | null {
    return this.pendingRestore?.preview ?? null;
  }

  /** Drop a decoded backup without applying it. */
  cancelRestore(): void {
    this.pendingRestore = null;
  }

  /**
   * Apply the backup read by readBackupFile().
   *
   * 'replace' writes the file's wallets AND its app-key record over what is
   * here, in one atomic write, because those two belong together: a v2 wallet
   * is wrapped under the master key of the record it came with, and separating
   * them produces wallets that open with nothing. It then locks, since no key
   * this session holds governs the store any more.
   *
   * 'merge' adds only the wallets this device does not have, and is refused
   * unless the file's record IS this device's record (§13.8). It is not a
   * "safer replace": it is a different, narrower thing that is only meaningful
   * when both sides share a master key.
   *
   * With `key` (what the file's wallets open with, restoreKey.ts) a replace is
   * written only once the key is proved, and ends OPEN under it, not locked: a
   * wrong one leaves the device as it was and the file still held.
   *
   * Either way the file's records (backupRecords.ts) go with the wallets, in
   * the same write, and are put back among this device's own after it. A merge
   * with no wallet to add still puts them back.
   */
  async applyRestore(mode: 'replace' | 'merge', key?: RestoreKey): Promise<BackupRestoreResult> {
    const pending = this.pendingRestore;
    if (!pending) return { ok: false, reason: 'no-pending' };
    if (mode === 'merge' && !pending.preview.canMerge) return { ok: false, reason: 'merge-unsafe' };
    const since = this.locks;
    const fileKey = pending.store.appKey;
    const opened = mode === 'replace' && key && fileKey ? await openRestoreKey(fileKey, key) : null;
    if (opened && !opened.ok) return opened;
    let written: number | typeof NO_WRITE;
    // A replace drops every wallet the file does not carry. The Monero ones
    // among them leave a scan cache behind (IndexedDB, keyed by wallet id):
    // their ids are collected inside the write, on the store the write is
    // based on, and the rows go once the replace is on disk.
    const droppedMonero: string[] = [];
    // Same for the Zcash history caches and the Bittensor local send
    // histories (chrome.storage.local, keyed by wallet id).
    const droppedZcash: string[] = [];
    const droppedSubstrate: string[] = [];
    const droppedNeb: string[] = [];
    // Added to the wallets here, a file is the person's own only where it carries an app password record:
    // canMerge says it is this phone's. With none on either side anybody's file is added.
    const brought = mode === 'merge' && !fileKey ? unprovenRecords(pending.records) : pending.records;
    const records = Object.keys(brought).length > 0 ? brought : null;
    try {
      // One restore's records at a time: what an earlier one left is put back
      // before this one's take their place.
      await this.finishRestore();
      written = await this.updateStore((store) => {
        if (mode === 'merge') {
          const added = entriesNotIn(pending.store.wallets, store.wallets);
          if (added.length === 0 && !records && !hasMoreAddresses(store.wallets, pending.store.wallets)) return NO_WRITE;
          store.wallets = [...withAddressesOf(store.wallets, pending.store.wallets), ...added.map(owingScan)];
          if (records) store.restoring = records;
          return added.length;
        }
        const kept = new Set(pending.store.wallets.map((w) => w.id));
        droppedMonero.length = 0;
        droppedZcash.length = 0;
        droppedSubstrate.length = 0;
        droppedNeb.length = 0;
        for (const w of store.wallets) {
          if (kept.has(w.id)) continue;
          const family = w.family ?? 'utxo';
          if (family === 'monero') droppedMonero.push(w.id);
          else if (family === 'zcash') droppedZcash.push(w.id);
          else if (family === 'substrate') droppedSubstrate.push(w.id);
          else if (family === 'neb') droppedNeb.push(w.id);
        }
        store.wallets = pending.store.wallets.map(owingScan);
        store.activeId = pending.store.activeId || (pending.store.wallets[0]?.id ?? '');
        if (fileKey) store.appKey = opened?.record ?? fileKey;
        else delete store.appKey;
        if (records) store.restoring = records;
        return store.wallets.length;
      });
    } catch {
      zeroKey(opened?.master);
      return { ok: false, reason: 'write-failed' };
    }
    this.pendingRestore = null;
    // The wallets are written and their records with them. Cut short here, or
    // failing here, they are put back at the next start.
    await this.finishRestore().catch(() => undefined);
    if (mode === 'replace') {
      // Everything this session knew is about a store that is gone: the wallet
      // it was on may not exist, and the master key it holds is a key to a
      // record that has been replaced.
      // Asked before this method's own lock below, which is no lock of the user's.
      const locked = since !== this.locks;
      this.activeId = null;
      this.lockApp();
      if (opened && !locked) {
        // `since + 1`: the lock just above is this restore's own, and counted like any other.
        this.setMasterKey(opened.master, opened.record.salt, since + 1);
        this.fillSeedIds();
      } else zeroKey(opened?.master);
      if (droppedMonero.length > 0) {
        try {
          const monero = await loadMoneroModules();
          if (monero) for (const id of droppedMonero) await monero.deleteMoneroCache(id).catch(() => {});
        } catch {
          /* best effort, as in removeWallet */
        }
      }
      for (const id of droppedZcash) {
        await deleteZcashHistory(id, this.storage).catch(() => {});
        await this.storage
          .remove(`zec:sends:${id}`)
          .catch(() => {});
      }
      for (const id of droppedSubstrate) await deleteTaoHistory(id, this.storage).catch(() => {});
      for (const id of droppedNeb) await deleteNebSends(id, this.storage).catch(() => {});
    }
    return { ok: true, wallets: written === NO_WRITE ? 0 : written };
  }

  /**
   * Puts back the records a restore wrote with its wallets (`restoring`), then
   * removes them from the store. Run again it changes nothing, so it is safe
   * at every start and before every backup and restore. Throws when the phone
   * could not write: the records then wait in the store for the next run.
   */
  private async finishRestore(): Promise<void> {
    const records = (await this.loadStore()).restoring;
    if (!records) return;
    await putBackRecords(this.storage, records);
    const done = JSON.stringify(records);
    await this.updateStore((store) => {
      // Another page's restore has written its own since: those are its to finish.
      if (JSON.stringify(store.restoring) !== done) return NO_WRITE;
      delete store.restoring;
      return true;
    });
  }

  /**
   * The cached master key IF it still belongs to `store.appKey`, else null.
   *
   * The single place a cached key is allowed to be believed. Another page can
   * have changed the app password since this one derived its key, and that page
   * wrote a new record with a new salt and a new check blob. A key that no
   * longer opens the current record is not "the master key" any more, it is a
   * key to a record that no longer exists, so it is ZEROED here rather than
   * returned: keeping it is what turns the next migration into a lost seed and
   * the next correct password into a permanent "wrong password".
   *
   * "Belongs to" is both halves of the claim (see masterKeyBelongsTo): the
   * record's salt is the one this key was derived from, AND the key opens that
   * record's own check blob.
   */
  private async cachedMasterKeyFor(store: LiveWalletsStore): Promise<Uint8Array | null> {
    // The caller's own copy, taken before the proof's await: a lock zeroes the held array in place at any
    // await, and a right password would then be told wrong.
    const cached = this.masterKey?.slice();
    if (!cached) return null;
    if (await this.keyStillStands(store)) return cached;
    // Stale (or the record is gone, or its salt is not the one this key came from).
    zeroKey(cached);
    return null;
  }

  /**
   * masterKeyBelongsTo, and a held key that is stale is dropped: this session is app-locked again. `store` may
   * have been read before a lock and a newer unlock that rewrote the record (a recovery code, a new password),
   * so the record of now is asked before anything goes: a key taken since is not the old read's to drop.
   */
  private async keyStillStands(store: LiveWalletsStore): Promise<boolean> {
    if (await this.masterKeyBelongsTo(store)) return true;
    const now = await this.storage.get<LiveWalletsStore>(WALLETS_KEY);
    if (!now || !(await this.masterKeyBelongsTo(now))) this.setMasterKey(null, null, this.locks);
    return false;
  }

  /**
   * The master key for this session, deriving it from `password` when the
   * session does not hold a VALID one.
   *
   * The derivation matters for a FRESH service instance: the dApp approval page
   * builds its own LiveWalletService and only has the password the user typed.
   * For an app-key wallet that password IS the app password, so the same field
   * that used to take a wallet password keeps working with no change there.
   * `since` is `locks` as it was at the door that asks, before its first await:
   * a lock that came after it, at whatever wait, leaves the key unheld.
   *
   * It matters just as much for a STALE one. This used to short-circuit on any
   * cached key and never fall back, so a page whose key had been superseded by
   * another page's password change rejected the CORRECT new app password on
   * every attempt, for the life of the page, with no way back except a lock. The
   * cached key is now validated against the record first, and a key that fails
   * that check is simply not there.
   */
  private async masterKeyFor(store: LiveWalletsStore, password: string, since: number): Promise<Uint8Array> {
    const cached = await this.cachedMasterKeyFor(store);
    if (cached) return cached;
    if (!store.appKey) throw new VaultShut(COULD_NOT_OPEN);
    const key = await deriveMasterKey(store.appKey, password);
    this.setMasterKey(key.slice(), store.appKey.salt, since);
    return key;
  }

  /**
   * Decrypt one entry's vault to its plaintext string, dispatching on the record
   * version. Returns null on a wrong password / missing app key, exactly like
   * every other password-gated read here. NEVER migrates: consent for that is
   * attached to the unlock prompt, so it lives in unlock() alone.
   */
  private async decryptEntrySecret(
    store: LiveWalletsStore,
    entry: WalletEntry,
    password: string,
    since: number,
  ): Promise<string | null> {
    return this.openEntrySecret(store, entry, password, since).catch(() => null);
  }

  /** The same for unlock(), which has to tell a refused password (null) from anything else that kept the
   *  secret shut (thrown: VaultShut where no other try will open it). */
  private async openEntrySecret(
    store: LiveWalletsStore,
    entry: WalletEntry,
    password: string,
    since: number,
  ): Promise<string | null> {
    try {
      const shut = () => {
        throw new VaultShut(COULD_NOT_OPEN);
      };
      if (isVaultRecordV2(entry.vault)) {
        const master = await this.masterKeyFor(store, password, since);
        return await unlockVaultV2String(entry.vault, master).catch(shut).finally(() => zeroKey(master));
      }
      try {
        readVaultRecord(entry.vault);
      } catch {
        shut();
      }
      return await unlockVaultString(entry.vault, entry.passwordless ? NO_PASSWORD : password);
    } catch (err) {
      if (err instanceof PasswordRefused) return null;
      if (err instanceof VaultShut) throw err;
      throw new Error(COULD_NOT_OPEN);
    }
  }

  /**
   * LAZY MIGRATION of one wallet (and its whole seed group) from v1 to v2 —
   * the app-password design notes §4. Called from unlock() ONLY, and only after
   * the secret has already been decrypted with the wallet's OWN password.
   *
   * Never batched, never scheduled, never triggered by anything but a successful
   * unlock.
   *
   * WRITE FORWARD, VERIFY, THEN REPLACE (§4 rule 3), all of it inside ONE
   * updateStore() so every decision is made from the store the write lands on:
   *   1. build the v2 record (fresh wallet key, secret under it, key wrapped
   *      under the master key);
   *   2. decrypt that record BACK with the master key;
   *   3. compare it to the plaintext byte for byte, and abort if it differs;
   *   4. assign to every entry recordsOfOneSecret() answers;
   *   5. write, and the write itself refuses if the store moved (see
   *      writeStore); the v1 record is discarded only as part of it.
   *
   * ANY failure at any step leaves the entry on v1 and is invisible to the user:
   * the wallet is already unlocked and stays unlocked, and it will simply be
   * asked for its own password again next time.
   *
   * TWO GUARDS, both found by an adversarial review, both in the mutator so
   * a retry re-asks them:
   *
   * - THE KEY MUST BELONG TO THE RECORD. `this.masterKey` is a cached claim
   *   (see the field's comment). Wrapping under a superseded key while the same
   *   write discards the v1 record leaves a seed NOTHING can open: not the new
   *   app password (the record does not derive that key), not the old one (the
   *   record is gone), not the wallet's own password (the v1 record is gone).
   *   That is the one failure here that loses money, so the binding is proven
   *   against the store this write is about to be based on, and a mismatch is
   *   not an error but the design's fail-safe: leave the wallet on v1.
   *
   * - THE v1 RECORD MUST STILL BE THE ONE THIS PLAINTEXT CAME OUT OF. `secret`
   *   was decrypted from the vault as it was ~300 ms ago. If another page
   *   re-encrypted it in that window (the user set a new password on this wallet
   *   in the side panel), migrating now would discard the record carrying that
   *   brand-new password and answer a password the user has just replaced. The
   *   state this decided from is gone, so the answer is the same fail-safe.
   */
  private async migrateEntryToAppKey(
    store: LiveWalletsStore,
    entry: WalletEntry,
    secret: string,
    password: string,
  ): Promise<void> {
    if (!this.masterKey) return;
    if (isVaultRecordV2(entry.vault)) return;
    const decrypted = entry.vault as VaultRecord;

    const plaintext = new TextEncoder().encode(secret);
    try {
      const migrated = await this.updateStore(async (fresh) => {
        // The guard on the key, against the store this write will be based on.
        if (!(await this.keyStillStands(fresh))) {
          // Either another page changed the app password under us, or the record
          // is gone, or its salt is not the one this key came from. Either way
          // this key must not wrap anything: stay v1.
          return NO_WRITE;
        }
        if (!this.masterKey) return NO_WRITE;

        const target = fresh.wallets.find((w) => w.id === entry.id);
        if (!target || isVaultRecordV2(target.vault)) return NO_WRITE;
        const v1 = target.vault as VaultRecord;
        if (v1.iv !== decrypted.iv || v1.ciphertext !== decrypted.ciphertext) return NO_WRITE;

        const opensWith = target.passwordless ? NO_PASSWORD : password;
        const members = await recordsOfOneSecret(fresh.wallets, target, opensWith, plaintext);
        if (!members) return NO_WRITE;

        // 1 + 2 + 3, and the guard on the key, against the store this write
        // will be based on (sealUnderProvenKey): another page changed the app
        // password, the record is gone, its salt is not the one this key came
        // from, or this page was locked while the record was being built. Any
        // of them: this key must not wrap anything, stay v1.
        const record = await this.sealUnderProvenKey(fresh, plaintext);
        if (!record) return NO_WRITE;

        // 4.
        for (const m of members) {
          m.vault = { ...record };
          // §6: the seed is protected by the app key now, so `passwordless` (which
          // meant "encrypted with an empty passphrase") stops being true. Its
          // CONVENIENCE half survives as a property of its own.
          if (m.passwordless) {
            m.noSendPassword = true;
            m.passwordless = false;
          }
        }
        return members.map((m) => ({
          id: m.id,
          vault: { ...record },
          passwordless: m.passwordless,
          noSendPassword: m.noSendPassword,
        }));
      });
      if (migrated === NO_WRITE) return;
      // Keep the CALLER's copy in step with what is now on disk, so nothing
      // downstream can write a v1 record back over this.
      for (const m of migrated) {
        const mirror = store.wallets.find((w) => w.id === m.id);
        if (!mirror) continue;
        mirror.vault = m.vault;
        mirror.passwordless = m.passwordless;
        mirror.noSendPassword = m.noSendPassword;
      }
    } catch {
      // Left on v1.
    } finally {
      plaintext.fill(0);
    }
  }

  /**
   * Seal `secret` as a v2 record for a NEW entry, inside an updateStore()
   * mutator, under the master key PROVEN against `fresh` (the store this very
   * write is based on). The new-entry twin of migrateEntryToAppKey's sealing,
   * with the same two guards:
   *
   * - THE KEY MUST BELONG TO THE RECORD, checked here, inside the mutator, so a
   *   retry after another page's write re-asks it. A key superseded by another
   *   page's app-password change would wrap a seed under a key the record no
   *   longer derives; the entry would look created and open for nobody. A
   *   mismatch drops the stale key (as cachedMasterKeyFor does) and THROWS, so
   *   the write is abandoned and nothing is created.
   * - DECRYPT IT BACK BEFORE IT IS WRITTEN, byte for byte, as the migration
   *   does. A record that does not round-trip is never stored.
   *
   * Unlike the migration there is no v1 record to discard: this only ADDS an
   * entry, and touches no existing vault.
   */
  private async sealUnderSessionKey(fresh: LiveWalletsStore, secret: string): Promise<VaultRecordV2> {
    const plaintext = new TextEncoder().encode(secret);
    try {
      const record = await this.sealUnderProvenKey(fresh, plaintext);
      if (!record) throw new Error(SESSION_KEY_UNAVAILABLE);
      return record;
    } finally {
      plaintext.fill(0);
    }
  }

  /**
   * THE ONE PLACE a secret is sealed under the session's master key, for both
   * the lazy migration and a new entry. Called INSIDE an updateStore() mutator
   * with the store that write is based on. Answers the v2 record, or null when
   * it must not be written (the caller writes NOTHING then).
   *
   * THE KEY IS COPIED, synchronously, the moment it is proven. `this.masterKey`
   * is a live array that lockApp() ZEROES IN PLACE (setMasterKey). Holding a
   * reference to it across the awaits below meant that a lock landing mid-seal
   * wrapped the wallet key under 32 zero bytes, the decrypt-back with the same
   * zeroed array "verified" it, and lockApp writes nothing so the CAS could not
   * notice: a record nothing opens (and whose wallet key anyone can unwrap).
   * The copy is immune to that, and zeroed here on every exit.
   *
   * AND IT IS RE-PROVEN AFTER THE AWAITS. A lock during the seal means the
   * user locked: nothing is created (fail closed), even though the copy would
   * have sealed correctly. The copy must also not be all zeros, and must still
   * open `fresh.appKey`'s own check blob.
   */
  private async sealUnderProvenKey(fresh: LiveWalletsStore, plaintext: Uint8Array): Promise<VaultRecordV2 | null> {
    // Stale, gone, or not this record's: nothing is sealed under it.
    if (!(await this.keyStillStands(fresh))) return null;
    const live = this.masterKey;
    if (!live) return null;
    const master = live.slice(); // synchronous: no await between proof and copy
    try {
      if (isAllZero(master)) return null;
      const record = await createVaultV2(plaintext, master);
      // Decrypt it back with the SAME key bytes and compare to the plaintext.
      const roundTrip = await unlockVaultV2(record, master);
      let verified: boolean;
      try {
        verified = bytesEqual(roundTrip, plaintext);
      } finally {
        roundTrip.fill(0);
      }
      if (!verified) return null;
      // Re-proof after the awaits: still unlocked, still a real key, and still
      // the key of the record this write is based on.
      if (this.masterKey === null || isAllZero(master)) return null;
      if (!(await masterKeyMatchesRecord(fresh.appKey, master))) return null;
      if (this.masterKey === null) return null;
      return record;
    } finally {
      master.fill(0);
    }
  }

  /**
   * Move every wallet that opens with NO password onto the app key, now.
   *
   * THE ONE PLACE MIGRATION IS NOT LAZY, and the reason it is allowed to be: a
   * `passwordless` wallet's own password is the EMPTY one, so its plaintext is
   * already in this code's hands with nothing to ask the user for. §4 rule 2's
   * "migration happens only when the plaintext is already in hand" is satisfied
   * exactly as it is on the unlock path; what is absent is only the prompt,
   * because there is no password to prompt for.
   *
   * IT IS NOT A SECOND MIGRATION PATH. Every wallet still goes through
   * migrateEntryToAppKey(), with its key-binding guard, its record-freshness
   * guard, its seed-group rule and its write-forward-verify-then-replace. This
   * only decides WHICH wallets and hands each one its plaintext.
   *
   * IT TOUCHES NOTHING ELSE. A wallet with a password of its own cannot be
   * migrated here and is not looked at: its seed is unreadable without the
   * password the user has not typed, and it keeps its v1 record untouched until
   * it is opened and asks, exactly as before. That is the whole of the mixed
   * install: the unprotected wallets are protected, the protected ones are left
   * alone.
   *
   * `noSendPassword` IS PRESERVED, NOT ENABLED. migrateEntryToAppKey carries the
   * convenience half of `passwordless` across as `noSendPassword` (§6), which is
   * what "this wallet never asked for a password when sending" means after the
   * move. Deliberately NOT routed through setNoSendPassword(), whose enabling
   * direction costs the app password plus an acknowledgement: that gate exists
   * to stop a wallet SILENTLY GAINING the property, and this flow is not giving
   * it to any wallet that did not already have it.
   *
   * RE-READS BETWEEN WALLETS, because each migration writes: a snapshot taken
   * once would go stale, and a seed group migrates together, so one call can
   * move several of these wallets at once. So BOTH ANSWERS ARE READ OFF THE
   * STORE at the end: `migrated` is every wallet that opened with no password and
   * is on the app key now, whichever of them a move was asked for, and `kept`
   * every one asked for that is not. Every failure is the design's
   * fail-safe, "leave it v1": the wallet is still listed, still opens with no
   * password exactly as it did a moment ago, and the transitional prompt will
   * offer to move it the next time it is opened.
   */
  async migratePasswordlessWallets(): Promise<{ migrated: string[]; kept: string[] }> {
    if (!this.masterKey) return { migrated: [], kept: [] };
    const opened = new Set<string>(); // seen opening with no password
    const asked = new Set<string>(); // a move was asked for
    for (;;) {
      const store = await this.loadStore();
      const open = store.wallets.filter((w) => w.passwordless === true && !isVaultRecordV2(w.vault));
      for (const w of open) opened.add(w.id);
      const next = open.find((w) => !asked.has(w.id));
      if (!next) {
        const onAppKey = new Set(store.wallets.filter((w) => isVaultRecordV2(w.vault)).map((w) => w.id));
        return {
          migrated: [...opened].filter((id) => onAppKey.has(id)),
          kept: [...asked].filter((id) => !onAppKey.has(id)),
        };
      }
      asked.add(next.id);
      let secret: string;
      try {
        // Narrowed by the isVaultRecordV2 test in the filter above, which the
        // compiler cannot carry out of it.
        secret = await unlockVaultString(next.vault as VaultRecord, NO_PASSWORD);
      } catch {
        // Its vault is not openable with the empty passphrase after all, so the
        // flag is lying about it. Nothing here can read that seed, and nothing
        // here rewrites it.
        continue;
      }
      await this.migrateEntryToAppKey(store, next, secret, NO_PASSWORD);
    }
  }

  /**
   * Unlock the ACTIVE wallet, loading its secret (seed or private key) into
   * memory.
   *
   * `password` is the wallet's own password for a v1 vault and the APP password
   * for a v2 one (ignored entirely when the session already holds the master
   * key, which is what "no second prompt" means).
   *
   * `opts.migrate === false` opts this unlock out of the lazy migration: the
   * transitional prompt offers the user that choice, and declining must leave
   * the wallet on v1, listed and unlockable, exactly as §4 rule 5 requires.
   */
  async unlock(password: string, opts?: { migrate?: boolean }): Promise<boolean> {
    const since = this.locks;
    const store = await this.loadStore();
    const entry = this.sessionEntry(store);
    if (!entry) throw new Error(COULD_NOT_OPEN);
    const wasV1 = !isVaultRecordV2(entry.vault);
    const secret = await this.openEntrySecret(store, entry, password, since);
    if (secret === null) return false;
    // An EVM wallet needs the engine to derive anything: load it first so a
    // build without it refuses the unlock instead of activating a wallet it
    // cannot address or sign for. Same for a Monero wallet and its engine.
    const evm = (entry.family ?? 'utxo') === 'evm' ? await this.requireEvm() : null;
    const monero = (entry.family ?? 'utxo') === 'monero' ? await this.requireMonero() : null;
    // A lock since the press: nothing of this wallet is taken. Asked again after each await below.
    if (since !== this.locks) return false;
    this.activateEntry(entry);
    let address: string;
    // A Zcash sibling's watch set, when the entry lacks it (a record restored
    // from a backup written by hand, or one this unlock is the first to see).
    let zcashWatch: ReturnType<typeof zcashWatchFields> | undefined;
    if (monero) {
      // The vault holds the BIP39 phrase (a sibling) or the 25 words (an
      // import); either way the Monero keys are what this wallet unlocks to,
      // and the BIP39 seed is deliberately NOT kept (see `moneroKeys`).
      const keys = this.moneroKeysFromSecret(monero, secret);
      this.setActiveMoneroKeys(keys);
      address = monero.primaryAddress(keys);
    } else if ((entry.family ?? 'utxo') === 'zcash') {
      // A Zcash sibling: the vault holds the BIP39 phrase; the transparent keys
      // and their account node are what it unlocks to, and the seed is wiped as
      // soon as they are derived (the Zcash engine design notes §9).
      const { mnemonic, passphrase } = decodeSeedSecret(secret);
      const seed = await mnemonicToSeed(mnemonic, passphrase);
      let keys: ZcashKeys;
      try {
        const counts = entry.zcashCounts;
        // Capped, whatever a restored file says.
        keys = zcashKeysFromSeed(seed, 'main', counts && {
          receive: Math.min(counts.receive, MAX_RECEIVE_ADDRESSES),
          change: Math.min(counts.change, MAX_RECEIVE_ADDRESSES),
        });
      } finally {
        seed.fill(0);
      }
      if (since !== this.locks) {
        zeroZcashKeys(keys);
        return false;
      }
      this.setActiveZcashKeys(keys);
      address = keys.primary.address;
      // An entry from before the floor was raised grows here.
      zcashWatch = zcashWatchFields(keys);
    } else if ((entry.family ?? 'utxo') === 'substrate') {
      // A Bittensor sibling: the mini secret comes from the phrase's ENTROPY
      // (never the seed), so the words are decoded here and dropped.
      const account = this.substrateAccountFromSecret(secret);
      this.setActiveSubstrateAccount(account);
      address = account.address;
    } else if ((entry.family ?? 'utxo') === 'neb') {
      // A NEB sibling (the phrase) or an imported NEB key (64 hex): either way
      // the one Ed25519 account is what it unlocks to; no BIP39 seed is kept.
      const kind = entry.kind === 'pk' ? 'pk' : 'seed';
      const account = await this.nebAccountFromVault(secret, kind);
      // The stored address is public and decides what the read side asks the
      // gateway about. A vault that opens to another address is refused rather
      // than shown under the wrong balance.
      if (entry.address && entry.address !== account.address) {
        zeroNebAccount(account);
        throw new Error('This NEB wallet does not match its saved address.');
      }
      if (since !== this.locks) {
        zeroNebAccount(account);
        return false;
      }
      this.setActiveNebAccount(account, kind);
      address = account.address;
    } else if (entry.kind === 'pk') {
      const { privateKey, compressed } = parsePrivateKey(secret);
      this.setActivePk(privateKey, compressed);
      address = evm
        ? evm.privateKeyToEvmKey(privateKey).address
        : privateKeyToDerived(privateKey, this.net, compressed).address;
    } else {
      // A pre-passphrase vault decodes to itself, so this is a no-op for every
      // wallet that already existed.
      const { mnemonic, passphrase } = decodeSeedSecret(secret);
      const seed = await mnemonicToSeed(mnemonic, passphrase);
      if (since !== this.locks) {
        seed.fill(0);
        return false;
      }
      this.setActiveSeed(seed);
      address = evm
        ? // The entry's OWN index: "Account 2" is address index 1 of these words.
          evm.deriveEvmKey(seed, entry.hdIndex ?? 0).address
        : deriveAddress(seed, this.net, entry.account ?? 0, 0, 0).address;
    }
    // Backfill the cached public address for a migrated wallet (unknown until now).
    let dirty = false;
    if (!entry.address) {
      entry.address = address;
      dirty = true;
    }
    // An EVM seed entry stored before accounts existed learns its group here.
    if (this.ensureSeedGroup(entry)) dirty = true;
    if (zcashWatch && keepZcashWatch(entry, zcashWatch)) dirty = true;
    // An entry stored before `seedId` learns it here, and so does every other
    // entry these words or this key prove by its address.
    const marks = await marksFromUnlock(store.wallets, entry, heldIn(entry, secret), this.derivers());
    entry.seedId ??= marks.get(entry.id);
    if (marks.size > 0) dirty = true;
    if (dirty) {
      // BY WALLET ID onto the store the write is based on, for the same reason
      // the migration below does it: `store` was read before ~300 ms of scrypt,
      // and writing the whole snapshot back would erase a wallet another page
      // imported in that window. This is only a cache backfill, so a failed
      // write is not allowed to fail an unlock that has already succeeded.
      const patch = {
        address: entry.address,
        hdIndex: entry.hdIndex,
        seedGroup: entry.seedGroup,
        zcashWatch,
      };
      try {
        await this.updateStore((fresh) => {
          const target = fresh.wallets.find((w) => w.id === entry.id);
          if (!target) return NO_WRITE;
          let touched = false;
          if (!target.address && patch.address) {
            target.address = patch.address;
            touched = true;
          }
          if (target.hdIndex === undefined && patch.hdIndex !== undefined) {
            target.hdIndex = patch.hdIndex;
            touched = true;
          }
          if (!target.seedGroup && patch.seedGroup) {
            target.seedGroup = patch.seedGroup;
            touched = true;
          }
          if (putSeedIds(fresh.wallets, marks)) touched = true;
          if (patch.zcashWatch && keepZcashWatch(target, patch.zcashWatch)) touched = true;
          // Another page may have backfilled the same fields already: writing
          // then would burn a revision (and a write) for nothing.
          return touched ? true : NO_WRITE;
        });
      } catch {
        // Left for the next unlock to backfill.
      }
    }
    // LAZY MIGRATION, and deliberately the LAST thing this method does: the
    // unlock has already succeeded and already been persisted, so nothing below
    // can fail it. A wallet that does not migrate is simply still a v1 wallet.
    if (wasV1 && this.masterKey && opts?.migrate !== false) {
      await this.migrateEntryToAppKey(store, entry, secret, password);
    }
    // Both writes above re-read the store, and loadStore() points the service at
    // whatever entry that store calls active. Re-assert THIS entry: the secret in
    // memory is its secret, and a chain/family taken from another page's switch
    // would derive and sign on the wrong chain.
    // Unless a lock came meanwhile: the wallet was opened and has been shut, and what is in use now is not ours.
    if (since !== this.locks) return true;
    this.activateEntry(entry);
    if (marks.size > 0) this.onMarks?.();
    this.fillSeedIds();
    return true;
  }

  /** The fill of seed ids under way, or the last one done. */
  private seedIds: Promise<unknown> = Promise.resolve();

  /** How seedId.ts works out the address an entry would have. */
  private derivers() {
    return { net: (n: StoredNetworkId) => this.netFor(this.utxoNetworkOf(n)), evm: () => this.requireEvm() };
  }

  /** The entry on `network` (an EVM target: any EVM account) that these words or this key would make,
   *  marked; null where there is none. "Add" has them in hand and must never make a second one. */
  async openEntryMadeBy(held: Held, network: LiveNetworkId | 'evm'): Promise<string | null> {
    const found = await entryMadeBy((await this.loadStore()).wallets, held, network, this.derivers());
    if (!found) return null;
    await this.markEntry(found.id, found.seedId);
    return found.id;
  }

  /** Writes a seed id that was proven onto the entry, where it lacks one. A store that cannot be written
   *  leaves it to a later unlock: it never stops what asked for it. */
  async markEntry(walletId: string, seedId: string): Promise<void> {
    try {
      await this.updateStore((fresh) => (putSeedIds(fresh.wallets, new Map([[walletId, seedId]])) ? true : NO_WRITE));
    } catch {
      return;
    }
    this.onMarks?.();
  }

  /** Told when seed ids were written onto entries already listed. */
  onMarks: (() => void) | null = null;

  /** The vaults that gave the fill no id in this run of the app (findSeedIds). */
  private readonly seedIdFailed = new Set<string>();

  /** The entries of a phrase or key that still lack a `seedId` get it where they open
   *  with nothing asked (seedId.ts): behind what opened them, not waited for,
   *  in one write. A lock stops it, and it says and throws nothing. One fill at
   *  a time, so none opens an entry another has done. */
  private fillSeedIds(): void {
    const locks = this.locks;
    const stopped = () => this.locks !== locks;
    this.seedIds = this.seedIds
      .then(async () => {
        // Not loadStore(): that points the session at what it reads.
        const store = await this.storage.get<LiveWalletsStore>(WALLETS_KEY);
        if (!store) return;
        const open = async (w: WalletEntry) => {
          const secret = await this.secretWithNothingAsked(store, w);
          return secret === null ? null : seedIdOfHeld(heldIn(w, secret));
        };
        const found = await findSeedIds(store.wallets, open, stopped, this.seedIdFailed);
        if (found.size === 0) return;
        await this.updateStore((fresh) => (putSeedIds(fresh.wallets, found) ? true : NO_WRITE));
        this.onMarks?.();
      })
      .catch(() => undefined);
  }

  /**
   * Give an EVM seed entry the two account fields it may predate, WITHOUT any
   * secret: an entry at index 0 (absent hdIndex means 0) has its group's own
   * index-0 address cached in `entry.address`, which IS the group id. Entries
   * created at index > 0 always carry both from birth, so they are left alone.
   * Returns true when something changed and the store needs saving.
   */
  private ensureSeedGroup(entry: WalletEntry): boolean {
    if ((entry.family ?? 'utxo') !== 'evm' || (entry.kind ?? 'seed') !== 'seed') return false;
    let changed = false;
    if (entry.hdIndex === undefined) {
      entry.hdIndex = 0;
      changed = true;
    }
    if (!entry.seedGroup && entry.hdIndex === 0 && entry.address) {
      entry.seedGroup = entry.address.toLowerCase();
      changed = true;
    }
    return changed;
  }

  /** Change the ACTIVE wallet's vault password. An empty `newPassword` makes the
   *  wallet passwordless; a non-empty one on a passwordless wallet adds a password.
   *
   *  REFUSES for an app-key (v2) wallet: it has no password of its own to change.
   *  Its key is wrapped by the app master key, so changeAppPassword() is the only
   *  thing that can move it, and a per-wallet EXTRA password is §7, not this
   *  release. Refusing (rather than quietly writing a v1 record back over a v2
   *  one) keeps the wallet openable by the app password it is already under.
   *
   *  PINNED TO ONE WALLET ID, AND IT IS THIS PAGE'S. The whole thing (two
   *  scrypts) happens inside the write, so it is re-applied if another page
   *  writes in that window; and a re-application must land on the SAME wallet,
   *  not on whatever the store then calls active. The id being pinned was itself
   *  read out of the shared store once, which pinned the wrong wallet just as
   *  firmly: with the same password on both, the password changed on a wallet
   *  the user was not even looking at. It comes from the session now. */
  async changePassword(oldPassword: string, newPassword: string): Promise<boolean> {
    const targetId = await this.sessionWalletId();
    if (!targetId) return false;
    const newPasswordless = newPassword.length === 0;
    const newPw = newPasswordless ? NO_PASSWORD : newPassword;
    try {
      const done = await this.updateStore(async (store) => {
        const entry = store.wallets.find((w) => w.id === targetId);
        if (!entry) return NO_WRITE;
        if (isVaultRecordV2(entry.vault)) return NO_WRITE;
        const oldPw = entry.passwordless ? NO_PASSWORD : oldPassword;
        const secret = await unlockVault(entry.vault as VaultRecord, oldPw); // throws on a wrong password
        let members: WalletEntry[] | null;
        let rebuilt: VaultRecord;
        try {
          members = await recordsOfOneSecret(store.wallets, entry, oldPw, secret);
          if (!members) return NO_WRITE;
          // ONE new record: one per member would draw a fresh salt and IV each.
          rebuilt = await createVault(secret, newPw);
        } finally {
          secret.fill(0);
        }
        for (const member of members) {
          member.vault = { ...rebuilt };
          member.passwordless = newPasswordless;
        }
        return true as const;
      });
      return done === true;
    } catch (err) {
      // `false` here MEANS "that is not this wallet's current password", because
      // that is the only thing the UI can say about it. A write that never
      // happened is not that, and blaming a password the user typed correctly
      // sends them round a loop retyping it, so it goes back up as itself.
      if (isStoreWriteFailed(err)) throw err;
      return false;
    }
  }

  /**
   * Turn the ACTIVE wallet's "do not ask for a password when sending" off or on
   * (the app-password design notes §6).
   *
   * `noSendPassword` is the CONVENIENCE half of the old `passwordless` flag,
   * kept when a passwordless wallet migrates to the app key. It was set by the
   * migration and had no user-facing surface at all: the "No pw" badge belonged
   * to `passwordless`, which the migration clears, so a wallet that still spends
   * with no password looked exactly like one that asks for it. That is the wrong
   * way round for a flag that decides whether money can leave without proof, so
   * it is now visible and can be turned off.
   *
   * Only meaningful for a v2 wallet: on v1 the same convenience IS
   * `passwordless`, and changePassword() is what moves that.
   *
   * TURNING IT ON COSTS THE APP PASSWORD; TURNING IT OFF IS FREE.
   *
   * Enabling it switches OFF the pre-broadcast password check, which is the last
   * thing standing between a wallet left unlocked on a desk and its funds:
   * afterwards verifyPassword() answers true to anything, on this page and on
   * every other. That is exactly the state a v1 wallet reaches through
   * changePassword(old, ''), and that route has always required the CURRENT
   * password plus an explicit risk acknowledgement. Reaching the same state with
   * neither, on a wallet that may never have been passwordless at all, is a gate
   * the wallet does not have. So the enabling direction re-derives the app
   * password exactly as the send gate itself would.
   *
   * Disabling stays free, and must: it only ever ADDS a check, it is the way out
   * of the state a migration put the wallet in, and asking for a password to make
   * the wallet safer is how a safety switch stops being used.
   */
  async setNoSendPassword(enabled: boolean, password?: string): Promise<boolean> {
    const before = await this.loadStore();
    // This page's wallet, pinned by id and re-found inside the write: the flag
    // decides whether money can leave THIS wallet without proof, so it must not
    // land on whichever wallet the shared store happens to call active.
    const targetId = this.sessionEntry(before)?.id;
    if (!targetId) return false;
    if (enabled) {
      // Proved against the record on disk, and re-derived rather than compared
      // against the master key this session may already hold: this is the same
      // proof verifyPassword() demands before a broadcast, and it is being asked
      // for permission to stop demanding it.
      if (!before.appKey) return false;
      if (typeof password !== 'string' || password.length === 0) return false;
      if (!(await verifyAppPassword(before.appKey, password))) return false;
    }
    try {
      const done = await this.updateStore((store) => {
        const entry = store.wallets.find((w) => w.id === targetId);
        if (!entry) return NO_WRITE;
        if (!isVaultRecordV2(entry.vault)) return NO_WRITE;
        // The app record must still be the one the password above was proved
        // against, or that proof was about a password this store no longer uses.
        if (enabled && (!store.appKey || store.appKey.salt !== before.appKey?.salt)) return NO_WRITE;
        if (enabled) entry.noSendPassword = true;
        else delete entry.noSendPassword;
        return true as const;
      });
      return done === true;
    } catch (err) {
      // Same reason as changePassword: `false` is read as "wrong app password",
      // and a write that did not happen is not that.
      if (isStoreWriteFailed(err)) throw err;
      return false;
    }
  }

  /** Make a seed the active in-memory secret (zeroing any prior key/seed). */
  private setActiveSeed(seed: Uint8Array): void {
    this.pk?.fill(0);
    this.pk = null;
    this.dropMoneroKeys();
    this.dropZcashKeys();
    this.dropSubstrateAccount();
    this.dropNebAccount();
    this.seed = seed;
    this.activeKind = 'seed';
  }

  /** Make a raw private key the active in-memory secret (zeroing any prior seed). */
  private setActivePk(privateKey: Uint8Array, compressed: boolean): void {
    this.seed?.fill(0);
    this.seed = null;
    this.dropMoneroKeys();
    this.dropZcashKeys();
    this.dropSubstrateAccount();
    this.dropNebAccount();
    this.pk = privateKey;
    this.pkCompressed = compressed;
    this.activeKind = 'pk';
  }

  lock(): void {
    this.seed?.fill(0);
    this.seed = null;
    this.pk?.fill(0);
    this.pk = null;
    this.dropMoneroKeys();
    this.dropZcashKeys();
    this.dropSubstrateAccount();
    this.dropNebAccount();
    this.allowBroadcast = false;
  }

  isUnlocked(): boolean {
    return (
      this.seed !== null ||
      this.pk !== null ||
      this.moneroKeys !== null ||
      this.zcashKeys !== null ||
      this.substrateAccount !== null ||
      this.nebAccount !== null
    );
  }

  network(): LiveNetworkId {
    return this.activeNetworkId;
  }

  // --- multi-wallet management --------------------------------------------

  /** List all wallets (metadata only — never any secret). */
  async listWallets(): Promise<WalletSummary[]> {
    const store = await this.loadStore();
    // "active" means the wallet THIS PAGE is on, the same one every other method
    // here acts on, not whichever wallet another window last switched to.
    const activeId = this.activeId ?? store.activeId;
    return store.wallets.map((w) => this.summaryOf(w, activeId));
  }

  /** The active wallet's id, or null if there are no wallets. Synchronous: reads
   *  the cache refreshed by every async store access on this instance. */
  activeWalletId(): string | null {
    return this.activeId;
  }

  /**
   * Point THIS SERVICE at wallet `id` without touching the shared store.
   *
   * The dApp approval page acts on the wallet a site is CONNECTED to, which is
   * not necessarily the one the wallet UI is showing. switchWallet() would
   * persist `activeId` and flip every open window onto that wallet; this only
   * sets the session id, which loadStore() then keeps ("THE PAGE KEEPS ITS OWN
   * WALLET") and activates on the next store access, so the following unlock(),
   * signMessage() or send builds for exactly that wallet. An unknown id is
   * ignored by loadStore() and the session falls back to the store's active
   * wallet, so a caller must check the id exists before relying on this.
   */
  adoptWallet(id: string): void {
    this.activeId = id;
  }

  /**
   * Switch the active wallet. The newly-active wallet starts LOCKED — the seed
   * is cleared and the caller must unlock() with that wallet's own password.
   *
   * ONE EXCEPTION: two accounts of the SAME seed (equal `seedGroup`: EVM, or one
   * UTXO network) are one secret at two derivation paths, held under one password. Locking there would
   * ask the user for a password the session already holds, to unlock the words
   * it already has in memory — so the seed stays and only the derivation index
   * moves. The invariant is unchanged: still exactly one seed in memory, still
   * the active wallet's own.
   */
  async switchWallet(id: string): Promise<void> {
    const since = this.locks;
    const switched = await this.updateStore((store) => {
      const entry = store.wallets.find((w) => w.id === id);
      if (!entry) throw new Error('unknown-wallet');
      const current = this.sessionEntry(store);
      const family = entry.family ?? 'utxo';
      const sameSeed =
        this.activeKind === 'seed' &&
        this.seed !== null &&
        (entry.kind ?? 'seed') === 'seed' &&
        !!entry.seedGroup &&
        current?.seedGroup === entry.seedGroup &&
        (family === 'evm' ||
          (family === 'utxo' && (current.family ?? 'utxo') === 'utxo' && current.network === entry.network));
      // Switching WALLETS never switches CHAINS (2026-08-19: the wallet must
      // not change the network by itself): when both sides are EVM and the
      // session is on an EVM chain, the target account adopts the chain the user
      // is LOOKING AT, not the one it last remembered. Chain changes stay the
      // chain switcher's job alone.
      if (
        this.activeFamily === 'evm' &&
        (entry.family ?? 'utxo') === 'evm' &&
        this.activeEvmChainKey &&
        entry.evmChainKey !== this.activeEvmChainKey
      ) {
        entry.evmChainKey = this.activeEvmChainKey;
      }
      store.activeId = id;
      return { entry: { ...entry }, sameSeed };
    });
    // A lock since the pick: it is written, and what is in use is left as it is.
    if (switched === NO_WRITE || since !== this.locks) return;
    if (switched.sameSeed) {
      // The broadcast gate is armed per send, for the account that armed it.
      this.allowBroadcast = false;
    } else {
      this.lock();
    }
    this.activateEntry(switched.entry);
    this.activeKind = switched.entry.kind ?? 'seed';
  }

  /** Rename a wallet (empty/whitespace names are ignored, keeping the old name).
   *  A wallet of the same words or key on another network that is named from the
   *  old name (siblingName) is renamed with it, in the same write. */
  async renameWallet(id: string, name: string): Promise<void> {
    await this.updateStore((store) => {
      const entry = store.wallets.find((w) => w.id === id);
      if (!entry) throw new Error('unknown-wallet');
      const next = name.trim();
      if (!next) return;
      const of = this.summaryOf(entry);
      for (const w of store.wallets) {
        const chain = siblingChain(w);
        if (w.name === siblingName(entry.name, chain) && sameSeed(of, this.summaryOf(w))) w.name = siblingName(next, chain);
      }
      entry.name = next;
    });
  }

  /** Remove a wallet. If it was the one THIS PAGE is on, clear the in-memory
   *  seed and move this page to whatever wallet is left (none, if none is).
   *
   *  TWO SEPARATE QUESTIONS, deliberately answered separately: whether the STORE
   *  has to repoint its shared `activeId` (it does if the removed wallet is the
   *  one it names), and whether THIS PAGE has to drop the secret it is holding
   *  (it does if the removed wallet is the one this page is on). They are the
   *  same wallet on any single-window install and can differ with two windows
   *  open, where taking the second answer from the first would either lock a
   *  page out of a wallet that is still there or leave it holding the seed of
   *  one that is gone.
   *
   *  REMOVING THE LAST WALLET ALSO REMOVES THE APP-PASSWORD RECORD. An app
   *  password is a password FOR wallets; with no wallet left there is nothing
   *  for it to open, and keeping it gated the next wallet the user onboarded
   *  behind a password that wallet had never had anything to do with, with no
   *  reset and no bypass. The record can only be dropped safely at exactly this
   *  moment, when no v2 vault is left for it to be the key to. */
  async removeWallet(id: string): Promise<void> {
    // Is this page's own wallet the one going? Asked of the session, before the
    // write, so another window's switch cannot decide whether this page keeps a
    // secret in memory.
    const wasOurs = (await this.sessionWalletId()) === id;
    // The store decides; the SESSION is only changed once the removal is on
    // disk, so a write that had to be re-applied cannot leave this page locked
    // out of a wallet that is still there.
    const removed = await this.updateStore((store) => {
      const idx = store.wallets.findIndex((w) => w.id === id);
      if (idx === -1) return NO_WRITE;
      const wasStoreActive = store.activeId === id;
      const family = store.wallets[idx].family ?? 'utxo';
      const wasMonero = family === 'monero';
      const wasZcash = family === 'zcash';
      const wasSubstrate = family === 'substrate';
      const wasNeb = family === 'neb';
      store.wallets.splice(idx, 1);
      if (wasStoreActive) store.activeId = store.wallets.length > 0 ? store.wallets[0].id : '';
      const droppedAppKey = store.wallets.length === 0 && !!store.appKey;
      if (droppedAppKey) delete store.appKey;
      // Where THIS page goes next, and only if its own wallet is the one being
      // removed: the store's active wallet, exactly the wallet loadStore() would
      // adopt for a page whose own is gone.
      const promoted = wasOurs
        ? (store.wallets.find((w) => w.id === store.activeId) ?? store.wallets[0])
        : undefined;
      return { droppedAppKey, promoted: promoted ? { ...promoted } : null, wasMonero, wasZcash, wasSubstrate, wasNeb };
    });
    if (removed === NO_WRITE) return;
    if (wasOurs) {
      this.lock();
      if (removed.promoted) this.activateEntry(removed.promoted);
      else this.activeId = null; // nothing left to be on
    }
    // The record is gone, so the key derived from it is a key to nothing.
    if (removed.droppedAppKey) this.setMasterKey(null, null, this.locks);
    // A Monero wallet's scan cache (IndexedDB, the Monero engine design notes
    // §6.5) is its whole receive and spend history: it goes with the wallet.
    // Best effort, after the removal is on disk; a cache that could not be
    // deleted is unreadable without the keys anyway.
    if (removed.wasMonero) {
      try {
        const monero = await loadMoneroModules();
        if (monero) await monero.deleteMoneroCache(id);
      } catch {
        /* see above */
      }
    }
    // A Zcash wallet's history cache (`zec:history:<id>`, public chain data,
    // the Zcash engine design notes §9) and its local send records go with
    // it; so does a Bittensor wallet's local send history (`taoHistory:<id>`).
    // Best effort, same as the Monero cache above.
    if (removed.wasZcash) {
      await deleteZcashHistory(id, this.storage).catch(() => {});
      await this.storage
        .remove(`zec:sends:${id}`)
        .catch(() => {});
    }
    if (removed.wasSubstrate) await deleteTaoHistory(id, this.storage).catch(() => {});
    // A NEB wallet's local send log (`neb:sends:<id>`, public data).
    if (removed.wasNeb) await deleteNebSends(id, this.storage).catch(() => {});
  }

  // --- reveal secrets (password-gated) ------------------------------------

  /** Verify `password` against the ACTIVE wallet and return its recovery phrase,
   *  or null on a wrong password. Returns null for a pk-wallet (which has NO
   *  recovery phrase — only a private key). Does not alter session state. */
  async revealMnemonic(password: string, since = this.locks): Promise<string | null> {
    // A Monero entry's recovery view is its 25 words plus the restore height
    // (revealSecret), never the BIP39 phrase a sibling was derived from: that
    // phrase is revealed on the entry it belongs to (the Monero engine design
    // notes §9).
    if (this.activeFamily === 'monero') return null;
    const secret = await this.revealSeedSecret(password, since);
    // The WORDS only: a caller showing this to the user must never be handed the
    // envelope, and the passphrase is revealed separately and deliberately.
    return secret ? secret.mnemonic : null;
  }

  /**
   * Verify `password`, then return the ACTIVE seed wallet's mnemonic AND its
   * BIP39 passphrase. Used where the secret is re-imported rather than displayed
   * (enableChain deriving the same wallet on another chain): dropping the
   * passphrase there would silently produce a DIFFERENT wallet at a different
   * address, which is the whole trap this pair exists to avoid.
   */
  async revealSeedSecret(
    password: string,
    since = this.locks,
  ): Promise<{ mnemonic: string; passphrase: string } | null> {
    const store = await this.loadStore();
    const entry = this.sessionEntry(store);
    if (!entry) return null;
    if (entry.kind === 'pk') return null; // pk-wallets have no seed phrase
    const raw = await this.revealEntrySecret(store, entry, password, since);
    if (raw === null) return null;
    const decoded = decodeSeedSecret(raw);
    // An imported Monero wallet holds 25 Monero words, not a BIP39 phrase:
    // there is no seed here to derive another chain from, so enableChain must
    // see "nothing", never 25 words it would try to import as BIP39.
    if ((entry.family ?? 'utxo') === 'monero' && isLegacyMoneroSecret(decoded.mnemonic)) return null;
    return decoded;
  }

  /**
   * The plaintext of `entry` for a REVEAL (or any other deliberate
   * re-authentication), as opposed to an unlock.
   *
   * The difference matters: unlock() may ride the master key the session already
   * holds, because the user proved it at the app lock screen. A reveal is the
   * user asking to SEE the secret, and today that always costs a password. If it
   * rode the cached master key, migrating a wallet would silently turn "type
   * your password to show the recovery phrase" into "click to show the recovery
   * phrase" — a regression, on the most sensitive screen in the wallet. So an
   * app-key wallet re-proves the APP password here, every time.
   */
  private async revealEntrySecret(
    store: LiveWalletsStore,
    entry: WalletEntry,
    password: string,
    since: number,
  ): Promise<string | null> {
    if (isVaultRecordV2(entry.vault)) {
      if (!store.appKey) return null;
      if (!(await verifyAppPassword(store.appKey, password))) return null;
    }
    const secret = await this.decryptEntrySecret(store, entry, password, since);
    return this.unlessLocked(since, secret);
  }

  /** Verify `password`, then return the ACTIVE wallet's private key as WIF, or
   *  null on a wrong password. For a pk-wallet the stored secret IS the WIF; for
   *  a seed-wallet the key at m/44'/coin'/0'/0/index is derived. Any secret
   *  decrypted here is local and zeroed; the active in-memory secret is untouched. */
  async revealPrivateKeyWif(password: string, index = 0, since = this.locks): Promise<string | null> {
    const store = await this.loadStore();
    const entry = this.sessionEntry(store);
    if (!entry) return null;
    // A Monero wallet has no WIF and no per-address key: its secret is the 25
    // words revealSecret() answers. A Zcash or Bittensor sibling's one secret
    // is its recovery phrase (revealMnemonic); no per-address key is offered.
    const family = entry.family ?? 'utxo';
    // A NEB wallet's key is not a WIF: revealNebSecret() answers its 64 hex.
    if (family === 'monero' || family === 'zcash' || family === 'substrate' || family === 'neb') return null;
    const secret = await this.revealEntrySecret(store, entry, password, since);
    if (secret === null) return null;
    if (entry.kind === 'pk') return secret; // stored value is already the canonical WIF (or the raw hex key for EVM)
    // decodeSeedSecret: a passphrase wallet's vault holds an envelope, and the
    // key at this path only exists under THAT passphrase (a bare-mnemonic seed
    // would reveal a key for a different, empty wallet).
    const { mnemonic, passphrase } = decodeSeedSecret(secret);
    const seed = await mnemonicToSeed(mnemonic, passphrase);
    try {
      if ((entry.family ?? 'utxo') === 'evm') {
        // An EVM key has no WIF form: it is shown as the 0x hex MetaMask imports.
        // THIS account's index, so "reveal" on Account 2 reveals Account 2's key.
        const evm = await this.requireEvm();
        const key = evm.deriveEvmKey(seed, entry.hdIndex ?? 0);
        try {
          return this.unlessLocked(since, '0x' + bytesToHex(key.privateKey));
        } finally {
          key.privateKey.fill(0);
        }
      }
      return this.unlessLocked(since, deriveAddress(seed, this.netFor(this.utxoNetworkOf(entry.network)), entry.account ?? 0, 0, index).wif);
    } finally {
      seed.fill(0);
    }
  }

  /**
   * The backup of ONE named wallet that opens with NO password: its recovery
   * phrase (a seed wallet) or its private key (an imported-key wallet).
   *
   * IT ADDS NO CAPABILITY, and that is the test it has to pass. A wallet with
   * `passwordless: true` on a v1 record is one whose vault opens under the EMPTY
   * passphrase, so these exact words are already reachable today with nothing
   * typed: switch to that wallet (one click, no password) and open Settings >
   * Show recovery phrase. This reaches the same secret WITHOUT switching, so a
   * page that is showing one wallet does not have to repoint the SHARED active
   * wallet (and every other page with it) to answer "let me write my phrase
   * down first".
   *
   * WHY IT EXISTS AT ALL: the forced setup screen takes no-password access away,
   * so it must offer the backup BEFORE it does, and in a mixed install the
   * wallets losing that access are not necessarily the one this page is on.
   *
   * REFUSES ANYTHING ELSE, with no message and no oracle: not a wallet with a
   * password of its own (its seed is unreadable here, and pretending otherwise
   * would be a promise this code cannot keep), not a v2 wallet (the app password
   * is what opens that one, and revealEntrySecret is where it is proved), not an
   * unknown id.
   *
   * DOES NOT ACTIVATE ANYTHING: no seed enters session memory, no chain moves,
   * and the wallet this page is on is exactly the wallet it was on.
   */
  async revealNoPasswordBackup(
    walletId: string,
  ): Promise<{ kind: WalletKind; secret: string } | null> {
    const since = this.locks;
    const store = await this.loadStore();
    const entry = store.wallets.find((w) => w.id === walletId);
    if (!entry) return null;
    if (entry.passwordless !== true || isVaultRecordV2(entry.vault)) return null;
    let raw: string;
    try {
      raw = await unlockVaultString(entry.vault, NO_PASSWORD);
    } catch {
      return null;
    }
    // A 'pk' wallet has NO recovery phrase: the stored value IS its key (the
    // canonical WIF, or the 0x hex key for an EVM account), which is its backup.
    if ((entry.kind ?? 'seed') === 'pk') return this.unlessLocked(since, { kind: 'pk', secret: raw });
    // The WORDS only, exactly as revealMnemonic hands them over: the envelope a
    // passphrase wallet stores is never shown to a user.
    return this.unlessLocked(since, { kind: 'seed', secret: decodeSeedSecret(raw).mnemonic });
  }

  private requireSeed(): Uint8Array {
    if (!this.seed) throw new Error('Live wallet is locked');
    return this.seed;
  }

  // --- addresses / reads ---------------------------------------------------

  /** Derive the signing key. Seed-wallets derive m/44'/coin'/0'/change/index
   *  (change 0 = receive chain, 1 = the internal change chain of a seed used in
   *  another wallet); `legacy` is the key of the chain's legacyBip44 addresses.
   *  pk-wallets have exactly ONE key so all three are ignored. */
  deriveKey(index = 0, change: 0 | 1 = 0, legacy = false, account = this.activeAccount): DerivedKey {
    if (this.activeFamily === 'evm') {
      // UTXO key material (WIF, P2PKH address) has no meaning for an EVM account.
      throw new Error('deriveKey is a UTXO operation; the active wallet is an EVM account');
    }
    if (this.activeFamily === 'monero') {
      throw new Error('deriveKey is a UTXO operation; the active wallet is a Monero wallet');
    }
    if (this.activeFamily === 'zcash') {
      throw new Error('deriveKey is a UTXO operation; the active wallet is a Zcash wallet');
    }
    if (this.activeFamily === 'substrate') {
      throw new Error('deriveKey is a UTXO operation; the active wallet is a Bittensor wallet');
    }
    if (this.activeFamily === 'neb') {
      throw new Error('deriveKey is a UTXO operation; the active wallet is a NEB wallet');
    }
    if (this.activeKind === 'pk') {
      if (!this.pk) throw new Error('Live wallet is locked');
      return this.notePubkey(privateKeyToDerived(this.pk, this.net, this.pkCompressed));
    }
    return this.notePubkey(deriveAddress(this.requireSeed(), this.net, account, change, index, legacy));
  }

  /** On a chain that pays rewards to a bare pubkey, hand the provider each
   *  derived key's PUBLIC key so balance, history and the address scan also
   *  cover that key's pay-to-pubkey outputs. A no-op everywhere else. */
  private notePubkey(key: DerivedKey): DerivedKey {
    if (this.net.coinbaseToPubkey === true) this.provider.registerPubkey(key.address, key.publicKey);
    return key;
  }

  getAddress(index = 0): string {
    if (this.activeFamily === 'evm') return this.evmAddress();
    // ONE primary address per Monero wallet: subaddresses are the scanner's
    // (monero/scanner.ts) and Receive's business, never a derivation index here.
    if (this.activeFamily === 'monero') return this.moneroModules().primaryAddress(this.requireMoneroKeys());
    // ONE shown address per Zcash wallet (/0/0, also the change address); the
    // others are watched, never offered (the Zcash engine design notes
    // §6.2). One account per Bittensor wallet.
    if (this.activeFamily === 'zcash') return this.requireZcashKeys().primary.address;
    if (this.activeFamily === 'substrate') return this.requireSubstrateAccount().address;
    // ONE address per NEB account; change returns to it.
    if (this.activeFamily === 'neb') return this.requireNebAccount().address;
    return this.deriveKey(index).address;
  }

  // --- EVM account (family 'evm') ------------------------------------------

  activeWalletFamily(): WalletFamily {
    return this.activeFamily;
  }

  /** The chain key the active EVM account is showing, or null for a UTXO wallet. */
  evmChainKey(): string | null {
    return this.activeFamily === 'evm' ? this.activeEvmChainKey : null;
  }

  /** Point the ACTIVE EVM account at another EVM chain (persisted). The address
   *  is the same on every EVM chain, so nothing else changes.
   *
   *  Pinned to this page's own account by id, like every other mutator here.
   *  Nothing is at risk in this one -- the chain key is a view preference, and
   *  the address is identical on every EVM chain -- but it had the same seam,
   *  and one rule for resolving "the active wallet" is the only version of that
   *  rule anybody can check. */
  async setEvmChainKey(key: string): Promise<void> {
    if (this.activeFamily !== 'evm') throw new Error('not-an-evm-wallet');
    const evm = await this.requireEvm();
    if (!evm.isEvmChainKey(key)) throw new Error(`unknown EVM chain: ${key}`);
    const targetId = await this.sessionWalletId();
    if (!targetId) throw new Error('no-active-wallet');
    await this.updateStore((store) => {
      const entry = store.wallets.find((w) => w.id === targetId);
      if (!entry) throw new Error('no-active-wallet');
      entry.evmChainKey = key;
    });
    this.activeEvmChainKey = key;
  }

  // --- Monero (family 'monero', the Monero engine design notes §8/§9) --------

  private requireMoneroKeys(): MoneroKeys {
    if (this.activeFamily !== 'monero' || !this.moneroKeys) throw new Error('Live wallet is locked');
    return this.moneroKeys;
  }

  /** A COPY of the active Monero wallet's keys, for the scanner (openMoneroWallet
   *  takes them at open and keeps no reference). The caller zeroes the copy.
   *  Throws when locked or when the active wallet is not a Monero wallet. */
  moneroKeysOfActive(): MoneroKeys {
    const k = this.requireMoneroKeys();
    return {
      spendSec: new Uint8Array(k.spendSec),
      viewSec: new Uint8Array(k.viewSec),
      spendPub: new Uint8Array(k.spendPub),
      viewPub: new Uint8Array(k.viewPub),
    };
  }

  /**
   * "Add Monero": a SIBLING entry of the ACTIVE, UNLOCKED seed wallet
   * `sourceWalletId`, holding a byte-for-byte COPY of its vault (the same trick
   * addEvmAccount uses, the Monero engine design notes §9). No new secret is
   * stored: the Monero keys are re-derived from the BIP39 phrase at every
   * unlock, and here from the seed already in memory, so nothing is retyped.
   * A source that kept no seed (a Zcash, Bittensor or NEB sibling) has the
   * words read from its copy of the vault, opened with `opts.password`.
   *
   * THE RESTORE HEIGHT (§6.6) depends on whether these keys can already hold
   * funds. Tip minus a small margin is right ONLY for a phrase whose Monero
   * sibling is being made for the first time anywhere: a phrase generated on
   * this install. A phrase the user typed in (restored from another device,
   * or the same BIP39 words already funded in Cake Wallet, which is the whole
   * point of the cake-exodus scheme) can have received Monero at any height
   * since the release, and a sibling started at today's tip would sync to
   * "synced, 0 XMR" with the funds sitting untouched below its range. So:
   * `opts.usedBefore` true starts at MONERO_RELEASE_HEIGHT (no Satori-derived
   * funds can predate it); false starts at tip minus the margin; absent, the
   * entry's own origin decides, and an entry that did not record one (stored
   * before the field existed) is treated as imported. The switcher presets
   * the checkbox the same way and lets the user override it. The node is
   * asked BEFORE anything is written, so an unreachable gateway leaves
   * nothing behind, and a sibling never has to guess its height.
   *
   * The sibling and its source share a `seedGroup` (backfilled onto the source
   * when it has none) so changePassword and the app-key migration move both
   * records in one write. The new entry becomes active AND unlocked (the keys
   * replace the seed in memory), which is the same landing every other "enable
   * this chain" gesture gives.
   *
   * Throws 'locked' when the source is not this page's unlocked wallet,
   * 'wrong-password' when its vault does not open, 'not-a-seed-wallet' for a
   * pk or Monero source, 'already-added' when a Monero entry with this address
   * exists.
   */
  async addMoneroAccount(
    sourceWalletId: string,
    name?: string,
    opts?: { usedBefore?: boolean; restoreHeight?: number; password?: string },
  ): Promise<WalletSummary> {
    const since = this.locks;
    const monero = await this.requireMonero();
    const wanted = opts?.restoreHeight;
    if (wanted !== undefined && !(Number.isSafeInteger(wanted) && wanted >= 0)) throw new Error('bad-restore-height');
    const store = await this.loadStore();
    const source = store.wallets.find((w) => w.id === sourceWalletId);
    if (!source) throw new Error('unknown-wallet');
    if ((source.kind ?? 'seed') !== 'seed' || (source.family ?? 'utxo') === 'monero') {
      throw new Error('not-a-seed-wallet');
    }
    if (this.activeId !== sourceWalletId || this.activeKind !== 'seed' || !this.isUnlocked()) throw new Error('locked');
    const usedBefore = opts?.usedBefore ?? moneroPhraseUsedBefore(source);
    let keys: MoneroKeys;
    let seedId: string | undefined;
    if (this.seed) {
      seedId = seedIdOf(this.seed); // now: a lock during the wait below zeroes the seed
      keys = monero.moneroKeysFromBip39Seed(this.seed);
    } else {
      if (opts?.password === undefined) throw new Error('locked');
      const secret = await this.decryptEntrySecret(store, source, source.passwordless ? '' : opts.password, since);
      if (secret === null) throw new Error('wrong-password');
      seedId = source.seedId ?? (await seedIdOfWords(decodeSeedSecret(secret)));
      keys = this.moneroKeysFromSecret(monero, secret);
    }
    try {
      const address = monero.primaryAddress(keys);
      const nodeSet = 'main';
      const info = await monero.moneroDaemonInfo(gatewayUrl(), GATEWAY_CLIENT_TOKEN, nodeSet);
      // A height from the user's "First used around" date wins (clamped to the
      // tip); otherwise the used-before answer picks the release floor or the tip.
      const restoreHeight = wanted !== undefined
        ? Math.min(wanted, info.height)
        : usedBefore ? monero.MONERO_RELEASE_HEIGHT : monero.restoreHeightForNewWallet(info.height);
      const created = await this.updateStore((fresh) => {
        const src = fresh.wallets.find((w) => w.id === sourceWalletId);
        if (!src) throw new Error('unknown-wallet');
        const there = fresh.wallets.find((w) => (w.family ?? 'utxo') === 'monero' && w.address === address);
        if (there) throw alreadyAdded(there.id, src.seedId ?? seedId);
        // The group id: the source's own, or (a UTXO seed wallet, which never
        // had one) its lowercased primary address, public and deterministic.
        const seedGroup = src.seedGroup ?? (src.address || address).toLowerCase();
        if (!src.seedGroup) src.seedGroup = seedGroup;
        const id = genWalletId(new Set(fresh.wallets.map((w) => w.id)));
        const walletName = name?.trim() || siblingName(src.name, 'Monero');
        const entry: WalletEntry = {
          id,
          name: walletName,
          network: MONERO_NETWORK,
          vault: { ...src.vault },
          createdAt: Date.now(),
          kind: 'seed',
          address,
          passwordless: src.passwordless ?? false,
          // The convenience flag follows the copied vault, as it does for an
          // EVM account: one secret under one password answers "ask before
          // sending?" one way.
          ...(src.noSendPassword ? { noSendPassword: true } : {}),
          family: 'monero',
          restoreHeight,
          moneroNodeSet: nodeSet,
          moneroKeySource: 'phrase',
          seedGroup,
          seedId: src.seedId ?? seedId,
        };
        fresh.wallets.push(entry);
        fresh.activeId = id;
        return entry;
      });
      if (created === NO_WRITE) throw new Error('could not save the wallet');
      // The keys are taken over by the session (zeroed on lock); the BIP39
      // seed of the source goes with setActiveMoneroKeys.
      this.take(since, created, () => this.setActiveMoneroKeys(keys), () => monero.zeroMoneroKeys(keys));
      return this.summaryOf(created);
    } catch (e) {
      if (this.moneroKeys !== keys) monero.zeroMoneroKeys(keys);
      throw e;
    }
  }

  /**
   * Import a Monero wallet from its 25 legacy words (the Monero engine design
   * notes §3, §9): its own entry, its own vault holding the words as the
   * secret (they ARE the spend key, and storing them keeps revealSecret a
   * decrypt rather than a re-encode). `restoreHeight` is the user's creation
   * date or height (§6.6); the words carry no birthday, so it is required.
   *
   * THE VAULT PASSWORD. When this session holds the app master key (an app
   * password is set and the app is open), the vault is written as v2 under
   * that key, exactly where an unlock would migrate it to anyway, sealed
   * inside the write as every other import's is (sealUnderSessionKey): a lock
   * meanwhile writes nothing and throws SESSION_KEY_UNAVAILABLE. Otherwise
   * `password` protects it as a v1 vault, and without one the import is
   * refused: a wallet whose words sit under an empty passphrase is the state
   * the app-password design exists to end, so it is never created here.
   *
   * Prefix-matched words are stored NORMALIZED (the full words), so what the
   * user reveals later is what Monero wallets accept. The new entry becomes
   * active and unlocked. Throws MoneroMnemonicError on bad words and
   * 'already-added' when this wallet's address is already imported, with the
   * `walletName` it stands under.
   */
  async importMoneroWallet(
    words25: string,
    restoreHeight: number,
    name?: string,
    password?: string,
  ): Promise<WalletSummary> {
    const since = this.locks;
    const monero = await this.requireMonero();
    if (!Number.isSafeInteger(restoreHeight) || restoreHeight < 0) {
      throw new Error('Restore height must be a whole number, zero or more.');
    }
    const words = monero.normalizeLegacyWords(words25).join(' ');
    const keys = monero.moneroKeysFromLegacyWords(words);
    try {
      const address = monero.primaryAddress(keys);
      const store = await this.loadStore();
      // Null where the session's key is to seal the words, which only the write below does.
      let own: VaultRecord | null = null;
      if (!(await this.masterKeyBelongsTo(store))) {
        if (password && password.length > 0) own = await createVault(words, password);
        // An app password with no key in hand is a locked app.
        else throw new Error(store.appKey ? SESSION_KEY_UNAVAILABLE : 'Set a password to protect this wallet.');
      }
      const created = await this.updateStore(async (fresh) => {
        const there = fresh.wallets.find((w) => (w.family ?? 'utxo') === 'monero' && w.address === address);
        if (there) throw Object.assign(new Error('already-added'), { walletName: there.name });
        const vault: StoredVaultRecord = own ?? (await this.sealUnderSessionKey(fresh, words));
        const id = genWalletId(new Set(fresh.wallets.map((w) => w.id)));
        const count = fresh.wallets.filter((w) => (w.family ?? 'utxo') === 'monero').length;
        const walletName = name?.trim() || defaultName(fresh.wallets, count + 1, (n) => (n === 1 ? 'Monero wallet' : `Monero wallet ${n}`));
        const entry: WalletEntry = {
          id,
          name: walletName,
          network: MONERO_NETWORK,
          vault,
          createdAt: Date.now(),
          kind: 'seed',
          address,
          passwordless: false,
          family: 'monero',
          restoreHeight,
          moneroNodeSet: 'main',
          // The truth the UI shows for this wallet: 25 words, no derivation
          // path, no seed group (the chain switcher treats it as standalone).
          moneroKeySource: 'words',
        };
        fresh.wallets.push(entry);
        fresh.activeId = id;
        return entry;
      });
      if (created === NO_WRITE) throw new Error('could not save the wallet');
      this.take(since, created, () => this.setActiveMoneroKeys(keys), () => monero.zeroMoneroKeys(keys));
      return this.summaryOf(created);
    } catch (e) {
      if (this.moneroKeys !== keys) monero.zeroMoneroKeys(keys);
      throw e;
    }
  }

  // --- Zcash (family 'zcash', the Zcash engine design notes §8/§9) ------------

  private requireZcashKeys(): ZcashKeys {
    if (this.activeFamily !== 'zcash' || !this.zcashKeys) throw new Error('Live wallet is locked');
    return this.zcashKeys;
  }

  /** A COPY of the active Zcash wallet's watch keys, for the transaction
   *  builder (which borrows keys and never zeroes them). The caller zeroes the
   *  copy with zeroZcashKeys as soon as the build is done. Throws when locked
   *  or when the active wallet is not a Zcash wallet. */
  zcashKeysOfActive(): ZcashKeys {
    return cloneZcashKeys(this.requireZcashKeys());
  }

  /**
   * "Add Zcash": a SIBLING entry of the ACTIVE, UNLOCKED seed wallet
   * `sourceWalletId`, holding a byte-for-byte COPY of its vault (the
   * addMoneroAccount shape without a restore height, the Zcash engine design
   * notes §9). No new secret is stored: the transparent keys are
   * re-derived from the BIP39 seed at every unlock, and here from the seed
   * already in memory. The watch addresses are public and cached on the entry
   * so the read side never needs a key.
   *
   * The sibling and its source share a `seedGroup` (backfilled onto the source
   * when it has none). The new entry becomes active AND unlocked (the keys
   * replace the seed in memory). Throws 'locked' when the source is not this
   * page's unlocked wallet, 'not-a-seed-wallet' for a pk or engine-family
   * source, 'already-added' when a Zcash entry with this address exists.
   */
  async addZcashAccount(sourceWalletId: string, name?: string, opts?: { password?: string }): Promise<WalletSummary> {
    const since = this.locks;
    const store = await this.loadStore();
    const source = store.wallets.find((w) => w.id === sourceWalletId);
    if (!source) throw new Error('unknown-wallet');
    const sourceFamily = source.family ?? 'utxo';
    if ((source.kind ?? 'seed') !== 'seed' || sourceFamily === 'zcash') throw new Error('not-a-seed-wallet');
    if (this.activeId !== sourceWalletId || this.activeKind !== 'seed' || !this.isUnlocked()) throw new Error('locked');
    let keys: ZcashKeys;
    let seedId: string;
    if (this.seed) {
      keys = zcashKeysFromSeed(this.seed);
      seedId = seedIdOf(this.seed);
    } else {
      // The active wallet is a Monero or Bittensor sibling: it unlocked to its
      // own keys and kept no BIP39 seed (see `moneroKeys`), so the phrase is
      // read from the vault with the password the switcher collected and the
      // seed it makes is wiped as soon as the keys exist. An import from 25
      // Monero words has no phrase to derive from.
      if (opts?.password === undefined) throw new Error('locked');
      const secret = await this.decryptEntrySecret(store, source, source.passwordless ? '' : opts.password, since);
      if (secret === null) throw new Error('wrong-password');
      const { mnemonic, passphrase } = decodeSeedSecret(secret);
      if (isLegacyMoneroSecret(mnemonic)) throw new Error('not-a-seed-wallet');
      const seed = await mnemonicToSeed(mnemonic, passphrase);
      try {
        keys = zcashKeysFromSeed(seed);
        seedId = seedIdOf(seed);
      } finally {
        seed.fill(0);
      }
    }
    try {
      const address = keys.primary.address;
      const watch = zcashWatchFields(keys);
      const created = await this.updateStore((fresh) => {
        const src = fresh.wallets.find((w) => w.id === sourceWalletId);
        if (!src) throw new Error('unknown-wallet');
        const there = fresh.wallets.find((w) => (w.family ?? 'utxo') === 'zcash' && w.address === address);
        if (there) throw alreadyAdded(there.id, src.seedId ?? seedId);
        const seedGroup = src.seedGroup ?? (src.address || address).toLowerCase();
        if (!src.seedGroup) src.seedGroup = seedGroup;
        const id = genWalletId(new Set(fresh.wallets.map((w) => w.id)));
        const walletName = name?.trim() || siblingName(src.name, 'Zcash');
        const entry: WalletEntry = {
          id,
          name: walletName,
          network: ZCASH_NETWORK,
          vault: { ...src.vault },
          createdAt: Date.now(),
          kind: 'seed',
          address,
          passwordless: src.passwordless ?? false,
          ...(src.noSendPassword ? { noSendPassword: true } : {}),
          family: 'zcash',
          ...watch,
          seedGroup,
          seedId: src.seedId ?? seedId,
          ...(src.origin !== undefined ? { origin: src.origin } : {}),
          // Words made here have no history elsewhere to look for.
          ...(src.origin === 'generated' ? { widerScanned: true as const } : {}),
        };
        fresh.wallets.push(entry);
        fresh.activeId = id;
        return entry;
      });
      if (created === NO_WRITE) throw new Error('could not save the wallet');
      // The keys are taken over by the session (zeroed on lock); the BIP39
      // seed of the source goes with setActiveZcashKeys.
      this.take(since, created, () => this.setActiveZcashKeys(keys), () => zeroZcashKeys(keys));
      return this.summaryOf(created);
    } catch (e) {
      if (this.zcashKeys !== keys) zeroZcashKeys(keys);
      throw e;
    }
  }

  // --- Bittensor (family 'substrate', the Bittensor engine design notes §8/§9) -

  private requireSubstrateAccount(): SubstrateAccount {
    if (this.activeFamily !== 'substrate' || !this.substrateAccount) throw new Error('Live wallet is locked');
    return this.substrateAccount;
  }

  /** A COPY of the active Bittensor account (mini secret, public key,
   *  address) for the signer. The caller zeroes the copy with
   *  zeroSubstrateAccount as soon as the signature is made. Throws when locked
   *  or when the active wallet is not a Bittensor wallet. */
  substrateAccountOfActive(): SubstrateAccount {
    const a = this.requireSubstrateAccount();
    return { miniSecret: new Uint8Array(a.miniSecret), publicKey: new Uint8Array(a.publicKey), address: a.address };
  }

  /**
   * "Add Bittensor": a SIBLING entry of the ACTIVE, UNLOCKED seed wallet
   * `sourceWalletId`, a byte-for-byte vault copy like addZcashAccount. THE ONE
   * DIFFERENCE (the Bittensor engine design notes §9): the account is derived
   * from the phrase's ENTROPY plus passphrase, not from the 64-byte seed this
   * service keeps in memory, so the source vault is decrypted here with
   * `password` (the one the switcher already collected) and the words are
   * dropped the moment the mini secret exists. Throws 'wrong-password' when
   * the vault does not open, 'locked', 'not-a-seed-wallet' and 'already-added'
   * as the other sibling actions do.
   */
  async addSubstrateAccount(sourceWalletId: string, password: string, name?: string): Promise<WalletSummary> {
    const since = this.locks;
    const store = await this.loadStore();
    const source = store.wallets.find((w) => w.id === sourceWalletId);
    if (!source) throw new Error('unknown-wallet');
    const sourceFamily = source.family ?? 'utxo';
    if ((source.kind ?? 'seed') !== 'seed' || sourceFamily === 'substrate') throw new Error('not-a-seed-wallet');
    if (this.activeId !== sourceWalletId || this.activeKind !== 'seed' || !this.isUnlocked()) throw new Error('locked');
    // The ONLY variable that ever holds the words; dropped right after use.
    let secret: string | null = await this.decryptEntrySecret(store, source, source.passwordless ? '' : password, since);
    if (secret === null) throw new Error('wrong-password');
    let account: SubstrateAccount;
    let seedId: string | undefined;
    try {
      if (isLegacyMoneroSecret(decodeSeedSecret(secret).mnemonic)) throw new Error('not-a-seed-wallet');
      account = this.substrateAccountFromSecret(secret);
      seedId = source.seedId ?? (await seedIdOfWords(decodeSeedSecret(secret)));
    } finally {
      secret = null;
    }
    try {
      const address = account.address;
      const created = await this.updateStore((fresh) => {
        const src = fresh.wallets.find((w) => w.id === sourceWalletId);
        if (!src) throw new Error('unknown-wallet');
        const there = fresh.wallets.find((w) => (w.family ?? 'utxo') === 'substrate' && w.address === address);
        if (there) throw alreadyAdded(there.id, src.seedId ?? seedId);
        const seedGroup = src.seedGroup ?? (src.address || address).toLowerCase();
        if (!src.seedGroup) src.seedGroup = seedGroup;
        const id = genWalletId(new Set(fresh.wallets.map((w) => w.id)));
        const walletName = name?.trim() || siblingName(src.name, 'Bittensor');
        const entry: WalletEntry = {
          id,
          name: walletName,
          network: TAO_NETWORK,
          vault: { ...src.vault },
          createdAt: Date.now(),
          kind: 'seed',
          address,
          passwordless: src.passwordless ?? false,
          ...(src.noSendPassword ? { noSendPassword: true } : {}),
          family: 'substrate',
          seedGroup,
          seedId: src.seedId ?? seedId,
          ...(src.origin !== undefined ? { origin: src.origin } : {}),
        };
        fresh.wallets.push(entry);
        fresh.activeId = id;
        return entry;
      });
      if (created === NO_WRITE) throw new Error('could not save the wallet');
      this.take(since, created, () => this.setActiveSubstrateAccount(account), () => zeroSubstrateAccount(account));
      return this.summaryOf(created);
    } catch (e) {
      if (this.substrateAccount !== account) zeroSubstrateAccount(account);
      throw e;
    }
  }

  // --- NEB (family 'neb', docs/design/neb-engine.md §8) ----------------------

  private requireNebAccount(): NebAccount {
    if (this.activeFamily !== 'neb' || !this.nebAccount) throw new Error('Live wallet is locked');
    return this.nebAccount;
  }

  /** A COPY of the active NEB account for the transaction builder. The caller
   *  zeroes the copy with zeroNebAccount as soon as the signatures are made.
   *  Throws when locked or when the active wallet is not a NEB wallet. */
  nebAccountOfActive(): NebAccount {
    // nebAccountFromSecret copies the secret and re-derives the public parts.
    return nebAccountFromSecret(this.requireNebAccount().secret);
  }

  /**
   * The 64-hex secret of the ACTIVE NEB wallet, behind the same password gate
   * as every other reveal: the vault is opened with `password` here, the
   * secret in memory is never what is returned. This is the value the
   * project's own wallet imports, so whoever sees it can spend. Null on a
   * wrong password or when the active wallet is not a NEB wallet.
   */
  async revealNebSecret(password: string): Promise<string | null> {
    const since = this.locks;
    const store = await this.loadStore();
    const entry = this.sessionEntry(store);
    if (!entry || (entry.family ?? 'utxo') !== 'neb') return null;
    const secret = await this.revealEntrySecret(store, entry, password, since);
    if (secret === null) return null;
    const account = await this.nebAccountFromVault(secret, entry.kind === 'pk' ? 'pk' : 'seed');
    try {
      if (entry.address && entry.address !== account.address) return null;
      return this.unlessLocked(since, nebSecretToHex(account.secret));
    } finally {
      zeroNebAccount(account);
    }
  }

  /**
   * "Add NEB": a SIBLING entry of the ACTIVE, UNLOCKED seed wallet
   * `sourceWalletId`, a byte-for-byte vault copy, the addZcashAccount shape. No
   * new secret is stored: the account is re-derived from the BIP39 seed at
   * every unlock, and here from the seed already in memory (or, when the
   * active wallet is a sibling that kept no seed, from the vault opened with
   * the password the switcher collected). Throws 'locked', 'wrong-password',
   * 'not-a-seed-wallet' and 'already-added' as the other sibling actions do.
   */
  async addNebAccount(sourceWalletId: string, name?: string, opts?: { password?: string }): Promise<WalletSummary> {
    const since = this.locks;
    const store = await this.loadStore();
    const source = store.wallets.find((w) => w.id === sourceWalletId);
    if (!source) throw new Error('unknown-wallet');
    const sourceFamily = source.family ?? 'utxo';
    if ((source.kind ?? 'seed') !== 'seed' || sourceFamily === 'neb') throw new Error('not-a-seed-wallet');
    if (this.activeId !== sourceWalletId || this.activeKind !== 'seed' || !this.isUnlocked()) throw new Error('locked');
    let account: NebAccount;
    let seedId: string | undefined;
    if (this.seed) {
      seedId = seedIdOf(this.seed);
      const raw = nebSecretFromSeed(this.seed);
      try {
        account = nebAccountFromSecret(raw);
      } finally {
        raw.fill(0);
      }
    } else {
      if (opts?.password === undefined) throw new Error('locked');
      const secret = await this.decryptEntrySecret(store, source, source.passwordless ? '' : opts.password, since);
      if (secret === null) throw new Error('wrong-password');
      account = await this.nebAccountFromVault(secret, 'seed');
      seedId = source.seedId ?? (await seedIdOfWords(decodeSeedSecret(secret)));
    }
    try {
      const address = account.address;
      const created = await this.updateStore((fresh) => {
        const src = fresh.wallets.find((w) => w.id === sourceWalletId);
        if (!src) throw new Error('unknown-wallet');
        const there = fresh.wallets.find((w) => (w.family ?? 'utxo') === 'neb' && w.address === address);
        if (there) throw alreadyAdded(there.id, src.seedId ?? seedId);
        const seedGroup = src.seedGroup ?? (src.address || address).toLowerCase();
        if (!src.seedGroup) src.seedGroup = seedGroup;
        const id = genWalletId(new Set(fresh.wallets.map((w) => w.id)));
        const walletName = name?.trim() || siblingName(src.name, 'NEB');
        const entry: WalletEntry = {
          id,
          name: walletName,
          network: NEB_NETWORK,
          vault: { ...src.vault },
          createdAt: Date.now(),
          kind: 'seed',
          address,
          passwordless: src.passwordless ?? false,
          ...(src.noSendPassword ? { noSendPassword: true } : {}),
          family: 'neb',
          seedGroup,
          seedId: src.seedId ?? seedId,
          ...(src.origin !== undefined ? { origin: src.origin } : {}),
        };
        fresh.wallets.push(entry);
        fresh.activeId = id;
        return entry;
      });
      if (created === NO_WRITE) throw new Error('could not save the wallet');
      this.take(since, created, () => this.setActiveNebAccount(account, 'seed'), () => zeroNebAccount(account));
      return this.summaryOf(created);
    } catch (e) {
      if (this.nebAccount !== account) zeroNebAccount(account);
      throw e;
    }
  }

  /**
   * Import a NEB secret (64 hexadecimal characters, what the project's own
   * wallet exports) as a NEW single-address NEB wallet, make it active and
   * unlock it. The vault stores the canonical lowercase hex. A v1 vault under
   * `password` (or the empty passphrase for a passwordless wallet), exactly as
   * a WIF import; an app password, when one is set, takes it over at the next
   * unlock like any other v1 entry. Throws 'already-added' when a NEB wallet
   * with this address exists, and the key parser's own error for bad input.
   */
  async importNebKey(secretHex: string, password: string, name?: string): Promise<WalletSummary> {
    const since = this.locks;
    const raw = parseNebSecretHex(secretHex);
    let account: NebAccount;
    let canonical: string;
    try {
      account = nebAccountFromSecret(raw);
      canonical = nebSecretToHex(raw);
    } finally {
      raw.fill(0);
    }
    try {
      const address = account.address;
      const existing = await this.loadStore();
      if (existing.wallets.some((w) => (w.family ?? 'utxo') === 'neb' && w.address === address)) throw new Error('already-added');
      const passwordless = password.length === 0;
      const vault = await createVault(canonical, passwordless ? NO_PASSWORD : password);
      canonical = '';
      const created = await this.updateStore((store) => {
        if (store.wallets.some((w) => (w.family ?? 'utxo') === 'neb' && w.address === address)) throw new Error('already-added');
        const id = genWalletId(new Set(store.wallets.map((w) => w.id)));
        const nebs = store.wallets.filter((w) => (w.family ?? 'utxo') === 'neb').length;
        const entry: WalletEntry = {
          id,
          name: name?.trim() || defaultName(store.wallets, nebs + 1, (n) => `NEB wallet ${n}`),
          network: NEB_NETWORK,
          vault,
          createdAt: Date.now(),
          kind: 'pk',
          address,
          passwordless,
          family: 'neb',
        };
        store.wallets.push(entry);
        store.activeId = id;
        return entry;
      });
      if (created === NO_WRITE) throw new Error('could not save the wallet');
      this.take(since, created, () => this.setActiveNebAccount(account, 'pk'), () => zeroNebAccount(account));
      return this.summaryOf(created);
    } catch (e) {
      if (this.nebAccount !== account) zeroNebAccount(account);
      throw e;
    }
  }

  // --- enabling a chain with the app key the session holds ------------------
  //
  // REQUIREMENT (2026-10-04): an app-protected wallet that is already open
  // adds a network without asking for the password again. The app password is
  // what protects the new entry, exactly as it protects the wallet it came from.
  //
  // FAIL CLOSED. Everything below answers "no" (and the switcher asks for the
  // password, as before) unless ALL of these hold for THIS page:
  //   - the active entry is THIS page's wallet and it is unlocked;
  //   - its vault is v2 (wrapped by the app master key) and it is not a
  //     passwordless wallet (those have their own unchanged no-password path);
  //   - the session's master key is proven against the CURRENT app record
  //     (cachedMasterKeyFor: salt + check blob; a stale key is dropped);
  //   - that key actually opens the active entry's vault.
  // A v1 wallet with a password of its own never qualifies: its new sibling
  // would need that password, which the master key does not know.

  /** May the ACTIVE wallet derive a sibling with NO password typed? See the
   *  block comment above. `expectedId` is the wallet the CALLER means (the
   *  store's active wallet): when this page's service is on any other wallet
   *  the answer is no. Opens the active vault once (no scrypt) to prove the key
   *  fits it, and zeroes the bytes at once. Never writes. */
  async sessionKeyOpensActive(expectedId: string | null): Promise<boolean> {
    const store = await this.loadStore();
    const master = await this.sessionKeyForActive(store, expectedId);
    if (!master) return false;
    const entry = this.sessionEntry(store) as WalletEntry;
    try {
      (await unlockVaultV2(entry.vault as VaultRecordV2, master)).fill(0);
      return true;
    } catch {
      return false;
    } finally {
      zeroKey(master);
    }
  }

  /** The proven master key for the active entry, or null (see above). */
  private async sessionKeyForActive(store: LiveWalletsStore, expectedId: string | null): Promise<Uint8Array | null> {
    const entry = this.sessionEntry(store);
    if (!entry || !expectedId || entry.id !== expectedId) return null;
    if (this.activeId !== entry.id || !this.isUnlocked()) return null;
    if (entry.passwordless || !isVaultRecordV2(entry.vault)) return null;
    return this.cachedMasterKeyFor(store);
  }

  /**
   * "Enable <chain>" for a UTXO or EVM target, with NO password, in two steps
   * so the caller can do the check BEFORE it tears anything down (the store
   * closes an active Monero wallet's worker only after this has succeeded):
   *
   * PREPARE (this method): prove the key for `expectedId` (see above), decrypt
   * the ACTIVE wallet's secret with it (the decrypt an unlock does, not a
   * reveal), and parse it. Throws SESSION_KEY_UNAVAILABLE when anything does
   * not hold, and 'not-a-seed-wallet' for a Monero wallet imported from 25
   * words. Writes nothing.
   *
   * COMMIT (the returned function, single use): create the new entry exactly
   * as the import path does, except that its vault is born v2, sealed INSIDE
   * the write under the key proven against that store (sealUnderSessionKey).
   * One CAS write; any failure writes nothing. Re-checks that this page is
   * still on `expectedId`.
   *
   * The plaintext lives only in this closure, never in a returned value, and
   * is dropped by commit or discard. It is re-imported the way enableChain
   * always re-imported it: a seed wallet's phrase WITH its BIP39 passphrase
   * (dropping it would derive a different wallet), a key wallet's key (as raw
   * hex for an EVM target, which takes no WIF).
   */
  async prepareSiblingWithSessionKey(expectedId: string | null): Promise<{
    commit(
      network: LiveNetworkId,
      name: string | undefined,
      family?: { family?: WalletFamily; evmChainKey?: string; owesScan?: boolean },
    ): Promise<void>;
    there(network: LiveNetworkId | 'evm'): Promise<string | null>;
    discard(): void;
  }> {
    const store = await this.loadStore();
    const master = await this.sessionKeyForActive(store, expectedId);
    if (!master) throw new Error(SESSION_KEY_UNAVAILABLE);
    const entry = this.sessionEntry(store) as WalletEntry;
    const isPk = (entry.kind ?? 'seed') === 'pk';
    const fam = entry.family ?? 'utxo';
    if (isPk && fam !== 'utxo' && fam !== 'evm') throw new Error('not-a-seed-wallet');
    // The ONLY variable that holds the plaintext; dropped by commit/discard.
    let secret: string | null;
    try {
      secret = await unlockVaultV2String(entry.vault as VaultRecordV2, master);
    } catch {
      throw new Error(SESSION_KEY_UNAVAILABLE);
    } finally {
      zeroKey(master);
    }
    if (!isPk) {
      const { mnemonic } = decodeSeedSecret(secret);
      // A Monero wallet imported from its 25 words has no phrase to derive from
      // (revealSeedSecret answers nothing for it, for the same reason).
      if (fam === 'monero' && isLegacyMoneroSecret(mnemonic)) {
        secret = null;
        throw new Error('not-a-seed-wallet');
      }
    }
    const sourceId = entry.id;
    return {
      there: async (network) =>
        secret === null ? null : this.openEntryMadeBy(isPk ? { key: secret } : { words: decodeSeedSecret(secret) }, network),
      commit: async (network, name, family) => {
        const held = secret;
        secret = null;
        if (held === null) throw new Error(SESSION_KEY_UNAVAILABLE); // single use
        if (this.activeId !== sourceId) throw new Error(SESSION_KEY_UNAVAILABLE);
        if (isPk) {
          let key = held;
          // A UTXO key wallet stores a WIF; the EVM import takes only raw hex.
          // Same secp256k1 key either way (the store's password path does the same).
          if (family?.family === 'evm' && !/^(0x)?[0-9a-fA-F]{64}$/.test(key.trim())) {
            const { privateKey } = parsePrivateKey(key);
            try {
              key = bytesToHex(privateKey);
            } finally {
              privateKey.fill(0);
            }
          }
          await this.importPrivateKeyAs(key, '', network, name, family, SESSION_KEY_SEALING);
          return;
        }
        const { mnemonic, passphrase } = decodeSeedSecret(held);
        const trimmed = mnemonic.trim().replace(/\s+/g, ' ');
        if (!validateMnemonic(trimmed)) throw new Error('Invalid recovery phrase');
        await this.addWallet(trimmed, '', network, name, passphrase, family, 'imported', SESSION_KEY_SEALING);
      },
      discard: () => {
        secret = null;
      },
    };
  }

  /** prepareSiblingWithSessionKey + commit, in one call. */
  async addSiblingWithSessionKey(
    expectedId: string | null,
    network: LiveNetworkId,
    name: string | undefined,
    family?: { family?: WalletFamily; evmChainKey?: string },
  ): Promise<void> {
    const prepared = await this.prepareSiblingWithSessionKey(expectedId);
    await prepared.commit(network, name, family);
  }

  /**
   * Persist a new restore height on a Monero entry ("Rescan from height",
   * §6.6), then make the scan follow it: the wallet open in THIS page (if it
   * is this one) is recreated at the new height with its cache dropped
   * (MoneroWalletHost.setRestoreHeight); a wallet that is not open just loses
   * its cache, so its next open rebuilds from the new height. The store's
   * next refresh runs the rescan.
   */
  async setMoneroRestoreHeight(walletId: string, height: number, opts?: { daemonHeight?: number }): Promise<void> {
    if (!Number.isSafeInteger(height) || height < 0) {
      throw new Error('Restore height must be a whole number, zero or more.');
    }
    // A height above the chain tip would "sync" instantly to an empty wallet
    // (no block at or after it holds anything yet), so a funded wallet would
    // read as 0 XMR. The tip is the caller's (the store keeps the daemon
    // height of the open wallet); with none known the bound is not applied.
    const tip = opts?.daemonHeight;
    if (typeof tip === 'number' && Number.isFinite(tip) && tip > 0 && height > tip) {
      throw new Error(`The Monero network is at block ${tip.toLocaleString('en-US')}. Enter a height at or below it.`);
    }
    const monero = await this.requireMonero();
    await this.updateStore((store) => {
      const entry = store.wallets.find((w) => w.id === walletId);
      if (!entry || (entry.family ?? 'utxo') !== 'monero') throw new Error('not-a-monero-wallet');
      // The SAME height is still a rescan request (the user pressed Rescan):
      // the entry is rewritten unchanged and the scan below still restarts,
      // instead of the old NO_WRITE short-circuit that silently did nothing.
      entry.restoreHeight = height;
      return true as const;
    });
    const host = monero.activeMoneroHost();
    if (host && host.walletId === walletId) {
      await host.setRestoreHeight(height);
    } else {
      await monero.deleteMoneroCache(walletId).catch(() => {});
    }
  }

  /**
   * The ONE secret that restores the ACTIVE wallet, password-gated, in the form
   * its family exports: a Monero entry answers its 25 legacy words and the
   * restore height (derived from the BIP39 phrase for a sibling, decrypted for
   * an import; never the phrase itself here), a seed wallet its phrase, a pk
   * wallet its key. Null on a wrong password.
   */
  async revealSecret(password: string): Promise<RevealedSecret | null> {
    const since = this.locks;
    const store = await this.loadStore();
    const entry = this.sessionEntry(store);
    if (!entry) return null;
    if ((entry.family ?? 'utxo') !== 'monero') {
      if ((entry.kind ?? 'seed') === 'pk') {
        const wif = await this.revealPrivateKeyWif(password, 0, since);
        return wif === null ? null : { kind: 'private-key', wif };
      }
      const mnemonic = await this.revealMnemonic(password, since);
      return mnemonic === null ? null : { kind: 'mnemonic', mnemonic };
    }
    const monero = await this.requireMonero();
    const raw = await this.revealEntrySecret(store, entry, password, since);
    if (raw === null) return null;
    const restoreHeight = entry.restoreHeight ?? monero.MONERO_RELEASE_HEIGHT;
    const { mnemonic } = decodeSeedSecret(raw);
    if (isLegacyMoneroSecret(mnemonic)) {
      return { kind: 'monero-legacy-seed', words: monero.normalizeLegacyWords(mnemonic), restoreHeight };
    }
    // A sibling: the words are COMPUTED from the phrase for display, never
    // persisted (§9). The derived keys live only for this call.
    const keys = this.moneroKeysFromSecret(monero, raw);
    try {
      return { kind: 'monero-legacy-seed', words: monero.spendKeyToLegacyWords(keys.spendSec), restoreHeight };
    } finally {
      monero.zeroMoneroKeys(keys);
    }
  }

  /** The public, secret-free summary of one entry: what listWallets() answers
   *  for every wallet and what the Monero add/import paths hand back. Also for
   *  whoever reads the record itself (magicWayBack.ts). */
  summaryOf(w: WalletEntry, activeId: string | null = this.activeId): WalletSummary {
    return {
      id: w.id,
      name: w.name,
      network: w.network,
      createdAt: w.createdAt,
      active: w.id === activeId,
      kind: w.kind ?? 'seed',
      address: w.address ?? '',
      passwordless: w.passwordless ?? false,
      family: w.family ?? 'utxo',
      // Conditional for the same reason as evmChainKey below: a wallet on an
      // install with no app password must keep the EXACT key set listWallets()
      // has always returned (liveWallet.test.ts pins it as the no-secret-leaks
      // contract). Both are public metadata; neither can appear before the user
      // has opted in.
      ...(isVaultRecordV2(w.vault) ? { appProtected: true } : {}),
      ...(w.noSendPassword ? { noSendPassword: true } : {}),
      // Only present on an EVM account: a UTXO summary keeps its exact key set
      // (liveWallet.test.ts pins that set as the no-secret-leaks contract).
      ...(w.evmChainKey !== undefined ? { evmChainKey: w.evmChainKey } : {}),
      // Same rule for the account fields. Both are public and derived from
      // public data, but a UTXO or 'pk' summary must not sprout EVM-only keys.
      ...(w.hdIndex !== undefined ? { hdIndex: w.hdIndex } : {}),
      ...(w.seedGroup !== undefined ? { seedGroup: w.seedGroup } : {}),
      ...(w.seedId !== undefined ? { seedId: w.seedId } : {}),
      ...(w.account !== undefined ? { account: w.account } : {}),
      // Monero-only public fields, present only on a Monero entry for the same
      // exact-key-set reason.
      ...(w.restoreHeight !== undefined ? { restoreHeight: w.restoreHeight } : {}),
      ...(w.moneroNodeSet !== undefined ? { moneroNodeSet: w.moneroNodeSet } : {}),
      // Every Monero summary answers its key source. An entry stored before
      // the field is read from its seed group: "Add Monero" always shares one
      // with its source, an import from 25 words never has one.
      ...((w.family ?? 'utxo') === 'monero'
        ? { moneroKeySource: w.moneroKeySource ?? (w.seedGroup ? 'phrase' : 'words') }
        : {}),
      // Zcash-only public field, a copy so no caller can edit the entry's own.
      ...(w.zcashWatch !== undefined ? { zcashWatch: [...w.zcashWatch, ...(w.zcashWatchMore ?? [])] } : {}),
      // Present only on entries that recorded it, for the exact-key-set reason
      // above (a pre-field entry keeps the summary it always had).
      ...(w.origin !== undefined ? { origin: w.origin } : {}),
    };
  }

  // --- EVM accounts on one seed (the EVM accounts design notes) ---------------

  /** The ACTIVE, UNLOCKED EVM seed entry, or the documented refusal. Every
   *  account operation starts here so they all refuse for the same reasons in
   *  the same words. */
  private requireEvmSeedEntry(store: LiveWalletsStore): WalletEntry {
    const entry = this.sessionEntry(store);
    if (
      !entry ||
      this.activeFamily !== 'evm' ||
      (entry.family ?? 'utxo') !== 'evm' ||
      (entry.kind ?? 'seed') !== 'seed'
    ) {
      throw new Error('not-evm-seed');
    }
    if (!this.seed || this.activeKind !== 'seed') throw new Error('locked');
    return entry;
  }

  /** The group id of the seed behind `entry`: the lowercased index-0 address of
   *  these words. Cached on the entry; derived from the in-memory seed for an
   *  entry stored before the feature whose cached address is still unknown. */
  private evmSeedGroupOf(entry: WalletEntry, evm: EvmModules, seed: Uint8Array): string {
    if (entry.seedGroup) return entry.seedGroup;
    const key = evm.deriveEvmKey(seed, 0);
    try {
      return key.address.toLowerCase();
    } finally {
      key.privateKey.fill(0);
    }
  }

  /** The EIP-55 address of `index` for `seed`, with the key material zeroed:
   *  every account operation here wants a public address, never a signer. */
  private evmAddressAt(evm: EvmModules, seed: Uint8Array, index: number): string {
    const key = evm.deriveEvmKey(seed, index);
    try {
      return key.address;
    } finally {
      key.privateKey.fill(0);
    }
  }

  /** A new account entry of `source`'s seed at `hdIndex`. The vault record is
   *  COPIED verbatim: one seed, one ciphertext, one password. That is not a new
   *  secret (the same encrypted words already sit in `source`), and it is what
   *  lets changePassword move the whole group in one step. */
  private buildEvmAccountEntry(
    source: WalletEntry,
    id: string,
    name: string,
    hdIndex: number,
    address: string,
    seedGroup: string,
  ): WalletEntry {
    return {
      id,
      name,
      network: EVM_NETWORK,
      vault: { ...source.vault },
      createdAt: Date.now(),
      kind: 'seed',
      address,
      passwordless: source.passwordless ?? false,
      // The convenience flag follows the seed too: every account of one seed is
      // one secret under one password, so they must answer "ask before sending?"
      // the same way.
      ...(source.noSendPassword ? { noSendPassword: true } : {}),
      family: 'evm',
      ...(source.evmChainKey !== undefined ? { evmChainKey: source.evmChainKey } : {}),
      hdIndex,
      seedGroup,
      ...(source.seedId ? { seedId: source.seedId } : {}),
    };
  }

  /**
   * Add the next MetaMask-style account of the ACTIVE, UNLOCKED EVM seed: the
   * next free address index in its group, made active WITHOUT locking (the same
   * words stay in memory; only the derivation index moves).
   *
   * Throws 'locked' when the session holds no seed and 'not-evm-seed' when the
   * active wallet is a UTXO wallet or a single imported key (neither has an HD
   * account tree to extend).
   */
  async addEvmAccount(name?: string): Promise<{ id: string; hdIndex: number; address: string }> {
    const since = this.locks;
    const evm = await this.requireEvm();
    const result = await this.updateStore((store) => {
      // requireEvmSeedEntry FIRST: "this wallet has no account tree" is the
      // truer answer for a pk or UTXO wallet than "the wallet is locked".
      const entry = this.requireEvmSeedEntry(store);
      const seed = this.requireSeed();
      const seedGroup = this.evmSeedGroupOf(entry, evm, seed);
      // A pre-feature entry joins its own group here, before it grows a sibling.
      this.ensureSeedGroup(entry);
      if (!entry.seedGroup) entry.seedGroup = seedGroup;
      // Next FREE index, not member count: a deleted Account 2 must not hand its
      // index to a new account (that would be a second entry for one address).
      const highest = store.wallets
        .filter((w) => w.seedGroup === seedGroup)
        .reduce((max, w) => Math.max(max, w.hdIndex ?? 0), 0);
      const hdIndex = highest + 1;
      const address = this.evmAddressAt(evm, seed, hdIndex);
      const id = genWalletId(new Set(store.wallets.map((w) => w.id)));
      const walletName = name?.trim() || `Account ${hdIndex + 1}`;
      const created = this.buildEvmAccountEntry(entry, id, walletName, hdIndex, address, seedGroup);
      created.seedId ??= seedIdOf(seed);
      store.wallets.push(created);
      store.activeId = id;
      return { created, hdIndex, address, id };
    });
    if (result === NO_WRITE) throw new Error('could not save the account');
    // No lock(): same seed, new index. activateEntry moves the cached index so
    // the address and the signing key follow immediately.
    if (since === this.locks) this.activateEntry(result.created);
    return { id: result.id, hdIndex: result.hdIndex, address: result.address };
  }

  /**
   * Find the accounts of the ACTIVE, UNLOCKED EVM seed that are ALREADY IN USE
   * on chain and create the entries this wallet is missing.
   *
   * The wallet does not know what "used" means for a chain it does not read, so
   * `probe` answers that: it is called ONCE with every candidate address
   * (indexes 1..EVM_ACCOUNT_SCAN_MAX, in order) and returns a parallel array of
   * verdicts. One call, not one per index, because the store answers it with a
   * single JSON-RPC batch per chain.
   *
   * Every index from 1 up to the HIGHEST used one is created, used or not:
   * MetaMask numbers accounts contiguously, so a gap would renumber every
   * account above it the next time one is added. Idempotent: indexes the group
   * already covers are skipped, so a second run adds nothing.
   */
  async discoverEvmAccounts(
    probe: (addresses: string[]) => Promise<boolean[]>,
  ): Promise<{ added: number; highest: number }> {
    const evm = await this.requireEvm();
    const probeStore = await this.loadStore();
    const probeEntry = this.requireEvmSeedEntry(probeStore);
    const seed = this.requireSeed();
    // Everything from the seed is derived here, before any wait: lock() zeroes it where it lies, so nothing is
    // derived from it after one.
    const seedGroup = this.evmSeedGroupOf(probeEntry, evm, seed);
    const seedId = seedIdOf(seed);
    const candidates: string[] = [];
    for (let index = 1; index <= EVM_ACCOUNT_SCAN_MAX; index++) {
      candidates.push(this.evmAddressAt(evm, seed, index));
    }
    const walletId = probeEntry.id;
    // The group must exist BEFORE the probe: the entries created afterwards
    // join it, and a pre-feature entry that never joined would be left outside
    // the very group its own accounts are in.
    await this.updateStore((store) => {
      const entry = store.wallets.find((w) => w.id === walletId);
      if (!entry) return NO_WRITE;
      let needsSave = this.ensureSeedGroup(entry);
      if (!entry.seedGroup) {
        entry.seedGroup = seedGroup;
        needsSave = true;
      }
      return needsSave ? true : NO_WRITE;
    });

    const verdicts = await probe(candidates);
    let highest = 0;
    for (let i = 0; i < candidates.length; i++) {
      if (verdicts[i] === true) highest = i + 1;
    }
    if (highest === 0) return { added: 0, highest: 0 };

    // The probe is network-long, so everything below is decided from the store
    // the write is based on: a wallet added meanwhile (or an account added by
    // hand) must not be clobbered by a stale copy.
    const added = await this.updateStore((fresh) => {
      const members = fresh.wallets.filter((w) => w.seedGroup === seedGroup);
      // The vault to copy: this seed's own entry, whichever member still carries it.
      const source = members.find((w) => w.id === walletId) ?? members[0];
      if (!source) return NO_WRITE;
      const covered = new Set(members.map((w) => w.hdIndex ?? 0));
      const ids = new Set(fresh.wallets.map((w) => w.id));
      let count = 0;
      for (let index = 1; index <= highest; index++) {
        if (covered.has(index)) continue;
        const id = genWalletId(ids);
        ids.add(id);
        const account = this.buildEvmAccountEntry(source, id, `Account ${index + 1}`, index, candidates[index - 1], seedGroup);
        account.seedId ??= seedId;
        fresh.wallets.push(account);
        count++;
      }
      // The ACTIVE account is deliberately unchanged: discovery is a background
      // find, not a switch.
      return count > 0 ? count : NO_WRITE;
    });
    return { added: added === NO_WRITE ? 0 : added, highest };
  }

  /** The active EVM account's private key: derived at m/44'/60'/0'/0/hdIndex for
   *  a seed wallet, the imported key itself for a pk wallet. A FRESH buffer the
   *  caller must zero after use. Throws when locked. */
  private evmPrivateKey(): Uint8Array {
    const evm = this.evmModules();
    if (this.activeKind === 'pk') {
      if (!this.pk) throw new Error('Live wallet is locked');
      return new Uint8Array(this.pk);
    }
    return evm.deriveEvmKey(this.requireSeed(), this.activeHdIndex).privateKey;
  }

  /** The active EVM account's (only) address, EIP-55. Throws when locked. */
  private evmAddress(): string {
    const evm = this.evmModules();
    if (this.activeKind === 'pk') {
      if (!this.pk) throw new Error('Live wallet is locked');
      return evm.privateKeyToEvmKey(this.pk).address;
    }
    const key = evm.deriveEvmKey(this.requireSeed(), this.activeHdIndex);
    try {
      return key.address;
    } finally {
      // Only the public half is wanted here; the key material goes immediately.
      key.privateKey.fill(0);
    }
  }

  /**
   * Sign an EVM transaction with the ACTIVE EVM account. The one place a key
   * meets a transaction on this family: the request arrives fully built (nonce,
   * fee, gas, chain id) from the store's send path, and the signed bytes go
   * back. The private key is derived for this call and zeroed before it returns.
   * Requires the wallet to be unlocked; never broadcasts.
   */
  signEvmTransaction(request: import('./evm').EvmTxRequest): import('./evm').SignedEvmTx {
    if (this.activeFamily !== 'evm') throw new Error('not-an-evm-wallet');
    const evm = this.evmModules();
    const priv = this.evmPrivateKey();
    try {
      return evm.signTx(request, priv);
    } finally {
      priv.fill(0);
    }
  }

  /** The Base address of the Evrmore key at this account's index, or null where
   *  there is no separate one: an imported key IS the same key on both chains. */
  satoriEvrKeyAddress(): string | null {
    if (this.activeFamily !== 'evm' || this.activeKind === 'pk') return null;
    const key = this.evmModules().deriveEvrmoreKeyAsEvm(this.requireSeed(), this.activeHdIndex);
    try {
      return key.address;
    } finally {
      key.privateKey.fill(0);
    }
  }

  /** The same for every Evrmore address of these words that a wallet here covers,
   *  receive and change, that key always among them, and the wallets whose scan
   *  is still owed, from the one read of them (satoriEvrKeys.ts). Asked of a Base
   *  account; with `onCoins`, of a wallet of the words on a chain of coins too.
   *  None for an imported key. Throws when the wallet is locked or left
   *  meanwhile. */
  async satoriEvrKeyAddresses({ onCoins = false } = {}): Promise<SatoriEvrKeys> {
    const ofWords = this.activeFamily === 'evm' || (onCoins && this.activeFamily === 'utxo');
    if (!ofWords || this.activeKind === 'pk') return { keys: [], unscanned: [] };
    const evm = await this.requireEvm();
    const seed = this.requireSeed();
    const hdIndex = this.activeHdIndex;
    const known = this.evrAsEvm.get(seed) ?? new Map();
    this.evrAsEvm.set(seed, known);
    const { wallets } = await this.loadStore();
    return evrmoreAddressesOfWords(wallets, hdIndex, known, ({ account, change }, from, count) => {
      // A lock wipes the seed in place: from then on it would give addresses of no one.
      if (this.seed !== seed) throw new Error('Live wallet is locked');
      return evm.evrmoreAddressesAsEvm(seed, account, change, from, count);
    });
  }

  /** Sign with that Evrmore key instead of the account's own, for Satori claims
   *  from its address. Derived for this call and zeroed before it returns. */
  signEvmTransactionWithEvrKey(request: import('./evm').EvmTxRequest): import('./evm').SignedEvmTx {
    if (this.activeFamily !== 'evm' || this.activeKind === 'pk') throw new Error('no-evrmore-key');
    const evm = this.evmModules();
    const key = evm.deriveEvrmoreKeyAsEvm(this.requireSeed(), this.activeHdIndex);
    try {
      return evm.signTx(request, key.privateKey);
    } finally {
      key.privateKey.fill(0);
    }
  }

  /** The permit by which the key at `path`, one of satoriEvrKeyAddresses', lets the open account take
   *  `value` SATORI from its address. Who may take it, and the token's own domain, are filled in here:
   *  no caller can have it signed for another. Derived for this one signature and zeroed. */
  signSatoriPermit(path: string, permit: import('./evm').SatoriPermit): string {
    if (this.activeFamily !== 'evm' || this.activeKind === 'pk') throw new Error('no-evrmore-key');
    const evm = this.evmModules();
    const spender = this.evmAddress();
    const key = evm.evrmoreKeyAsEvmAt(this.requireSeed(), path);
    try {
      if (!evm.isSameEvmAddress(key.address, permit.owner)) throw new Error('The account changed since this was reviewed. Nothing was signed.');
      return evm.signTypedData(evm.satoriPermitTypedData(spender, permit), key.privateKey);
    } finally {
      key.privateKey.fill(0);
    }
  }

  /** The active EVM account as a Satori pool signer: its address, and a signer
   *  that derives the key per call, signs EIP-191 and zeroes it. No key leaves
   *  this class. Requires an unlocked EVM wallet. */
  satoriPoolSigner(): { address: string; sign(message: string): { aliasPubkey: string; signature: string } } {
    if (this.activeFamily !== 'evm') throw new Error('not-an-evm-wallet');
    const evm = this.evmModules();
    return {
      address: this.evmAddress(),
      sign: (message) => {
        const priv = this.evmPrivateKey();
        try {
          return {
            aliasPubkey: bytesToHex(evm.compressedPublicKey(priv)),
            signature: evm.personalSign(message, priv),
          };
        } finally {
          priv.fill(0);
        }
      },
    };
  }

  /** The Satori site's alias and Nostr key for the ACTIVE EVM account, made from
   *  its private key (satoriPage/derivedKeys.ts). The private key is derived for
   *  this call and zeroed; only the pair leaves. Requires an unlocked EVM wallet. */
  satoriDerivedKeys(): SatoriDerivedKeys {
    if (this.activeFamily !== 'evm') throw new Error('not-an-evm-wallet');
    const priv = this.evmPrivateKey();
    try {
      return derivedKeysOf(priv);
    } finally {
      priv.fill(0);
    }
  }

  /** For a site's `personal_sign` (window.ethereum): EIP-191 over the raw bytes
   *  the site sent, with the ACTIVE EVM account. Key derived per call and zeroed.
   *  Requires an unlocked EVM wallet. */
  personalSignEvm(message: Uint8Array): { address: string; signature: string } {
    if (this.activeFamily !== 'evm') throw new Error('not-an-evm-wallet');
    const evm = this.evmModules();
    const priv = this.evmPrivateKey();
    try {
      return { address: this.evmAddress(), signature: evm.personalSignBytes(message, priv) };
    } finally {
      priv.fill(0);
    }
  }

  /** For a site's `eth_signTypedData_v4`: EIP-712 with the ACTIVE EVM account.
   *  Key derived per call and zeroed. Requires an unlocked EVM wallet. */
  signTypedDataEvm(data: import('./evm').TypedData): { address: string; signature: string } {
    if (this.activeFamily !== 'evm') throw new Error('not-an-evm-wallet');
    const evm = this.evmModules();
    const priv = this.evmPrivateKey();
    try {
      return { address: this.evmAddress(), signature: evm.signTypedData(data, priv) };
    } finally {
      priv.fill(0);
    }
  }

  /** Sign an arbitrary message with the ACTIVE wallet's PRIMARY key (index 0) in
   *  the Evrmore `signmessage` format (base64 recoverable sig), so it verifies
   *  with `evrmore-cli verifymessage` and Satori's backend — enabling
   *  address-proof / login challenges via `window.evrmore.signMessage`.
   *  Requires the wallet to be unlocked; the signature never leaves this page's
   *  memory except as the returned base64 string (no key is exposed). */
  signMessage(message: string): { address: string; signature: string } {
    const key = this.deriveKey(0); // throws 'Live wallet is locked' when locked
    const compressed = key.publicKey.length === 33;
    return {
      address: key.address,
      // Sign with the ACTIVE chain's message magic (EVR default preserved; RVN
      // uses "Raven Signed Message:\n") so the signature verifies on that chain.
      signature: signMessageWithKey(key.privateKey, message, compressed, this.net.messageMagic),
    };
  }

  /** `source` and the other wallets of its words on its chain: one per account. */
  private utxoSiblings(wallets: WalletEntry[], source: WalletEntry, seedGroup: string): WalletEntry[] {
    return wallets.filter(
      (w) =>
        w.id === source.id ||
        (w.seedGroup === seedGroup &&
          (w.family ?? 'utxo') === 'utxo' &&
          (w.kind ?? 'seed') === 'seed' &&
          w.network === source.network),
    );
  }

  /** Whether a seed wallet on `source`'s chain already shows `address`. The
   *  same words imported again join no group, so utxoSiblings misses them. */
  private utxoShows(wallets: WalletEntry[], source: WalletEntry, address: string): boolean {
    return wallets.some(
      (w) =>
        (w.family ?? 'utxo') === 'utxo' &&
        (w.kind ?? 'seed') === 'seed' &&
        w.network === source.network &&
        w.address === address,
    );
  }

  /** The group a UTXO wallet's further accounts join: its own, or (never
   *  grouped yet) its primary address, lowercased. Needs the open seed only for
   *  an entry with no cached address. */
  private utxoSeedGroupOf(entry: WalletEntry): string {
    return entry.seedGroup ?? (entry.address || this.deriveKey(0, 0, false, entry.account ?? 0).address).toLowerCase();
  }

  /** A further account of `source`'s words on the same chain. The vault record
   *  is COPIED, as for an EVM account: one seed, one ciphertext, one password. */
  private buildUtxoAccountEntry(
    source: WalletEntry,
    id: string,
    account: number,
    address: string,
    seedGroup: string,
  ): WalletEntry {
    return {
      id,
      name: `Account ${account + 1}`,
      network: source.network,
      vault: { ...source.vault },
      createdAt: Date.now(),
      kind: 'seed',
      address,
      passwordless: source.passwordless ?? false,
      ...(source.noSendPassword ? { noSendPassword: true } : {}),
      ...(source.origin ? { origin: source.origin } : {}),
      account,
      seedGroup,
      ...(source.seedId ? { seedId: source.seedId } : {}),
    };
  }

  /** The address types another wallet of the same words may have used. */
  private addedScanTypes(): ScanType[] {
    return [
      ...(this.net.legacyBip44 ? (['legacy'] as const) : []),
      ...(this.net.watchBip49And86 ? WATCHED_PURPOSES : []),
    ];
  }

  /** Whether one address of the open seed has any transaction. Throws when the
   *  server does not answer. */
  private async hasHistory(account: number, change: 0 | 1, index: number, type: ScanType): Promise<boolean> {
    let read: () => Promise<unknown[]>;
    if (typeof type === 'number') {
      const script = deriveWatchedScript(this.requireSeed(), this.net, type, account, change, index);
      read = () => this.provider.getScriptHistory(script);
    } else {
      const { address } = this.deriveKey(index, change, type === 'legacy', account);
      read = () => this.provider.getAddressHistory(address);
    }
    return hasHistory(read);
  }

  /** Whether a later scan would call `account` used, and so look past it:
   *  history on a receive chain of any type within the gap. A type's addresses
   *  are asked together, as the scan asks them. */
  private async accountUsed(account: number): Promise<boolean> {
    for (const type of ['native' as const, ...this.addedScanTypes()]) {
      const reads = Array.from({ length: GAP_LIMIT }, (_, index) => this.hasHistory(account, 0, index, type));
      if ((await Promise.all(reads)).some(Boolean)) return true;
    }
    return false;
  }

  /** Add the next account of the ACTIVE, UNLOCKED UTXO seed wallet and make it
   *  active without locking: the same words, another account in the path. By
   *  BIP-44's rule only behind a last account with history ('account-unused'),
   *  and no further than the scan walks, so a later scan finds every account. */
  async addUtxoAccount(): Promise<{ id: string; account: number }> {
    const since = this.locks;
    if (this.activeFamily !== 'utxo' || this.activeKind === 'pk') throw new Error('not-utxo-seed');
    const before = await this.loadStore();
    const from = this.sessionEntry(before);
    if (!from) throw new Error('no-active-wallet');
    if (!this.seed) throw new Error('locked');
    const highest = (wallets: WalletEntry[], source: WalletEntry) =>
      Math.max(...this.utxoSiblings(wallets, source, this.utxoSeedGroupOf(source)).map((w) => w.account ?? 0));
    const last = highest(before.wallets, from);
    if (last + 1 >= MAX_ACCOUNTS) throw new Error('account-limit-reached');
    let used: boolean;
    try {
      used = await this.accountUsed(last);
    } catch {
      throw new Error('account-check-failed');
    }
    if (!used) throw new Error('account-unused');
    const result = await this.updateStore((store) => {
      const source = this.sessionEntry(store);
      if (!source) throw new Error('no-active-wallet');
      if (!this.seed) throw new Error('locked');
      const seedGroup = this.utxoSeedGroupOf(source);
      // Past the highest, not the count: a deleted account leaves its number free
      // for the scan, never for a second wallet of one account.
      const account = highest(store.wallets, source) + 1;
      // The wallet or its accounts changed while the history was read.
      if (source.id !== from.id || account !== last + 1) return NO_WRITE;
      const id = genWalletId(new Set(store.wallets.map((w) => w.id)));
      const address = this.deriveKey(0, 0, false, account).address;
      source.seedGroup = seedGroup;
      const created = this.buildUtxoAccountEntry(source, id, account, address, seedGroup);
      created.seedId ??= seedIdOf(this.seed);
      store.wallets.push(created);
      store.activeId = id;
      return { created, id, account };
    });
    if (result === NO_WRITE) throw new Error('could not save the account');
    if (since === this.locks) {
      this.activateEntry(result.created);
      this.allowBroadcast = false;
    }
    return { id: result.id, account: result.account };
  }

  /** Every address of the ACTIVE wallet that can hold funds: the receive chain
   *  first (index 0 = primary), then what a discovery scan found in use: the
   *  change chain, then the legacy chains. A pk wallet has exactly one. */
  private async addressSlots(): Promise<AddressSlot[]> {
    if (this.activeKind === 'pk') return [{ change: 0, index: 0 }];
    const entry = this.sessionEntry(await this.loadStore());
    const legacy = this.net.legacyBip44 ? entry?.legacy : undefined;
    const chain = (change: 0 | 1, count: number, type?: 'legacy'): AddressSlot[] =>
      Array.from({ length: Math.min(count, MAX_RECEIVE_ADDRESSES) }, (_, index) => ({
        change,
        index,
        ...(type ? { legacy: true as const } : {}),
      }));
    return [
      ...chain(0, Math.max(1, entry?.addressCount ?? 1)),
      ...chain(1, entry?.changeCount ?? 0),
      ...chain(0, legacy?.receive ?? 0, 'legacy'),
      ...chain(1, legacy?.change ?? 0, 'legacy'),
    ];
  }

  /** The keys of addressSlots(), in its order, so keys[0] is the primary receive
   *  key. Balance reads, UTXO gathering and signing all iterate this list, so a
   *  key listed here is both visible and spendable. Requires the wallet to be
   *  unlocked. */
  private async allKeys(): Promise<DerivedKey[]> {
    if (this.activeFamily === 'evm') throw new Error('allKeys is a UTXO operation');
    return (await this.addressSlots()).map((a) => this.deriveKey(a.index, a.change, a.legacy));
  }

  /** Every address of the ACTIVE wallet, receive chain first in derivation
   *  order, then the used ones elsewhere: change-chain addresses marked
   *  `change: true`, legacy ones `legacy: true` (their `index` is the index ON
   *  THAT CHAIN, so it repeats the receive numbering). */
  async listAddresses(): Promise<{ index: number; address: string; change?: true; legacy?: true }[]> {
    // One account = one address on the EVM family (design decision, evm-engine.md, section 1).
    if (this.activeFamily === 'evm') return [{ index: 0, address: this.evmAddress() }];
    // One primary address on Monero too (subaddresses live in the scanner).
    if (this.activeFamily === 'monero') return [{ index: 0, address: this.getAddress(0) }];
    // One address per NEB account as well.
    if (this.activeFamily === 'neb') return [{ index: 0, address: this.getAddress(0) }];
    return (await this.addressSlots()).map((a) => ({
      index: a.index,
      address: this.deriveKey(a.index, a.change, a.legacy).address,
      ...(a.change ? { change: true as const } : {}),
      ...(a.legacy ? { legacy: true as const } : {}),
    }));
  }

  /**
   * The DerivedKeys of every active-wallet address currently holding a positive
   * balance of `assetName` (e.g. SATORIEVR). Funds can sit on any derived address,
   * so Satori pool staking must register ALL of them — this gives the caller the
   * exact keys to sign each per-address challenge with.
   *
   * Requires the wallet to be UNLOCKED (allKeys() throws when locked). Reuses the
   * watch-only provider's per-address asset-balance read; addresses whose balance
   * read fails are skipped (best-effort, never throws for one bad address). Order
   * follows derivation (primary first).
   */
  async keysHoldingAsset(assetName: string): Promise<DerivedKey[]> {
    const name = normalizeAssetName(assetName);
    const keys = await this.allKeys(); // throws 'Live wallet is locked' when locked
    const held: DerivedKey[] = [];
    for (const key of keys) {
      try {
        const bal = await this.provider.getAssetBalance(key.address, name);
        if (bal > 0) held.push(key);
      } catch {
        // Skip an address whose balance couldn't be read (offline/one bad read);
        // the others still get evaluated.
      }
    }
    return held;
  }

  /**
   * The addresses of one words wallet of a coin chain that the alerts watch
   * (watchedAddresses.ts), for a wallet that opens with nothing asked. null:
   * any other, and one that could not be read.
   *
   * NOTHING OF THIS PAGE'S SESSION OR OF THE STORE CHANGES: the wallet is not
   * activated, unlocked, migrated or written. Its seed is held only while the
   * public halves of its chains are made, and is wiped before any server is
   * asked. A lock ends it.
   */
  async watchedAddresses(walletId: string, connect: (chain: LiveNetworkId) => ElectrumClient): Promise<WatchedAddresses | null> {
    const locks = this.locks;
    const stopped = () => this.locks !== locks;
    try {
      // Not loadStore(): that points the session at what it reads.
      const store = await this.storage.get<LiveWalletsStore>(WALLETS_KEY);
      const entry = store?.wallets.find((w) => w.id === walletId);
      if (!store || !entry || (entry.family ?? 'utxo') !== 'utxo' || (entry.kind ?? 'seed') !== 'seed') return null;
      const chain = this.utxoNetworkOf(entry.network);
      const net = this.netFor(chain);
      const account = entry.account ?? 0;

      const seed = await this.seedWithNothingAsked(store, entry);
      if (!seed) return null;
      let chains: WordsChains;
      try {
        if (stopped()) return null;
        const both = (legacy: boolean) => ({
          receive: publicChain(seed, net, account, 0, legacy),
          change: publicChain(seed, net, account, 1, legacy),
        });
        chains = { ...both(false), ...(net.legacyBip44 ? { legacy: both(true) } : {}) };
      } finally {
        seed.fill(0);
      }
      // Words that do not make this wallet's own first address are not its words.
      if (entry.address && chains.receive(0).address !== entry.address) return null;

      const client = connect(chain);
      try {
        return await walkWatched(
          chains,
          { receive: Math.max(1, entry.addressCount ?? 1), change: entry.changeCount ?? 0, legacy: entry.legacy },
          new ElectrumWalletDataProvider(client, { network: net }),
          { gap: GAP_LIMIT, max: MAX_RECEIVE_ADDRESSES, failures: MAX_CONSECUTIVE_READ_FAILURES },
          stopped,
        );
      } finally {
        client.close();
      }
    } catch {
      return null;
    }
  }

  /**
   * The BIP39 seed of a words wallet, the caller's to wipe, where it can be had
   * with nothing asked of the person; else null. That is: the words this session
   * has open (the wallet itself or another account of them); a wallet under the
   * app password while the app is unlocked; a wallet with no password, while the
   * app is unlocked or, with no app password, once the phone's lock let one open.
   * A wallet with its own password that is not the open one is none of these.
   */
  private async seedWithNothingAsked(store: LiveWalletsStore, entry: WalletEntry): Promise<Uint8Array | null> {
    const open = store.wallets.find((w) => w.id === this.activeId);
    const sameWords = (w: WalletEntry) =>
      w.id === entry.id || (!!entry.seedGroup && w.seedGroup === entry.seedGroup && w.network === entry.network);
    if (this.seed && open && sameWords(open)) return Uint8Array.from(this.seed);

    const secret = await this.secretWithNothingAsked(store, entry);
    if (secret === null) return null;
    const { mnemonic, passphrase } = decodeSeedSecret(secret);
    return mnemonicToSeed(mnemonic, passphrase);
  }

  /** What an entry's own vault holds, where it opens with nothing asked of the
   *  person; else null. */
  private async secretWithNothingAsked(store: LiveWalletsStore, entry: WalletEntry): Promise<string | null> {
    if (isVaultRecordV2(entry.vault)) {
      if (!(await this.masterKeyBelongsTo(store))) return null;
      return unlockVaultV2String(entry.vault, this.masterKey!);
    }
    if (!entry.passwordless) return null;
    if (!(store.appKey ? await this.masterKeyBelongsTo(store) : phoneLockPassed())) return null;
    return unlockVaultString(entry.vault, NO_PASSWORD);
  }

  /** Derive one more receive address for the ACTIVE seed wallet (persisted).
   *  Throws for pk wallets (single-address by construction) and at the cap.
   *
   *  PINNED TO THIS PAGE'S WALLET, and it is the one thing here that can cost a
   *  user money. The address handed back is derived from the seed in THIS
   *  session's memory, so the `addressCount` that has to grow is that wallet's.
   *  Resolving "the active wallet" out of the shared store raised the count on
   *  whichever wallet another window had switched to: the wallet that owns the
   *  address shown never learned the address exists, never scans it, and coins
   *  sent there go unseen. The id is pinned before the write and the entry
   *  re-found by that id inside it, so a re-applied mutator cannot drift. */
  async addReceiveAddress(): Promise<{ index: number; address: string }> {
    if (this.activeKind === 'pk' || this.activeFamily === 'evm') throw new Error('single-address-wallet');
    const targetId = await this.sessionWalletId();
    if (!targetId) throw new Error('no-active-wallet');
    const added = await this.updateStore((store) => {
      const entry = store.wallets.find((w) => w.id === targetId);
      if (!entry) throw new Error('no-active-wallet');
      const count = Math.max(1, entry.addressCount ?? 1);
      if (count >= MAX_RECEIVE_ADDRESSES) throw new Error('address-limit-reached');
      const index = count;
      const key = this.deriveKey(index); // requires unlock; throws when locked
      entry.addressCount = count + 1;
      return { index, address: key.address };
    });
    if (added === NO_WRITE) throw new Error('no-active-wallet');
    return added;
  }

  /**
   * GAP-LIMIT DISCOVERY. Walk the receive chain from index 0 asking the server
   * which addresses have on-chain HISTORY, and raise this wallet's
   * `addressCount` to cover the highest used one.
   *
   * This is the fix for "an imported wallet shows a smaller balance than I
   * expect": the wallet only ever derived the addresses it created itself, so a
   * seed that was used elsewhere had funds sitting on indices this wallet had
   * never looked at. Because balance reads, UTXO gathering and coin selection
   * all iterate `addressCount` keys, raising the count is the whole fix -- every
   * newly-covered address becomes visible AND spendable with no other change.
   *
   * The receive chain, then the change chain (a seed used in another wallet has
   * one); on a chain with legacyBip44 the legacy (BIP-44) chains too, and on
   * Bitcoin the watched ones. Zcash has its own walk (discoverZcashAddresses).
   *
   * "Used" means HAS HISTORY, not has a balance: an address that received coins
   * and later spent them all is used, and BIP44's gap rule is defined over
   * history. getAddressHistory() is the cheapest existing read that answers it
   * (one blockchain.scripthash.get_history, tx hashes and heights only) and it
   * is the same call the transaction cache already uses.
   *
   * BOUNDED IN BOTH DIRECTIONS:
   *   - GAP_LIMIT consecutive empty addresses end the scan (the BIP44 rule), and
   *   - MAX_SCAN_INDEX ends it unconditionally, so a hostile or broken server
   *     that answers "used" forever cannot make this loop without end.
   *
   * A FAILED READ IS INCONCLUSIVE, NEVER EMPTY. Counting a failure as empty
   * would let a few dropped responses satisfy the gap and end the scan early,
   * which is precisely how funds stay hidden. So a failure neither advances nor
   * resets the gap counter and can never raise `highestUsedIndex`; it is counted
   * in `failedReads`, and it clears `complete` so the caller can tell the user
   * the answer is a lower bound and offer a re-run. The one exception is a
   * server REFUSING an address as "history too large", which is the server
   * stating that history exists: that counts as used.
   *
   * NEVER LOWERS the count, and never skips an index: BIP44 requires 0..N-1 to
   * all exist, and an address the user created by hand but never used must not
   * be dropped. The store is re-read after the scan so a concurrent
   * addReceiveAddress() cannot be clobbered, and nothing is written at all
   * unless something changes.
   *
   * ACCOUNTS: every account below the highest one held that this device has no
   * wallet for is walked the same way, Account 1 too, unless the scan runs
   * `byItself`. Past the highest, when
   * the scanned account has history, the next one is walked, and on until one
   * has none. Each with history becomes a wallet of its own, in the same seed
   * group.
   *
   * Requires an UNLOCKED wallet (deriving each address needs the seed). A 'pk'
   * wallet is single-address by construction and returns immediately, unchanged.
   */
  async discoverUsedAddresses(opts?: DiscoverAddressesOptions): Promise<AddressScanResult> {
    // Fail before any network round-trip rather than at the first derivation.
    if (!this.isUnlocked()) throw new Error('Live wallet is locked');

    if (this.activeFamily === 'zcash') return this.discoverZcashAddresses(opts);

    if (this.activeKind === 'pk') {
      // One key, one address, no derivation tree: there is nothing to discover.
      return {
        scanned: 0,
        highestUsedIndex: -1,
        addressCountBefore: 1,
        addressCountAfter: 1,
        changeCountBefore: 0,
        changeCountAfter: 0,
        changeScanned: 0,
        ...NOTHING_ADDED,
        usedFurther: 0,
        failedReads: 0,
        complete: true,
      };
    }

    const store = await this.loadStore();
    const entry = this.sessionEntry(store);
    if (!entry) throw new Error('no-active-wallet');
    // The wallet these findings belong to. A scan is seconds long, so the user
    // can switch wallets while it runs; writing this scan's answer onto whatever
    // happens to be active at the end would raise a DIFFERENT seed's count.
    const scannedWalletId = entry.id;
    const addressCountBefore = Math.max(1, entry.addressCount ?? 1);
    const changeCountBefore = Math.max(0, entry.changeCount ?? 0);
    const total = (c?: AddressCounts) => (c?.receive ?? 0) + (c?.change ?? 0);
    const legacyCountBefore = total(entry.legacy);
    const watchedTotal = (e: WalletEntry) => WATCHED_PURPOSES.reduce((n, p) => n + total(e.watched?.[p]), 0);
    const watchedCountBefore = watchedTotal(entry);
    // What this scan derives from. A lock or a switch to other words or another
    // chain mid-scan ends it. A switch between accounts changes neither, so the
    // account is passed to every derivation.
    const seed = this.seed;
    const seedId = seed ? seedIdOf(seed) : undefined; // now: a lock zeroes the seed
    const net = this.net;
    const ownAccount = entry.account ?? 0;
    const lookForAccounts = opts?.accounts ?? true;
    // Names the group a further account joins (utxoSiblings).
    const seedGroup = this.utxoSeedGroupOf(entry);

    let scanned = 0;
    let changeScanned = 0;
    let otherScanned = 0;
    let failedReads = 0;
    let stopped = false; // lost the connection, or the session, before the end
    const sessionMoved = () => this.seed !== seed || this.net !== net;

    // Of the scanned account's own receive chain, for the progress report.
    let receiveHighest = -1;
    const none: ChainScan = { highestUsedIndex: -1, endedOnGapLimit: false };
    // How far this wallet's counts reached, for what is found used past them.
    const shown: Partial<Record<ScanType, AddressCounts>> = {
      native: { receive: addressCountBefore, change: changeCountBefore },
      legacy: entry.legacy ?? { receive: 0, change: 0 },
    };
    let usedFurther = 0;
    // Only a wallet owed a scan keeps answers: one whose reward key moves scans at
    // every unlock and asks all again.
    const owes = !!net.legacyBip44 || entry.widerScanned === false;
    const notes = owes ? this.widerScanNotes(entry, opts?.byItself) : null;

    // One BIP44 chain, walked from index 0 under the gap rule. `change` is the
    // chain: 0 = receive (external), 1 = change (internal).
    const scanChain = async (account: number, change: 0 | 1, type: ScanType = 'native'): Promise<ChainScan> => {
      const ownNative = account === ownAccount && type === 'native';
      const chain = `${account}/${type}/${change}`;
      const past = account === ownAccount ? shown[type]?.[change === 0 ? 'receive' : 'change'] : undefined;
      // true = has history, false = provably empty, null = could not be read.
      const ask = async (index: number): Promise<boolean | null> => {
        let used: boolean;
        try {
          used = await this.hasHistory(account, change, index, type);
        } catch {
          return null;
        }
        await notes?.keep(chain, index, used);
        return used;
      };

      const walk = await walkGap((index) => notes?.known(chain, index) ?? ask(index), {
        gap: GAP_LIMIT,
        last: MAX_SCAN_INDEX,
        failures: MAX_CONSECUTIVE_READ_FAILURES,
        stopped: sessionMoved,
        answered: (used, highestUsedIndex, index) => {
          if (used && past !== undefined && index >= past) usedFurther++;
          if (!ownNative) otherScanned++;
          else if (change === 0) scanned++;
          else changeScanned++;
          if (used === null) failedReads++;
          opts?.onProgress?.({
            scanned: scanned + changeScanned + otherScanned,
            highestUsedIndex: ownNative && change === 0 ? highestUsedIndex : receiveHighest,
          });
        },
      });
      if (walk.cut) stopped = true;
      return walk;
    };

    const added = this.addedScanTypes();

    // Raise an entry's counts to what a walk saw; true when one grew. Never
    // lowers: the cap is put on what was seen, not on what is stored, so a
    // corrupt stored count above it is left alone.
    const raise = (target: WalletEntry, walk: Pick<AccountWalk, 'native' | 'found'>): boolean => {
      let wrote = false;
      const addresses = Math.max(1, target.addressCount ?? 1);
      const capped = Math.min(walk.native.receive, MAX_RECEIVE_ADDRESSES);
      if (capped > addresses) {
        target.addressCount = capped;
        wrote = true;
      }
      const cappedChange = Math.min(walk.native.change, MAX_RECEIVE_ADDRESSES);
      if (cappedChange > Math.max(0, target.changeCount ?? 0)) {
        target.changeCount = cappedChange;
        wrote = true;
      }
      // What was kept, raised by what this scan saw; null when it saw no more.
      const raised = (kept: AddressCounts = { receive: 0, change: 0 }, type: ScanType) => {
        const seen = walk.found.get(type) ?? { receive: 0, change: 0 };
        const next = { receive: Math.max(kept.receive, seen.receive), change: Math.max(kept.change, seen.change) };
        return total(next) > total(kept) ? next : null;
      };
      const legacy = raised(target.legacy, 'legacy');
      if (legacy) {
        target.legacy = legacy;
        wrote = true;
      }
      for (const purpose of WATCHED_PURPOSES) {
        const watched = raised(target.watched?.[purpose], purpose);
        if (watched) {
          target.watched = { ...target.watched, [purpose]: watched };
          wrote = true;
        }
      }
      return wrote;
    };

    const storeOwn = async (native: AddressCounts) => {
      let grew = false;
      await this.updateStore((fresh) => {
        const target = fresh.wallets.find((w) => w.id === scannedWalletId);
        grew = !!target && raise(target, { native, found: new Map() });
        return grew ? (true as const) : NO_WRITE;
      });
      if (grew) opts?.onOwnAddresses?.();
    };

    // Every chain of one account. `probe` is a further account, asked only
    // whether it was ever used: a change chain is read only behind a receive
    // chain with history. That is the rule for the added types everywhere.
    const walkAccount = async (account: number, probe: boolean): Promise<AccountWalk> => {
      const native = await scanChain(account, 0);
      if (!probe) receiveHighest = native.highestUsedIndex;
      // THE CHANGE CHAIN (m/…/1/i). This wallet never sends change there, but a
      // seed that was used in a Core-style desktop wallet has: every payment
      // made from that wallet left its change on the next internal address, so
      // most of an imported balance can sit on this chain. Skipped when the
      // receive scan lost its connection, because that scan's answer is already
      // a lower bound and a second run of dead round-trips adds nothing.
      const wantsChange = probe
        ? native.highestUsedIndex >= 0 && !stopped
        : native.endedOnGapLimit || native.highestUsedIndex >= 0;
      const changeScan = wantsChange ? await scanChain(account, 1) : null;
      const nativeCounts = { receive: native.highestUsedIndex + 1, change: (changeScan?.highestUsedIndex ?? -1) + 1 };
      // What follows is many more reads: the balance does not wait behind them.
      if (!probe) await storeOwn(nativeCounts);
      let complete = native.endedOnGapLimit && (changeScan?.endedOnGapLimit ?? probe);
      let used = native.highestUsedIndex >= 0 || (changeScan?.highestUsedIndex ?? -1) >= 0;
      const found = new Map<ScanType, AddressCounts>();
      for (const type of added) {
        if (stopped) {
          complete = false;
          break;
        }
        const first = await scanChain(account, 0, type);
        const second = first.highestUsedIndex >= 0 && !stopped ? await scanChain(account, 1, type) : none;
        found.set(type, { receive: first.highestUsedIndex + 1, change: second.highestUsedIndex + 1 });
        used ||= first.highestUsedIndex >= 0;
        complete &&= first.endedOnGapLimit && (first.highestUsedIndex < 0 || second.endedOnGapLimit);
      }
      return {
        account,
        native: nativeCounts,
        found,
        used,
        complete,
      };
    };

    const own = await walkAccount(ownAccount, false);
    let complete = own.complete;

    // The other accounts of these words. Below the highest one held, a missing
    // one was removed (or skipped): a scan the person asked for asks it, Account
    // 1 included. Past it, BIP-44: the next one only behind one with history.
    const others: (AccountWalk & { address: string })[] = [];
    if (lookForAccounts) {
      const { wallets } = await this.loadStore();
      const held = new Set(this.utxoSiblings(wallets, entry, seedGroup).map((w) => w.account ?? 0));
      const highest = Math.max(...held);
      for (let account = opts?.byItself ? highest + 1 : 0; account < MAX_ACCOUNTS; account++) {
        if (held.has(account)) continue;
        if (account > highest && !own.used) break;
        if (stopped || sessionMoved()) {
          stopped = true;
          complete = false;
          break;
        }
        const { address } = this.deriveKey(0, 0, false, account);
        const walk = await walkAccount(account, true);
        complete &&= walk.complete;
        if (walk.used) others.push({ ...walk, address });
        else if (account > highest) break;
      }
    }

    // Decided from the store the write is based on: the scan is many round-trips
    // long, and an addReceiveAddress() that landed meanwhile must not be undone.
    // Found BY ID, not by "whichever is active now", per scannedWalletId above.
    let addressCountAfter = addressCountBefore;
    let changeCountAfter = changeCountBefore;
    let legacyCountAfter = legacyCountBefore;
    let watchedCountAfter = watchedCountBefore;
    let accountsAdded = 0;
    await this.updateStore((fresh) => {
      accountsAdded = 0; // the mutation may run again on a conflict
      const freshEntry = fresh.wallets.find((w) => w.id === scannedWalletId);
      if (!freshEntry) return NO_WRITE;
      let wrote = raise(freshEntry, own);
      addressCountAfter = Math.max(1, freshEntry.addressCount ?? 1);
      changeCountAfter = Math.max(0, freshEntry.changeCount ?? 0);
      legacyCountAfter = total(freshEntry.legacy);
      watchedCountAfter = watchedTotal(freshEntry);
      // Every address answered, to the gap or the ceiling: no unlock repeats it.
      const owed = !!net.legacyBip44 || freshEntry.widerScanned === false;
      const answered = owed && lookForAccounts && !stopped && failedReads === 0;
      if (answered && !freshEntry.widerScanned) {
        freshEntry.widerScanned = true;
        delete freshEntry.widerScanRead;
        wrote = true;
      }
      if (others.length > 0) {
        if (!freshEntry.seedGroup) {
          freshEntry.seedGroup = seedGroup;
          wrote = true;
        }
        const held = new Set(this.utxoSiblings(fresh.wallets, freshEntry, seedGroup).map((w) => w.account ?? 0));
        const ids = new Set(fresh.wallets.map((w) => w.id));
        for (const walk of others) {
          if (held.has(walk.account) || this.utxoShows(fresh.wallets, freshEntry, walk.address)) continue;
          const id = genWalletId(ids);
          ids.add(id);
          const created = this.buildUtxoAccountEntry(freshEntry, id, walk.account, walk.address, seedGroup);
          raise(created, walk);
          created.seedId ??= seedId;
          if (owed) created.widerScanned = answered;
          fresh.wallets.push(created);
          accountsAdded++;
          wrote = true;
        }
      }
      return wrote ? (true as const) : NO_WRITE;
    });

    return {
      scanned,
      highestUsedIndex: receiveHighest,
      addressCountBefore,
      addressCountAfter,
      changeCountBefore,
      changeCountAfter,
      changeScanned,
      legacyCountBefore,
      legacyCountAfter,
      watchedCountBefore,
      watchedCountAfter,
      accountsAdded,
      usedFurther,
      failedReads,
      // A gap-limit finish on EVERY chain with every address answered is the only
      // authoritative outcome. The ceiling, a dead connection and a lock leave a lower bound.
      complete: complete && !stopped && failedReads === 0,
    };
  }

  /** The answers an unfinished wider scan keeps on its entry (widerScanRead).
   *  `keep` writes one. `known` gives them back only to a scan that runs by
   *  itself: one the person asks for reads every address. */
  private widerScanNotes(entry: WalletEntry, byItself: boolean | undefined) {
    return {
      known: (chain: string, index: number): boolean | undefined =>
        byItself ? entry.widerScanRead?.[chain]?.[index] : undefined,
      keep: (chain: string, index: number, used: boolean) =>
        this.updateStore((fresh) => {
          const target = fresh.wallets.find((w) => w.id === entry.id);
          // Finished meanwhile by another window: there is nothing to go on to.
          if (!target || target.widerScanned) return NO_WRITE;
          const answers = { ...target.widerScanRead?.[chain], [index]: used };
          target.widerScanRead = { ...target.widerScanRead, [chain]: answers };
          return true as const;
        }),
    };
  }

  /** discoverUsedAddresses for the open Zcash wallet: each chain of its account
   *  under the gap rule, the change chain only if the receive chain was used. The
   *  session's keys grow with the watch list, so what is found can be spent. */
  private async discoverZcashAddresses(opts?: DiscoverAddressesOptions): Promise<AddressScanResult> {
    const rpc = opts?.zcash;
    if (!rpc) throw new Error('A Zcash scan needs the gateway.');
    const keys = this.requireZcashKeys();
    const entry = this.sessionEntry(await this.loadStore());
    if (!entry) throw new Error('no-active-wallet');
    const before: AddressCounts = {
      receive: keys.watch.filter((k) => k.change === 0).length,
      change: keys.watch.filter((k) => k.change === 1).length,
    };
    let scanned = 0;
    const notes = this.widerScanNotes(entry, opts?.byItself);
    const walk = (change: 0 | 1) => {
      const chain = `0/native/${change}`;
      return zcashHighestUsed(rpc, (index) => zcashAddressAt(keys, change, index), {
        gap: GAP_LIMIT,
        max: MAX_RECEIVE_ADDRESSES,
        onAddress: () => {
          scanned++;
          opts?.onProgress?.({ scanned, highestUsedIndex: -1 });
        },
        // A lock or a switch mid-scan: the next unlock goes on with it.
        stopped: () => this.zcashKeys !== keys,
        known: (index) => notes.known(chain, index),
        answered: (index, used) => notes.keep(chain, index, used),
      });
    };
    const receive = await walk(0);
    // A change chain not looked at, because the receive one is empty, has ended.
    const change =
      receive.used >= 0 && !receive.failed ? await walk(1) : { used: -1, failed: false, endedOnGapLimit: true };
    const failed = receive.failed || change.failed;
    const after: AddressCounts = {
      receive: Math.max(before.receive, receive.used + 1),
      change: Math.max(before.change, change.used + 1),
    };
    // A lock or a switch mid-scan has wiped these keys: nothing is written, and
    // the next unlock runs the scan again.
    const open = this.zcashKeys === keys;
    if (open) {
      growZcashKeys(keys, after);
      const watch = zcashWatchFields(keys);
      await this.updateStore((fresh) => {
        const target = fresh.wallets.find((w) => w.id === entry.id);
        if (!target) return NO_WRITE;
        let wrote = false;
        if (keepZcashWatch(target, watch)) {
          target.zcashCounts = after;
          wrote = true;
        }
        if (!failed && !target.widerScanned) {
          target.widerScanned = true;
          delete target.widerScanRead;
          wrote = true;
        }
        return wrote ? (true as const) : NO_WRITE;
      });
    }
    return {
      scanned,
      highestUsedIndex: receive.used,
      addressCountBefore: before.receive,
      addressCountAfter: open ? after.receive : before.receive,
      changeCountBefore: before.change,
      changeCountAfter: open ? after.change : before.change,
      changeScanned: 0,
      ...NOTHING_ADDED,
      usedFurther: null,
      failedReads: failed ? 1 : 0,
      complete: !failed && open && receive.endedOnGapLimit && change.endedOnGapLimit,
    };
  }

  /** Coins on the BIP-49 and BIP-86 addresses the scan found in use, which this
   *  wallet can see and not spend; null when there are none. They are in no
   *  balance, so this is the only place they show. */
  async getWatchedSats(): Promise<bigint | null> {
    if (!this.isUnlocked() || this.activeFamily !== 'utxo' || this.activeKind === 'pk') return null;
    if (!this.net.watchBip49And86) return null;
    const watched = this.sessionEntry(await this.loadStore())?.watched;
    let sats = 0n;
    for (const purpose of WATCHED_PURPOSES) {
      for (const change of [0, 1] as const) {
        const count = watched?.[purpose]?.[change === 0 ? 'receive' : 'change'] ?? 0;
        for (let index = 0; index < Math.min(count, MAX_RECEIVE_ADDRESSES); index++) {
          const script = deriveWatchedScript(this.requireSeed(), this.net, purpose, this.activeAccount, change, index);
          sats += await this.provider.getScriptSats(script);
        }
      }
    }
    return sats > 0n ? sats : null;
  }

  /** True for an unlocked seed wallet the scan owes a look and has never had every
   *  answer for: what is read of it until then is only a part. Owed are a wallet of
   *  Zcash or a legacyBip44 chain, on the addresses the scan added there, so one
   *  imported before it looked there finds its coins by itself, and one marked so
   *  (widerScanned false): words brought in, until a scan of them has ended whole. */
  async scanOwed(): Promise<boolean> {
    if (!this.isUnlocked() || this.activeKind === 'pk') return false;
    const entry = this.sessionEntry(await this.loadStore());
    if (!entry || entry.widerScanned) return false;
    const hasWiderScan = this.activeFamily === 'zcash' || (this.activeFamily === 'utxo' && !!this.net.legacyBip44);
    return hasWiderScan || entry.widerScanned === false;
  }

  /** scanOwed, as an open asks it: the next unlock runs the scan, once. */
  needsWiderScan(): Promise<boolean> {
    return this.scanOwed();
  }

  getProvider(): WalletDataProvider {
    return this.provider;
  }

  /** Drop the current Electrum connection. The next provider request calls
   *  client.connect() again, which re-resolves the live server pool — so this is
   *  how a user's server-pool change (Settings → Network) takes effect. Safe to
   *  call anytime; closing an already-closed client is a no-op. */
  reconnect(): void {
    try {
      this.client.close();
    } catch {
      // ignore — best-effort teardown
    }
  }

  /** Let the next Electrum connect run at once even while the client is
   *  backing off after refused attempts. For user-initiated reads only (a
   *  manual refresh); the periodic poll must keep honouring the backoff. */
  retryConnectionNow(): void {
    this.client.retryNow?.();
  }

  // --- sending (build+sign; broadcast gated) -------------------------------

  /**
   * Effective fee rate (sat/byte) for the ACTIVE chain, policy-clamped.
   *
   * `overrideSatPerByte` (the UI's pick from estimateFeeOptions()) skips the
   * server probe but is clamped IDENTICALLY — no caller-supplied value escapes
   * the chain's [floor, ceiling] band. Otherwise the untrusted server is probed
   * at the 6-block target and its answer clamped; a missing/broken/-1 estimate
   * degrades to the chain's defaultSatPerByte, which the policy tests pin
   * inside the band and above the chain's relay floor (the old global default
   * of 10 sat/byte sat BELOW Evrmore/Ravencoin's measured 1000 relay floor, so
   * a fallback-fee tx there could never have relayed).
   */
  private async feeRate(overrideSatPerByte?: bigint): Promise<bigint> {
    const policy = feePolicyFor(this.net);
    if (overrideSatPerByte !== undefined) return clampFeeRate(overrideSatPerByte, policy);
    try {
      const coinPerKb = await this.client.request<number>(ELECTRUM_METHODS.estimateFee, [6]);
      const satPerByte = serverEstimateToSatPerByte(coinPerKb, this.net.decimals);
      if (satPerByte !== null) return clampFeeRate(satPerByte, policy);
    } catch {
      /* fall through to the chain default */
    }
    return policy.defaultSatPerByte;
  }

  /**
   * Fee OPTIONS for the ACTIVE chain — the UI's data source for a fee-speed
   * picker. Probes the server at FEE_OPTION_TARGET_BLOCKS (2/6/25: fast,
   * normal, slow) and returns each target's effective, policy-clamped rate plus
   * the chain's floor/ceiling/default for display.
   *
   * `differentiated` tells the UI whether a speed choice is REAL: measured
   * 2026-08-14, five of the six chains answer one flat number for every target
   * (only Bitcoin returns a curve), so rendering fast/normal/slow there would
   * offer three identical options. Only offer a picker when it is true; when
   * false, any option (or the chain default) is THE rate. A chosen option's
   * satPerByte is applied by passing it as SendFeeOptions.feeRateSatPerByte to
   * buildEvrSend / buildAssetSend / estimateMaxEvr (it is re-clamped there).
   *
   * NEVER throws: a target whose probe errors or answers -1 degrades to the
   * chain default (marked estimated:false), and a hostile rate is ceiling-
   * clamped, so the UI always gets a usable, bounded set of rates.
   */
  async estimateFeeOptions(): Promise<FeeEstimate> {
    const policy = feePolicyFor(this.net);
    const ratesByTarget = await Promise.all(
      FEE_OPTION_TARGET_BLOCKS.map(async (target): Promise<bigint | null> => {
        try {
          const coinPerKb = await this.client.request<number>(ELECTRUM_METHODS.estimateFee, [target]);
          return serverEstimateToSatPerByte(coinPerKb, this.net.decimals);
        } catch {
          return null; // this target degrades to the chain default
        }
      }),
    );
    return buildFeeEstimate(this.net.chainId, policy, ratesByTarget);
  }

  private toSignable(utxos: ElectrumUtxo[], key: DerivedKey, scriptHex?: string): SignableUtxo[] {
    // The prevout script must match the address's ACTUAL type: a native-segwit
    // wallet's own addresses are bech32, which addressToHash160 cannot decode at
    // all. addressToScript handles both, and the builder routes each input to
    // legacy or BIP143 signing based on exactly these bytes.
    const scriptPubKeyHex = scriptHex ?? bytesToHex(addressToScript(key.address));
    return utxos.map((u) => {
      // Harden against untrusted server data: a float or out-of-safe-range value
      // would throw or silently lose precision before reaching the fee/change
      // math. Reject anything that is not an exact, safe integer number of sats.
      if (!Number.isSafeInteger(u.value)) {
        throw new Error(`Untrusted UTXO value is not a safe integer: ${String(u.value)}`);
      }
      return {
        txid: u.tx_hash,
        vout: u.tx_pos,
        valueSats: BigInt(u.value),
        scriptPubKeyHex,
        privateKey: key.privateKey,
        publicKey: key.publicKey,
      };
    });
  }

  /** What a payment channel is made with (store/channels.ts): the server, the
   *  chain, this wallet's keys and, when asked, the plain coins of them all.
   *  `reach` is reachKeys() for this wallet and no other, `next` keyPast().
   *  Requires the wallet to be unlocked. */
  async channelAccess(): Promise<{
    client: ElectrumClient;
    net: EvrmoreNetwork;
    keys: DerivedKey[];
    coins: () => Promise<SignableUtxo[]>;
    reach: (named: readonly string[]) => Promise<DerivedKey[] | null>;
    next: () => Promise<DerivedKey | null>;
  }> {
    const keys = await this.allKeys();
    return {
      client: this.client,
      net: this.net,
      keys,
      coins: () => this.gatherEvrUtxos(keys),
      reach: (named) => this.reachKeys(named, keys[0]),
      next: () => this.keyPast(keys[0]),
    };
  }

  /** The key of the first receive address past the count, as the count stands:
   *  null for a wallet of one key, or one at the cap. Nothing is written and no
   *  server is asked. `first` is as reachKeys() has it. */
  private async keyPast(first: DerivedKey): Promise<DerivedKey | null> {
    const index = (await this.addressSlots()).filter((a) => !a.change && !a.legacy).length;
    if (this.deriveKey(0).address !== first.address) throw new Error('another wallet is open'); // throws when locked
    if (this.activeKind === 'pk' || index >= MAX_RECEIVE_ADDRESSES) return null;
    return deriveAddress(this.requireSeed(), this.net, this.activeAccount, 0, index);
  }

  /**
   * Raise the wallet's counts to cover the public keys of `named` (lowercase
   * hex) that its next addresses have, and give all its keys; null when it has
   * none of `named`.
   *
   * Another wallet of the same words gives out the key of its first address
   * with NO history, so a scan never finds it, and what was made with that key
   * would be taken for somebody else's. Each chain is looked at for GAP_LIMIT
   * addresses past its count, and past each one found. No server is asked.
   *
   * ONLY for what the person's own records name. What others can send must
   * never come here: every address covered is one more question at each refresh.
   *
   * `first` is the first key of the wallet it is asked for. One locked or left
   * since is an error, and nothing is written to the one that is open then.
   */
  private async reachKeys(named: readonly string[], first: DerivedKey): Promise<DerivedKey[] | null> {
    const wanted = new Set(named);
    const isNamed = (key: Pick<DerivedKey, 'publicKey'>) => wanted.has(bytesToHex(key.publicKey));
    const still = () => {
      if (this.deriveKey(0).address !== first.address) throw new Error('another wallet is open'); // throws when locked
    };
    const targetId = await this.sessionWalletId();
    still();
    await this.updateStore((store) => {
      still();
      if (this.activeKind === 'pk') return NO_WRITE; // one key, one address
      const entry = store.wallets.find((w) => w.id === targetId);
      if (!entry) throw new Error('no-active-wallet');
      const covering = (change: 0 | 1, count: number) => {
        const key = publicChain(this.requireSeed(), this.net, this.activeAccount, change);
        let covered = count;
        for (let index = count; index < Math.min(covered + GAP_LIMIT, MAX_RECEIVE_ADDRESSES); index++) {
          if (isNamed(key(index))) covered = index + 1;
        }
        return covered;
      };
      const before = { receive: Math.max(1, entry.addressCount ?? 1), change: Math.max(0, entry.changeCount ?? 0) };
      const receive = covering(0, before.receive);
      const change = covering(1, before.change);
      if (receive > before.receive) entry.addressCount = receive;
      if (change > before.change) entry.changeCount = change;
      return receive > before.receive || change > before.change ? (true as const) : NO_WRITE;
    });
    const keys = await this.allKeys();
    still();
    return keys.some(isNamed) ? keys : null;
  }

  /** Gather signable EVR UTXOs across ALL of the wallet's addresses. Each UTXO
   *  carries its own address's key + prevout script, so multi-address spends
   *  sign correctly without any txBuilder change. */
  private async gatherEvrUtxos(keys: DerivedKey[]): Promise<SignableUtxo[]> {
    const all: SignableUtxo[] = [];
    let tip: number | null = null;
    for (const key of keys) {
      const sh = addressToElectrumScripthash(key.address);
      const utxos = await electrumListUnspent(this.client, sh);
      all.push(...this.toSignable(utxos, key));
      if (this.net.coinbaseToPubkey !== true) continue;
      // PAY-TO-PUBKEY outputs of the same key (block rewards). Each is treated
      // as a coinbase output: the server does not say which ones are, and a
      // reward spent before COINBASE_MATURITY_BLOCKS is rejected by every
      // node. Holding back a mature non-reward output for the same wait costs
      // nothing but time. If the tip cannot be read the gather FAILS rather
      // than guess which rewards are mature.
      const script = p2pkScript(key.publicKey);
      const rewards = await electrumListUnspent(this.client, scriptToElectrumScripthash(script));
      if (rewards.length === 0) continue;
      if (tip === null) {
        const header = await this.client.request<{ height: number }>(ELECTRUM_METHODS.headersSubscribe, []);
        if (!Number.isSafeInteger(header?.height) || header.height <= 0) throw new Error('tip-height-unavailable');
        tip = header.height;
      }
      const tipHeight = tip;
      const mature = rewards.filter((u) => blocksUntilMature(u.height, tipHeight) === 0);
      all.push(...this.toSignable(mature, key, bytesToHex(script)));
    }
    return all;
  }

  /**
   * The wallet's rewards that are in the balance but cannot be spent yet, on a
   * chain that pays rewards to a bare pubkey. Null on every other chain and
   * when nothing is waiting. Reads the same outputs, under the same maturity
   * rule, as the send path: what this reports as waiting is exactly what a
   * send leaves out.
   */
  async getImmatureRewards(): Promise<ImmatureRewards | null> {
    if (this.net.coinbaseToPubkey !== true) return null;
    const keys = await this.allKeys();
    const outputs: Array<{ value: number; height: number }> = [];
    for (const key of keys) {
      const rewards = await electrumListUnspent(this.client, scriptToElectrumScripthash(p2pkScript(key.publicKey)));
      for (const u of rewards) outputs.push({ value: u.value, height: u.height });
    }
    if (outputs.length === 0) return null;
    const header = await this.client.request<{ height: number }>(ELECTRUM_METHODS.headersSubscribe, []);
    if (!Number.isSafeInteger(header?.height) || header.height <= 0) throw new Error('tip-height-unavailable');
    return summarizeImmatureRewards(outputs, header.height, this.net.targetBlockSeconds ?? null);
  }

  /** Build + sign an EVR payment spending from ALL the wallet's addresses.
   *  Change returns to the primary (index-0) address. Does NOT broadcast. */
  async buildEvrSend(toAddress: string, amountSats: bigint, opts?: SendFeeOptions): Promise<LiveSendPlan> {
    if (amountSats <= 0n) throw new Error('invalid-amount');
    // Reject any recipient that cannot be paid on this chain: what the wallet
    // cannot build a spendable output to would make the funds unspendable.
    if (!canPay(toAddress, this.net)) throw new Error('unsupported-address-type');
    const keys = await this.allKeys();
    const key = keys[0];
    const signable = await this.gatherEvrUtxos(keys);
    const feeRate = await this.feeRate(opts?.feeRateSatPerByte);
    const selection = selectCoins(signable, amountSats, feeRate);
    if ('error' in selection) throw new Error('insufficient-funds');
    // Trustlessly verify the selected inputs' amounts (legacy sighash doesn't
    // commit them) so a lying server can't inflate the real fee. Throws on a lie.
    await verifyInputAmounts(
      this.client,
      selection.inputs.map((u) => ({
        txid: u.txid,
        vout: u.vout,
        valueSats: u.valueSats,
        scriptPubKeyHex: u.scriptPubKeyHex,
        kind: 'evr' as const,
      })),
    );
    // An ordinary address is the builder's to encode. A script's (a shared wallet's) is encoded
    // here, where the chain is known.
    const to = isSpendableAddress(toAddress, this.net) ? { address: toAddress } : { scriptPubKey: lockFor(toAddress, this.net) };
    const built = buildAndSignEvrTx({
      inputs: selection.inputs,
      outputs: [{ ...to, valueSats: amountSats }],
      changeAddress: key.address,
      feeSats: selection.feeSats,
      // Lets the builder assert a segwit input never appears on a legacy chain.
      net: this.net,
    });
    assertFeeSane(built.feeSats, feePolicyFor(this.net));
    return { built, toAddress, amountSats, feeSats: built.feeSats };
  }

  /** Max EVR that can be SENT = (all EVR UTXOs) − network fee to spend them all
   *  into a single output (no change). Returns the sendable amount and that fee,
   *  both in sats. Used by the "Max" button so the user can empty the wallet. */
  async estimateMaxEvr(opts?: SendFeeOptions): Promise<{ maxSats: bigint; feeSats: bigint; totalSats: bigint }> {
    const keys = await this.allKeys();
    const signable = await this.gatherEvrUtxos(keys);
    const totalSats = signable.reduce((acc, u) => acc + u.valueSats, 0n);
    if (totalSats === 0n || signable.length === 0) return { maxSats: 0n, feeSats: 0n, totalSats: 0n };
    const feeRate = await this.feeRate(opts?.feeRateSatPerByte);
    // Fee for a tx spending every UTXO into ONE recipient output (no change).
    // Size from the ACTUAL utxos, not from their count: estimateTxBytes prices
    // every input as legacy p2pkh (148 vB), while a segwit input really costs
    // about 68. On a Max send the fee IS the remainder, so an over-estimate is
    // not a harmless safety margin, it is burnt to miners instead of being sent.
    const feeSats = feeRate * BigInt(estimateSpendVBytes(signable, 1));
    const maxSats = totalSats > feeSats ? totalSats - feeSats : 0n;
    return { maxSats, feeSats, totalSats };
  }

  /**
   * Build + sign an EVRmore asset transfer (e.g. SATORIEVR). Does NOT broadcast.
   *
   * `amountSats` is the asset amount in 1e8 base units (whole units × 1e8), the
   * same base every Evrmore asset uses on-chain regardless of its `divisions`.
   *
   * An asset input is signed over the FULL asset scriptPubKey the chain holds for
   * it, as verifyInputAmounts hands it back: a transfer script for an asset that
   * has moved, the issue, owner or reissue script for one that has not. EVR
   * inputs pay the fee.
   */
  async buildAssetSend(
    toAddress: string,
    assetName: string,
    amountSats: bigint,
    opts?: SendFeeOptions,
  ): Promise<LiveSendPlan> {
    const name = normalizeAssetName(assetName);
    if (amountSats <= 0n) throw new Error('invalid-amount');
    // Asset transfers only exist on Ravencoin-family chains. On a plain chain
    // (no OP_x_ASSET) this path must never build anything: fail loudly here
    // rather than emit a script that chain's consensus does not understand.
    if (!supportsAssets(this.net)) throw new Error('assets-not-supported');
    // Of what can be paid on this chain, an asset goes to an ordinary (P2PKH) address
    // or, on Evrmore, a script's. No asset script is made for a segwit one.
    if (!canPay(toAddress, this.net) || decodeSegwitAddress(toAddress)) throw new Error('unsupported-address-type');

    const keys = await this.allKeys();
    const key = keys[0];

    // Validate the amount respects the asset's divisions (an N-division asset can
    // only move multiples of 10^(8-N) base units).
    const meta = await this.provider.getAssetMeta(name);
    if (!meta || !meta.exists) throw new Error('unknown-asset');
    const step = 10n ** BigInt(8 - meta.decimals);
    if (amountSats % step !== 0n) throw new Error('invalid-amount-precision');

    // Asset inputs from ALL addresses: each carries its own address's full asset
    // scriptPubKey (that address's h160) for signing.
    const assetSignable: SignableUtxo[] = [];
    for (const k of keys) {
      const sh = addressToElectrumScripthash(k.address);
      const h160 = addressToHash160(k.address).hash;
      const assetUtxos = await electrumListUnspent(this.client, sh, name);
      for (const u of assetUtxos) {
        // The server adds every unconfirmed output here, coin and other assets included.
        if (u.asset !== undefined && u.asset !== name) continue;
        if (!Number.isSafeInteger(u.value)) {
          throw new Error(`Untrusted asset UTXO value is not a safe integer: ${String(u.value)}`);
        }
        assetSignable.push({
          txid: u.tx_hash,
          vout: u.tx_pos,
          valueSats: BigInt(u.value),
          // Build the prevout's sighash script with the ACTIVE chain's marker
          // family so it matches the on-chain script byte-for-byte (rvnt on RVN).
          scriptPubKeyHex: bytesToHex(
            buildTransferAssetScriptFromHash160(h160, name, BigInt(u.value), this.net.assetMarkerPrefix),
          ),
          privateKey: k.privateKey,
          publicKey: k.publicKey,
        });
      }
    }

    const byValueDesc = (a: SignableUtxo, b: SignableUtxo) =>
      a.valueSats < b.valueSats ? 1 : a.valueSats > b.valueSats ? -1 : 0;

    // Greedily select asset inputs to cover the amount.
    const assetInputs: SignableUtxo[] = [];
    let assetAcc = 0n;
    for (const u of [...assetSignable].sort(byValueDesc)) {
      assetInputs.push(u);
      assetAcc += u.valueSats;
      if (assetAcc >= amountSats) break;
    }
    if (assetAcc < amountSats) throw new Error('insufficient-asset');
    const assetChangeSats = assetAcc - amountSats;

    // EVR inputs (from all addresses) pay the fee. Grow the selection until EVR
    // covers the (fee-rate × size) estimate, padding for the asset-script outputs.
    const evrSignable = await this.gatherEvrUtxos(keys);
    const feeRate = await this.feeRate(opts?.feeRateSatPerByte);
    const numAssetOuts = assetChangeSats > 0n ? 2 : 1;
    const evrInputs: SignableUtxo[] = [];
    let evrAcc = 0n;
    let feeSats = 0n;
    for (const u of [...evrSignable].sort(byValueDesc)) {
      evrInputs.push(u);
      evrAcc += u.valueSats;
      const bytes =
        estimateTxBytes(assetInputs.length + evrInputs.length, numAssetOuts + 1) + 60 * numAssetOuts;
      feeSats = feeRate * BigInt(bytes);
      if (evrAcc >= feeSats) break;
    }
    if (evrInputs.length === 0 || evrAcc < feeSats) throw new Error('insufficient-evr-for-fee');

    // Trustlessly verify EVERY selected input (asset + EVR) against its authentic
    // prevout — legacy sighash doesn't commit input amounts, so this is what stops
    // a lying server from inflating the real fee. For asset inputs it also binds
    // the claimed asset amount (encoded in the OP_EVR_ASSET script, nValue=0).
    // Throws on a lie.
    const chainScripts = await verifyInputAmounts(
      this.client,
      [
        ...assetInputs.map((u) => ({
          txid: u.txid,
          vout: u.vout,
          valueSats: u.valueSats,
          scriptPubKeyHex: u.scriptPubKeyHex,
          kind: 'asset' as const,
        })),
        ...evrInputs.map((u) => ({
          txid: u.txid,
          vout: u.vout,
          valueSats: u.valueSats,
          scriptPubKeyHex: u.scriptPubKeyHex,
          kind: 'evr' as const,
        })),
      ],
      // Decode asset prevouts as the ACTIVE chain's family: a wrong-chain marker
      // (e.g. an 'evrt' output while sending RVN) fails closed here.
      this.net.assetMarkerPrefix,
    );

    const built = buildAndSignAssetTransfer({
      // The asset inputs lead the list verified above.
      assetInputs: assetInputs.map((u, i) => ({ ...u, scriptPubKeyHex: chainScripts[i] })),
      evrInputs,
      // A script's address: the same lock as for the coin, the asset after it.
      assetOut: isSpendableAddress(toAddress, this.net)
        ? { address: toAddress, assetName: name, amountSats }
        : { scriptPubKey: assetScriptFor(lockFor(toAddress, this.net), name, amountSats) },
      assetChange:
        assetChangeSats > 0n
          ? { address: key.address, assetName: name, amountSats: assetChangeSats }
          : undefined,
      evrChangeAddress: key.address,
      feeSats,
      assetMarkerPrefix: this.net.assetMarkerPrefix,
    });

    assertFeeSane(built.feeSats, feePolicyFor(this.net));
    return { built, toAddress, amountSats, feeSats: built.feeSats, assetName: name, assetDecimals: meta.decimals };
  }

  /** Creating an asset (assetIssuePlan.ts): the asset of that exact name today,
   *  null when the name is free; and the signed transaction for the review.
   *  Neither broadcasts. */
  async assetOnChain(name: string): Promise<AssetOnChain | null> {
    return assetOnChain(this.client, name);
  }

  /** After one was made or changed: its decimals and the rest are read afresh. */
  forgetAssetMeta(name: string): void {
    this.provider.forgetAssetMeta(name);
  }

  async buildIssue(request: IssueRequest): Promise<IssuePlan> {
    const keys = await this.allKeys();
    const coins = await this.gatherEvrUtxos(keys);
    return planIssue({ client: this.client, net: this.net, keys, coins, feeRateSatPerByte: await this.feeRate() }, request);
  }

  /** Verify a password against the stored vault WITHOUT changing session state.
   *  Used to require the wallet password immediately before a broadcast.
   *
   *  For an app-key (v2) wallet the password to prove is the APP password, and
   *  it is genuinely re-derived rather than compared against the master key the
   *  session holds: this gate exists so that a wallet left unlocked on a desk
   *  still cannot be spent from without the password.
   *
   *  `noSendPassword` is the §6 successor of `passwordless` and answers exactly
   *  what `passwordless` answered here before the wallet migrated. */
  async verifyPassword(password: string): Promise<boolean> {
    const store = await this.loadStore();
    const entry = this.sessionEntry(store);
    if (!entry) return false;
    if (isVaultRecordV2(entry.vault)) {
      if (entry.noSendPassword) return true; // the convenience the user chose
      if (!store.appKey) return false; // a v2 vault with no app record: fail closed
      return verifyAppPassword(store.appKey, password);
    }
    if (entry.passwordless) return true; // no password to verify
    try {
      await unlockVaultString(entry.vault, password);
      return true;
    } catch {
      return false;
    }
  }

  /** Broadcast a previously built+signed tx. GATED: throws unless armed, and
   *  single-use — the gate auto-disarms after every attempt so each broadcast
   *  requires a fresh, deliberate arming.
   *
   *  On success: returns the LOCALLY computed txid, after checking that the
   *  server's answer names that same transaction. A server that answers a
   *  DIFFERENT id (or something that is not a txid at all) is not believed in
   *  either direction: its string is never returned, and it is not treated as a
   *  failure either, because a broadcast may well have happened. That case is
   *  routed into the same on-chain check an ambiguous error gets.
   *  On a CLEAN daemon rejection (code 1, "rejected by network rules"): the
   *  outcome is definitively "not sent": rethrown immediately, no polling.
   *  The same words around "already in mempool" or "already in block chain"
   *  mean these bytes are out: success.
   *  On ANY other error (crash, timeout, dropped connection): the outcome is
   *  UNKNOWN, so we poll `blockchain.transaction.get` for the tx by its
   *  LOCALLY computed txid (never a server-supplied one) before deciding. If
   *  it shows up, the send worked: return success. If it never appears, that
   *  is no "not sent" (a lookup that could not ask finds nothing either): the
   *  bytes are kept and UnansweredCoinSendError says it is not known yet.
   *
   *  While this wallet has such a send, the next call settles it first and
   *  hands nothing new over until its fate is known (unansweredSend.ts).
   *  `hold: false` keeps nothing: for a claim of a payment channel, since the
   *  next claim of it spends the same coins, so that both can never go, and
   *  must not find this one sent in its place. */
  async broadcast(rawHex: string, knownTxid?: string, { hold = true } = {}): Promise<string> {
    if (!this.allowBroadcast) throw new BroadcastGatedError();
    // A txid is the hash of the WITNESS-FREE serialization. `rawHex` is what we
    // broadcast, which for a segwit spend INCLUDES the witness, so hashing it
    // here yields the wtxid. Polling for that after an ambiguous broadcast could
    // never find the transaction, so a send that actually landed was reported as
    // "nothing was sent, safe to try again" on every segwit chain, inviting a
    // second real payment.
    //
    // Callers holding a built plan pass its txid, which the builder already
    // computed over the stripped form. Otherwise derive it, but NEVER let that
    // derivation fail the send: the transaction is signed and about to go out,
    // so a parse problem must degrade to the raw hash, not throw.
    const expectedTxid = knownTxid ?? localTxidOf(rawHex); // local, pre-broadcast
    try {
      // Two ways out of the RPC leave the outcome unresolved: an ambiguous error
      // (a crash, a timeout, a dropped connection), and an answer that does not
      // name the transaction we signed. Both converge on the same on-chain
      // check below, so the server's word is never what decides the outcome and
      // its string is never what the user is shown.
      const chainName = this.net.displayName;
      const wallet = `${chainName}:${this.activeId}:${this.activeAccount}`;
      const earlier = await settleUnansweredCoinSend(
        (method, params) => this.client.request(method, params),
        wallet,
        chainName,
        expectedTxid,
      );
      // This press is those same bytes, and they are out: it went, once.
      if (earlier) return earlier;
      let answer: unknown = null;
      try {
        answer = await this.client.request<string>(ELECTRUM_METHODS.txBroadcast, [rawHex]);
      } catch (err) {
        if (saysAlreadyOut(err)) return expectedTxid;
        if (isCleanBroadcastRejection(err)) throw err;
      }
      // The honest case: the server hashed the same bytes and said so. Returns
      // without a single extra request, exactly as before.
      if (broadcastAnswerMatches(answer, expectedTxid)) return expectedTxid;
      const landed = await this.pollForBroadcastOutcome(expectedTxid);
      if (landed) return expectedTxid;
      if (!hold) throw new UnansweredCoinSendError(chainName, expectedTxid);
      return holdUnansweredCoinSend(wallet, chainName, { txid: expectedTxid, rawHex });
    } finally {
      this.allowBroadcast = false;
    }
  }

  /** Resolve an UNKNOWN broadcast outcome by polling for `expectedTxid` on
   *  chain (mempool or block). Returns true the moment it's found; false once
   *  every attempt is exhausted. Never throws. False is "not found", whether
   *  the server knew no such txid or could not be asked: never "not sent". */
  private async pollForBroadcastOutcome(expectedTxid: string): Promise<boolean> {
    for (const delayMs of this.broadcastPollDelaysMs) {
      await sleep(delayMs);
      try {
        await this.client.request<string>(ELECTRUM_METHODS.txGet, [expectedTxid]);
        return true; // the tx is known to the network — the broadcast worked
      } catch {
        // Still unknown to this server; keep polling.
      }
    }
    return false;
  }

  /** Fully reset: remove ALL wallets and both the new and legacy storage keys.
   *  The app-password record lives inside the wallet store, so it goes with it,
   *  and lockApp() zeroes the master key that record derived. */
  async reset(): Promise<void> {
    this.lockApp();
    await this.storage.remove(WALLETS_KEY);
    await this.storage.remove(LEGACY_KEY);
    this.activeId = null;
    // The Monero scan caches (IndexedDB, the Monero engine design notes §6.5)
    // are keyed by wallet id, and every id just went with the store: nothing
    // could ever address those rows again, and each one is a wallet's whole
    // encrypted history. The database goes as a whole. Best effort, after the
    // records are gone; a row that could not be dropped is unreadable without
    // the keys anyway.
    try {
      const monero = await loadMoneroModules();
      if (monero) await monero.deleteAllMoneroCaches();
    } catch {
      /* see above */
    }
  }
}

export const SATORI = SATORI_ASSET;
