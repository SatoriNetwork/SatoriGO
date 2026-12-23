// What is kept of the Ravencoin wallets the move from Magic makes, and the
// look-up of whether Magic left anything on them: by address alone, with no
// words, password or unlock. The real move, wallet service and storage; only the
// server is scripted.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  /** Script hashes with history. */
  used: new Set<string>(),
  /** Script hashes the server answers with a refusal, in its words. */
  refused: new Map<string, string>(),
  /** Script hashes whose read gets no answer. */
  silent: new Set<string>(),
  /** No server can be reached. */
  down: { value: false },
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
          if (hoisted.down.value) throw new Error('All Electrum servers failed.');
        },
        isConnected: () => false,
        setPoolChain: (next: string) => {
          chain = next;
        },
        close: () => {},
        request: async (method: string, params: unknown[] = []) => {
          const at = params[0] as string;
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
import { bytesToHex } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import { liveService, useLiveStore } from '../store/liveStore';
import { RAVENCOIN_MAINNET } from './chain/chainParams';
import { addressToElectrumScripthash, deriveAddress, mnemonicToSeed } from './chain/keys';
import { electrumServersStorageKey, setElectrumServers, withGatewayBridgeUrls, defaultServerUrlsFor } from './chain/network';
import { planMagicImport, runMagicImport } from './magicImport';
import { forgetMagicRavencoin, lookUpMagicRavencoin, magicRavencoinFound } from './magicRavencoin';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from './storage';

/** A phrase BIP39 publishes among its test vectors, never to be funded. */
const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
/** Its first addresses on Ravencoin: the wallet's own (coin type 175), and the
 *  one at Bitcoin's coin type, where Magic kept its Ravencoin. */
const OWN = 'RDjNvZL1TJQ7R8L23jDutdEioQG4eTC38V';
const MAGIC_RECEIVE = 'RV7NLxDC7un7Yp9wRd4xNC9gdnn9HQttus';
/** Another of BIP39's own test vectors: a second wallet of Magic's. */
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';

/** A single key made up for this test, never to be funded, as Magic keeps it. */
const KEY = Uint8Array.from({ length: 32 }, (_, i) => 0x51 + 3 * i);
const b58c = base58check(sha256);
const WIF = b58c.encode(Uint8Array.from([0x80, ...KEY, 1]));
/** Its address on Ravencoin, worked out here from the curve. */
const KEY_RAVENCOIN = b58c.encode(Uint8Array.from([0x3c, ...ripemd160(sha256(secp256k1.getPublicKey(KEY, true)))]));

/** The name it is stored under. */
const RECORD = 'magicRavencoin';
const RAVENCOIN = 'ravencoin-mainnet';

const record = async () => (await getStorage().get<unknown[]>(RECORD)) ?? [];
const use = (address: string) => hoisted.used.add(addressToElectrumScripthash(address));
const asked = () => hoisted.asked.map((a) => a.at).sort();
const hashes = (...addresses: string[]) => addresses.map(addressToElectrumScripthash).sort();

async function move(held: Record<string, string> = { mnemonics: JSON.stringify([WORDS]) }) {
  return runMagicImport(liveService(), planMagicImport(held).items);
}
const moveKey = () => move({ wifs: JSON.stringify([WIF]) });

const listed = () => liveService().listWallets();
const onRavencoin = async () => (await listed()).filter((w) => w.network === RAVENCOIN);
/** What the home screen would be given. */
const found = async () => (await magicRavencoinFound(await listed())).map((w) => w.id);

/** The disk, which can be made to refuse the record's write. */
class Disk extends MemoryStorageAdapter {
  full = false;
  override async set(key: string, value: unknown): Promise<void> {
    if (this.full && key === RECORD) throw new Error('QuotaExceededError');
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
  hoisted.down.value = false;
  hoisted.held.value = null;
  setElectrumServers(null, RAVENCOIN);
  await useLiveStore.getState().resetLiveWallet();
  hoisted.asked.length = 0;
});

describe("what the move keeps of the Ravencoin wallets it makes", () => {
  it('for words: the wallet, its first address and the first at coin type 0, and no word', async () => {
    // Magic's text as it may be: spaces the wallet does not keep.
    const untidy = `  ${WORDS.replace(/ /g, '  ')} `;
    expect(await move({ mnemonics: JSON.stringify([untidy]) })).toEqual({ 'words-0': 'moved' });

    const [wallet] = await onRavencoin();
    expect(await record()).toEqual([{ id: wallet.id, addresses: [OWN, MAGIC_RECEIVE] }]);
    for (const word of WORDS.split(' ')) expect(JSON.stringify(await record())).not.toContain(word);
    // No server is asked in the move.
    expect(hoisted.asked).toEqual([]);
  }, 180_000);

  it('for a single key: the wallet and its one address, and no key', async () => {
    expect(await moveKey()).toEqual({ 'wif-0': 'moved' });

    const [wallet] = await onRavencoin();
    expect(await record()).toEqual([{ id: wallet.id, addresses: [KEY_RAVENCOIN] }]);
    const stored = JSON.stringify(await record());
    expect(stored).not.toContain(WIF);
    expect(stored.toLowerCase()).not.toContain(bytesToHex(KEY));
  }, 180_000);

  it('nothing for one that was already there: a wallet taken off stays off', async () => {
    await move();
    expect(await record()).toHaveLength(1);
    await forgetMagicRavencoin((await onRavencoin())[0].id);
    // An open cut short before its note was kept: the move looks at everything again.
    expect(await move()).toEqual({ 'words-0': 'already' });
    expect(await record()).toEqual([]);
  }, 180_000);

  it('when it cannot be written, the move is as it was: moved, with both wallets there', async () => {
    disk.full = true;
    expect(await move()).toEqual({ 'words-0': 'moved' });
    expect((await listed()).map((w) => w.network)).toEqual(['mainnet', RAVENCOIN]);
    expect(await record()).toEqual([]);
  }, 180_000);
});

describe('the look-up of what Magic left on Ravencoin', () => {
  it.each([
    ["at Bitcoin's coin type alone", MAGIC_RECEIVE],
    ["at Ravencoin's own alone", OWN],
  ])('gives the wallet with history %s, and does not ask about it again', async (_where, address) => {
    await move();
    use(address);
    expect(await found()).toEqual([]);

    await lookUpMagicRavencoin();

    expect(await found()).toEqual([(await onRavencoin())[0].id]);
    expect(asked()).toEqual(hashes(OWN, MAGIC_RECEIVE));
    await lookUpMagicRavencoin();
    expect(hoisted.asked).toHaveLength(2);
  }, 180_000);

  it('gives a single key with history at its address', async () => {
    await moveKey();
    use(KEY_RAVENCOIN);

    await lookUpMagicRavencoin();

    expect(await found()).toEqual([(await onRavencoin())[0].id]);
    expect(asked()).toEqual(hashes(KEY_RAVENCOIN));
  }, 180_000);

  it('drops a wallet with nothing at either address for good: no later call asks a server', async () => {
    await move();

    await lookUpMagicRavencoin();

    expect(await record()).toEqual([]);
    expect(await found()).toEqual([]);
    use(MAGIC_RECEIVE);
    await lookUpMagicRavencoin();
    expect(hoisted.asked).toHaveLength(2);
  }, 180_000);

  it('leaves the record as it was while the server fails, throws nothing, and asks again later', async () => {
    await move();
    use(MAGIC_RECEIVE);
    const before = await record();
    hoisted.down.value = true;

    await expect(lookUpMagicRavencoin()).resolves.toBeUndefined();

    expect(await record()).toEqual(before);
    expect(await found()).toEqual([]);
    hoisted.down.value = false;
    await lookUpMagicRavencoin();
    expect(await found()).toEqual([(await onRavencoin())[0].id]);
  }, 180_000);

  it.each([
    ["the one at coin type 0", MAGIC_RECEIVE],
    ["the wallet's own", OWN],
  ])('does not take silence about %s, and nothing at the other, for nothing there', async (_which, address) => {
    await move();
    const before = await record();
    expect(before).toHaveLength(1);
    hoisted.silent.add(addressToElectrumScripthash(address));

    await lookUpMagicRavencoin();

    expect(await record()).toEqual(before);
    hoisted.silent.clear();
    await lookUpMagicRavencoin();
    expect(await record()).toEqual([]);
  }, 180_000);

  it('takes history at one address for something there, whatever the other answers', async () => {
    await move();
    use(MAGIC_RECEIVE);
    hoisted.silent.add(addressToElectrumScripthash(OWN));

    await lookUpMagicRavencoin();

    expect(await found()).toEqual([(await onRavencoin())[0].id]);
  }, 180_000);

  it('takes "history too large" for something there, and any other refusal for no answer', async () => {
    await move();
    const before = await record();
    hoisted.refused.set(addressToElectrumScripthash(MAGIC_RECEIVE), 'excessive resource usage');

    await lookUpMagicRavencoin();

    expect(await record()).toEqual(before);
    hoisted.refused.set(addressToElectrumScripthash(MAGIC_RECEIVE), 'history too large');
    await lookUpMagicRavencoin();
    expect(await found()).toEqual([(await onRavencoin())[0].id]);
  }, 180_000);

  it("asks the person's own Ravencoin servers, as the wallet does when opened, not yet opened in this run", async () => {
    await move();
    const mine = ['wss://ravencoin.example:50004'];
    await getStorage().set(electrumServersStorageKey(RAVENCOIN), mine);

    await lookUpMagicRavencoin();

    expect(hoisted.asked.map((a) => a.servers)).toEqual([
      withGatewayBridgeUrls(mine, RAVENCOIN),
      withGatewayBridgeUrls(mine, RAVENCOIN),
    ]);
  }, 180_000);

  it("asks Ravencoin's servers where the person has set none", async () => {
    await move();

    await lookUpMagicRavencoin();

    expect(hoisted.asked[0].servers).toEqual(defaultServerUrlsFor(RAVENCOIN));
  }, 180_000);

  it('keeps each answer of two wallets', async () => {
    await move({ mnemonics: JSON.stringify([WORDS, OTHER_WORDS]) });
    const other = deriveAddress(await mnemonicToSeed(OTHER_WORDS), RAVENCOIN_MAINNET, 0, 0, 0, true).address;
    use(MAGIC_RECEIVE);
    use(other);

    await lookUpMagicRavencoin();

    expect(await found()).toEqual((await onRavencoin()).map((w) => w.id));
    expect(await found()).toHaveLength(2);
  }, 180_000);

  it('asks again when the answer could not be written', async () => {
    await move();
    use(MAGIC_RECEIVE);
    disk.full = true;

    await expect(lookUpMagicRavencoin()).resolves.toBeUndefined();

    disk.full = false;
    expect(await found()).toEqual([]);
    await lookUpMagicRavencoin();
    expect(await found()).toEqual([(await onRavencoin())[0].id]);
  }, 180_000);
});

describe('taking a wallet off the record', () => {
  it('gives it no more, and asks nothing about it', async () => {
    await move();
    use(MAGIC_RECEIVE);
    await lookUpMagicRavencoin();
    expect(await found()).toHaveLength(1);

    await forgetMagicRavencoin((await onRavencoin())[0].id);

    expect(await found()).toEqual([]);
    expect(await record()).toEqual([]);
  }, 180_000);

  it('holds when the server answers after it: the answer does not bring the wallet back', async () => {
    await move();
    use(MAGIC_RECEIVE);
    let answer!: () => void;
    hoisted.held.value = new Promise<void>((resolve) => (answer = resolve));
    const looking = lookUpMagicRavencoin();
    await vi.waitFor(() => expect(hoisted.asked).toHaveLength(2));

    await forgetMagicRavencoin((await onRavencoin())[0].id);
    answer();
    await looking;

    expect(await record()).toEqual([]);
  }, 180_000);

  it('never gives a wallet that is no longer in the list', async () => {
    await move();
    use(MAGIC_RECEIVE);
    await lookUpMagicRavencoin();
    const [wallet] = await onRavencoin();
    expect(await found()).toEqual([wallet.id]);

    await liveService().removeWallet(wallet.id);

    expect(await found()).toEqual([]);
  }, 180_000);
});
