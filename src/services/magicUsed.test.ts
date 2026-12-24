// What is kept of the Evrmore and Ravencoin wallets the move from Magic makes,
// and the look-up of whether any was used: by address alone, with no words,
// password or unlock. The real move, wallet service and storage; only the
// server is scripted.

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Below, "at" is a chain and a script hash: one key's address is one hash on both chains.
const hoisted = vi.hoisted(() => ({
  /** Those with history. */
  used: new Set<string>(),
  /** Those the server answers with a refusal, in its words. */
  refused: new Map<string, string>(),
  /** Those whose read gets no answer. */
  silent: new Set<string>(),
  /** The chains whose servers cannot be reached. */
  down: new Set<string>(),
  /** Held answers, until a test lets them go. */
  held: { value: null as Promise<void> | null },
  /** Every request: what was asked about, and of which servers. */
  asked: [] as { at: string; servers: string[] }[],
}));

vi.mock('./chain/electrumClient', async (original) => {
  const { electrumWssUrl, getElectrumServerPool } = await import('./chain/network');
  return {
    ...(await original<typeof import('./chain/electrumClient')>()),
    // Asks the servers the real client would: the chain's own list, as it is when asked.
    createElectrumClient: (_servers?: unknown, opts?: { chainId?: string }) => {
      let chain = opts?.chainId;
      return {
        connect: async () => {
          if (hoisted.down.has(chain!)) throw new Error('All Electrum servers failed.');
        },
        isConnected: () => false,
        setPoolChain: (next: string) => {
          chain = next;
        },
        close: () => {},
        request: async (method: string, params: unknown[] = []) => {
          const at = `${chain} ${params[0] as string}`;
          hoisted.asked.push({ at, servers: getElectrumServerPool(chain).map(electrumWssUrl) });
          await hoisted.held.value;
          if (method !== 'blockchain.scripthash.get_history') throw new Error(`unexpected ${method}`);
          if (hoisted.silent.has(at)) throw new Error('socket closed mid-request');
          const why = hoisted.refused.get(at);
          if (why) throw new Error(`Electrum error: ${why}`);
          return hoisted.used.has(at) ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : [];
        },
      };
    },
  };
});

import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { secp256k1 } from '@noble/curves/secp256k1';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import { bytesToHex } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
// The app's Base engine, which Daily's key moves into.
vi.mock('./chain/engine', async (original) => ({
  ...(await original<typeof import('./chain/engine')>()),
  loadEvmModules: async () => await import('./chain/evm'),
}));

import { liveService, useLiveStore } from '../store/liveStore';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from './chain/chainParams';
import { addressToElectrumScripthash, deriveAddress, mnemonicToSeed } from './chain/keys';
import { electrumServersStorageKey, setElectrumServers, withGatewayBridgeUrls } from './chain/network';
import { evmAddressOfWords, planMagicImport, runMagicImport, type MagicNote } from './magicImport';
import { forgetMagicUsed, lookUpMagicUsed, magicSatoriOf, magicUsedFound } from './magicUsed';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from './storage';

const b58c = base58check(sha256);

/** A phrase BIP39 publishes among its test vectors, never to be funded. */
const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
/** Its first addresses on Ravencoin: the wallet's own (coin type 175), and the
 *  one at Bitcoin's coin type, where Magic kept its Ravencoin. */
const OWN = 'RDjNvZL1TJQ7R8L23jDutdEioQG4eTC38V';
const MAGIC_RECEIVE = 'RV7NLxDC7un7Yp9wRd4xNC9gdnn9HQttus';
/** Another of BIP39's own test vectors: a second wallet of Magic's. */
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

const addressAt = (version: number, publicKey: Uint8Array) =>
  b58c.encode(Uint8Array.from([version, ...ripemd160(sha256(publicKey))]));
const ofPaths = (version: number, words: string, paths: string[]) =>
  paths.map((path) => addressAt(version, HDKey.fromMasterSeed(mnemonicToSeedSync(words)).derive(`m/44'/${path}/0`).publicKey!));
/** The addresses a wallet of words is asked about, by their paths and not by the wallet's own code. On
 *  Ravencoin: the first receive address at each coin type, then the first change address at each. On
 *  Evrmore: its first receive and first change address. */
const addressesOf = (words: string) => ofPaths(0x3c, words, ["175'/0'/0", "0'/0'/0", "175'/0'/1", "0'/0'/1"]);
const evrmoreOf = (words: string) => ofPaths(0x21, words, ["175'/0'/0", "175'/0'/1"]);
const [EVR_RECEIVE, EVR_CHANGE] = evrmoreOf(WORDS);

/** A single key made up for this test, never to be funded, as Magic keeps it. */
const KEY = Uint8Array.from({ length: 32 }, (_, i) => 0x51 + 3 * i);
const WIF = b58c.encode(Uint8Array.from([0x80, ...KEY, 1]));
/** Its addresses on the two chains, worked out here from the curve. */
const KEY_RAVENCOIN = addressAt(0x3c, secp256k1.getPublicKey(KEY, true));
const KEY_EVRMORE = addressAt(0x21, secp256k1.getPublicKey(KEY, true));

/** The name it is stored under. */
const RECORD = 'magicUsed';
const EVRMORE = EVRMORE_MAINNET.chainId;
const RAVENCOIN = RAVENCOIN_MAINNET.chainId;

const whole = async () => (await getStorage().get<{ chain: string }[]>(RECORD)) ?? [];
/** The entries of the look-up here. One of chain 'base' is for home's line about SATORI (MagicSatoriLine). */
const record = async () => (await whole()).filter((e) => e.chain !== 'base');
/** An address's chain is told by its first letter. */
const chainOf = (address: string) => (address.startsWith('R') ? RAVENCOIN : EVRMORE);
const at = (address: string) => `${chainOf(address)} ${addressToElectrumScripthash(address)}`;
const use = (address: string) => hoisted.used.add(at(address));
const asked = () => hoisted.asked.map((a) => a.at).sort();
const hashes = (...addresses: string[]) => addresses.map(at).sort();
/** All that is asked about for WORDS. */
const ALL = [...evrmoreOf(WORDS), ...addressesOf(WORDS)];

/** `note`: what an earlier open kept of the move, when it got that far. */
async function move(held: Record<string, string> = { mnemonics: JSON.stringify([WORDS]) }, note: MagicNote | null = null) {
  return runMagicImport(liveService(), planMagicImport(held).items, undefined, note);
}
const moveKey = () => move({ wifs: JSON.stringify([WIF]) });

const listed = () => liveService().listWallets();
const onRavencoin = async () => (await listed()).filter((w) => w.network === RAVENCOIN);
const onEvrmore = async () => (await listed()).filter((w) => w.network === 'mainnet');
const remove = async (...wallets: { id: string }[]) => {
  for (const { id } of wallets) await liveService().removeWallet(id);
};
/** What the home screen would be given. */
const found = async () => (await magicUsedFound(await listed())).map((w) => w.id);

/** The disk, which can be made to refuse the record's write, or the read of one key. */
class Disk extends MemoryStorageAdapter {
  full = false;
  noRavencoin = false;
  unreadable: string | null = null;
  override async get<T>(key: string): Promise<T | undefined> {
    if (key === this.unreadable) throw new Error('could not be read');
    return super.get<T>(key);
  }
  override async set(key: string, value: unknown): Promise<void> {
    if (this.full && key === RECORD) throw new Error('QuotaExceededError');
    if (this.noRavencoin && key === 'liveWallets' && (value as { wallets: { network: string }[] }).wallets.some((w) => w.network === RAVENCOIN))
      throw new Error('QuotaExceededError');
    return super.set(key, value);
  }
}
let disk: Disk;

beforeEach(async () => {
  disk = new Disk();
  setStorageForTests(disk);
  hoisted.used.clear();
  hoisted.refused.clear();
  hoisted.silent.clear();
  hoisted.down.clear();
  hoisted.held.value = null;
  setElectrumServers(null, EVRMORE);
  setElectrumServers(null, RAVENCOIN);
  await useLiveStore.getState().resetLiveWallet();
  hoisted.asked.length = 0;
});

describe('what the move keeps of the wallets it makes', () => {
  it('for words: each of its two wallets with its chain and first addresses, and no word', async () => {
    // Magic's text as it may be: spaces the wallet does not keep.
    const untidy = `  ${WORDS.replace(/ /g, '  ')} `;
    expect(await move({ mnemonics: JSON.stringify([untidy]) })).toEqual({ 'words-0': 'moved' });

    const [[evrmore], [ravencoin]] = [await onEvrmore(), await onRavencoin()];
    expect(addressesOf(WORDS).slice(0, 2)).toEqual([OWN, MAGIC_RECEIVE]);
    expect(await record()).toEqual([
      { id: evrmore.id, chain: EVRMORE, addresses: evrmoreOf(WORDS) },
      { id: ravencoin.id, chain: RAVENCOIN, addresses: addressesOf(WORDS) },
    ]);
    // And for the Evrmore one, the words' public address on Base.
    expect((await whole()).filter((e) => e.chain === 'base')).toEqual([
      { id: evrmore.id, chain: 'base', addresses: [evmAddressOfWords(WORDS)] },
    ]);
    for (const word of WORDS.split(' ')) expect(JSON.stringify(await whole())).not.toContain(word);
    // No server is asked in the move.
    expect(hoisted.asked).toEqual([]);
    // Read one after the other, both reads are of the record.
    const asBase = { base: evmAddressOfWords(WORDS), found: false };
    expect([await magicSatoriOf(evrmore), await magicSatoriOf(evrmore)]).toEqual([asBase, asBase]);
  }, 180_000);

  it('for a single key: each wallet with its one address, and no key', async () => {
    expect(await moveKey()).toEqual({ 'wif-0': 'moved' });

    const [[evrmore], [ravencoin]] = [await onEvrmore(), await onRavencoin()];
    expect(await record()).toEqual([
      { id: evrmore.id, chain: EVRMORE, addresses: [KEY_EVRMORE] },
      { id: ravencoin.id, chain: RAVENCOIN, addresses: [KEY_RAVENCOIN] },
    ]);
    // A key has no other addresses that SATORI could lie on.
    expect(await whole()).toHaveLength(2);
    const stored = JSON.stringify(await whole());
    expect(stored).not.toContain(WIF);
    expect(stored.toLowerCase()).not.toContain(bytesToHex(KEY));
  }, 180_000);

  it('for a Ravencoin wallet that could only be made at a later look: kept then, as every other', async () => {
    disk.noRavencoin = true;
    expect(await move()).toEqual({ 'words-0': 'half' });
    expect((await record()).map((e) => e.chain)).toEqual([EVRMORE]);
    disk.noRavencoin = false;

    expect(await move(undefined, { in: ['words-0'], told: 'before', owed: ['words-0'] })).toEqual({ 'words-0': 'already' });

    const [[evrmore], [ravencoin]] = [await onEvrmore(), await onRavencoin()];
    expect(await record()).toEqual([
      { id: evrmore.id, chain: EVRMORE, addresses: evrmoreOf(WORDS) },
      { id: ravencoin.id, chain: RAVENCOIN, addresses: addressesOf(WORDS) },
    ]);
  }, 180_000);

  it("nothing for Daily's key, which was on Base alone", async () => {
    expect(await move({ 'daily.evmPrivateKey': `0x${bytesToHex(KEY)}` })).toEqual({ 'daily-key': 'moved' });
    expect(await record()).toEqual([]);
  }, 180_000);

  it('nothing for a key the note has as in: a wallet taken off stays off', async () => {
    await move();
    expect(await record()).toHaveLength(2);
    for (const { id } of await listed()) await forgetMagicUsed(id);

    expect(await move(undefined, { in: ['words-0'], told: '' })).toEqual({ 'words-0': 'already' });

    expect(await record()).toEqual([]);
  }, 180_000);

  it('at the next open, when the app was closed between the making of the wallets and the record', async () => {
    await move();
    const before = await record();
    await getStorage().remove(RECORD);

    // No note was kept: the move looks at everything again.
    expect(await move()).toEqual({ 'words-0': 'already' });

    expect(before).toHaveLength(2);
    expect(await record()).toEqual(before);
  }, 180_000);

  it('once, when the app was closed after the record and the move runs again', async () => {
    await move();
    const before = await record();

    await move();

    expect(before).toHaveLength(2);
    expect(await record()).toEqual(before);
  }, 180_000);

  it('when it cannot be written, the move is as it was: moved, with both wallets there', async () => {
    disk.full = true;
    expect(await move()).toEqual({ 'words-0': 'moved' });
    expect((await listed()).map((w) => w.network)).toEqual(['mainnet', 'ravencoin-mainnet']);
    expect(await record()).toEqual([]);
  }, 180_000);
});

describe('the look-up of which of them was used', () => {
  it.each([
    ["Ravencoin at Bitcoin's coin type alone", MAGIC_RECEIVE],
    ["Ravencoin's own coin type alone", OWN],
    ["Ravencoin's change address at Bitcoin's coin type alone", addressesOf(WORDS)[3]],
    ["Ravencoin's own change address alone", addressesOf(WORDS)[2]],
    ["Evrmore's first receive address alone", EVR_RECEIVE],
    ["Evrmore's first change address alone", EVR_CHANGE],
  ])('gives the wallet with history on %s, and does not ask about it again', async (_where, address) => {
    await move();
    use(address);
    expect(await found()).toEqual([]);

    await lookUpMagicUsed();

    const [wallet] = chainOf(address) === EVRMORE ? await onEvrmore() : await onRavencoin();
    expect(await found()).toEqual([wallet.id]);
    expect(asked()).toEqual(hashes(...ALL));
    await lookUpMagicUsed();
    expect(hoisted.asked).toHaveLength(6);
  }, 180_000);

  it('gives a single key with history at its address', async () => {
    await moveKey();
    use(KEY_EVRMORE);

    await lookUpMagicUsed();

    expect(await found()).toEqual([(await onEvrmore())[0].id]);
    expect(asked()).toEqual(hashes(KEY_EVRMORE, KEY_RAVENCOIN));
  }, 180_000);

  it('drops a wallet with nothing at any of its addresses for good: no later call asks a server', async () => {
    await move();

    await lookUpMagicUsed();

    expect(await record()).toEqual([]);
    expect(await found()).toEqual([]);
    use(MAGIC_RECEIVE);
    await lookUpMagicUsed();
    expect(hoisted.asked).toHaveLength(6);
  }, 180_000);

  it('leaves the record as it was while the servers fail, throws nothing, and asks again later', async () => {
    await move();
    use(MAGIC_RECEIVE);
    const before = await record();
    hoisted.down.add(EVRMORE).add(RAVENCOIN);

    await expect(lookUpMagicUsed()).resolves.toBeUndefined();

    expect(await record()).toEqual(before);
    expect(await found()).toEqual([]);
    hoisted.down.clear();
    await lookUpMagicUsed();
    expect(await found()).toEqual([(await onRavencoin())[0].id]);
  }, 180_000);

  it.each(ALL)('does not take silence about %s, and nothing at the others, for nothing there', async (address) => {
    await move();
    const before = await record();
    hoisted.silent.add(at(address));

    await lookUpMagicUsed();

    expect(await record()).toEqual(before.filter((e) => e.chain === chainOf(address)));
    hoisted.silent.clear();
    await lookUpMagicUsed();
    expect(await record()).toEqual([]);
  }, 180_000);

  it('takes history at one address for something there, whatever another answers', async () => {
    await move();
    use(MAGIC_RECEIVE);
    hoisted.silent.add(at(OWN));

    await lookUpMagicUsed();

    expect(await found()).toEqual([(await onRavencoin())[0].id]);
  }, 180_000);

  it('takes "history too large" for something there, and any other refusal for no answer', async () => {
    await move();
    const before = await record();
    hoisted.refused.set(at(MAGIC_RECEIVE), 'excessive resource usage');

    await lookUpMagicUsed();

    expect(await record()).toEqual([before[1]]);
    hoisted.refused.set(at(MAGIC_RECEIVE), 'history too large');
    await lookUpMagicUsed();
    expect(await found()).toEqual([(await onRavencoin())[0].id]);
  }, 180_000);

  it("asks each chain's servers as the person has them set, though neither is loaded yet in this run", async () => {
    await move();
    const mine = { [EVRMORE]: ['wss://evrmore.example:50004'], [RAVENCOIN]: ['wss://ravencoin.example:50004'] };
    for (const [chain, list] of Object.entries(mine)) await getStorage().set(electrumServersStorageKey(chain), list);

    await lookUpMagicUsed();

    expect(hoisted.asked).toHaveLength(6);
    for (const { at: asked, servers } of hoisted.asked) {
      const chain = asked.split(' ')[0];
      expect(servers).toEqual(withGatewayBridgeUrls(mine[chain as typeof EVRMORE], chain));
    }
  }, 180_000);

  it('keeps each answer of two wallets, and gives those on Evrmore first', async () => {
    await move({ mnemonics: JSON.stringify([WORDS, OTHER_WORDS]) });
    const other = deriveAddress(await mnemonicToSeed(OTHER_WORDS), RAVENCOIN_MAINNET, 0, 0, 0, true).address;
    use(MAGIC_RECEIVE);
    use(other);
    use(evrmoreOf(OTHER_WORDS)[0]);

    await lookUpMagicUsed();

    expect(await found()).toEqual([(await onEvrmore())[1].id, ...(await onRavencoin()).map((w) => w.id)]);
  }, 180_000);

  it('asks again when the answer could not be written', async () => {
    await move();
    use(MAGIC_RECEIVE);
    disk.full = true;

    await expect(lookUpMagicUsed()).resolves.toBeUndefined();

    disk.full = false;
    expect(await found()).toEqual([]);
    await lookUpMagicUsed();
    expect(await found()).toEqual([(await onRavencoin())[0].id]);
  }, 180_000);
});

describe('a wallet that is in the app no more', () => {
  it.each([
    ['the person removes its wallets', async () => remove(...(await listed()))],
    ['the app is reset', () => useLiveStore.getState().resetLiveWallet()],
  ])('is not asked about, and nothing of it is kept, once %s', async (_how, go) => {
    await move();
    expect(await record()).toHaveLength(2);
    await go();

    await lookUpMagicUsed();

    expect(hoisted.asked).toEqual([]);
    expect(await whole()).toEqual([]);
  }, 180_000);

  it('goes off the record when it had been found to hold something too', async () => {
    await move();
    use(MAGIC_RECEIVE);
    await lookUpMagicUsed();
    expect(await record()).toHaveLength(1);
    await remove(...(await onRavencoin()));

    await lookUpMagicUsed();

    expect(await record()).toEqual([]);
  }, 180_000);

  it('goes alone: the other one is asked about and kept', async () => {
    await move({ mnemonics: JSON.stringify([WORDS, OTHER_WORDS]) });
    const [, second] = await onRavencoin();
    await remove((await onEvrmore())[0], (await onRavencoin())[0]);
    use(addressesOf(OTHER_WORDS)[0]);

    await lookUpMagicUsed();

    expect(asked()).toEqual(hashes(...evrmoreOf(OTHER_WORDS), ...addressesOf(OTHER_WORDS)));
    expect(await record()).toEqual([{ id: second.id, chain: RAVENCOIN, addresses: addressesOf(OTHER_WORDS), found: true }]);
  }, 180_000);

  it.each([
    ['the list of wallets', 'liveWallets'],
    ['the record', RECORD],
  ])('is not judged while %s cannot be read: nothing asked or taken off, nothing thrown', async (_what, key) => {
    await move();
    const before = await record();
    disk.unreadable = key;

    await expect(lookUpMagicUsed()).resolves.toBeUndefined();

    disk.unreadable = null;
    expect(hoisted.asked).toEqual([]);
    expect(await record()).toEqual(before);
  }, 180_000);
});

describe('taking a wallet off the record', () => {
  it('gives it no more, and takes it off the record', async () => {
    await move();
    use(MAGIC_RECEIVE);
    await lookUpMagicUsed();
    expect(await found()).toHaveLength(1);

    await forgetMagicUsed((await onRavencoin())[0].id);

    expect(await found()).toEqual([]);
    expect(await record()).toEqual([]);
  }, 180_000);

  it('writes nothing for a person with nothing kept', async () => {
    await forgetMagicUsed('some-wallet');
    expect(await getStorage().get(RECORD)).toBeUndefined();
  });

  it('holds when the server answers after it: the answer does not bring the wallet back', async () => {
    await move();
    use(MAGIC_RECEIVE);
    let answer!: () => void;
    hoisted.held.value = new Promise<void>((resolve) => (answer = resolve));
    const looking = lookUpMagicUsed();
    await vi.waitFor(() => expect(hoisted.asked).toHaveLength(6));

    for (const { id } of await listed()) await forgetMagicUsed(id);
    answer();
    await looking;

    expect(await record()).toEqual([]);
  }, 180_000);

  it('never gives a wallet that is no longer in the list', async () => {
    await move();
    use(MAGIC_RECEIVE);
    await lookUpMagicUsed();
    const [wallet] = await onRavencoin();
    expect(await found()).toEqual([wallet.id]);

    await liveService().removeWallet(wallet.id);

    expect(await found()).toEqual([]);
  }, 180_000);
});
