/**
 * @vitest-environment jsdom
 *
 * Home's line after the move: another wallet of the old app was used, on Evrmore
 * or on Ravencoin.
 * The real move, store, wallet service and app screens, over a scripted server,
 * gone the person's way.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const EVR = 'evrmore-mainnet';
const RVN = 'ravencoin-mainnet';

const hoisted = vi.hoisted(() => ({
  /** Script hashes with history. One address is one hash on both chains, so each is kept with its chain. */
  used: new Set<string>(),
  /** Coins by script hash, on Evrmore, and the transactions they are outputs of. */
  coins: new Map<string, { tx_hash: string; tx_pos: number; height: number; value: number }[]>(),
  raws: new Map<string, string>(),
  /** Chain and script hash of the history reads that get no answer. */
  silent: new Set<string>(),
  /** The chains whose servers answer no history read at all. */
  down: new Set<string>(),
  /** Every history read: its chain, its script hash and the number of the client that asked. */
  asked: [] as { chain: string; hash: string; by: number }[],
  clients: 0,
}));

vi.mock('../../services/chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../../services/chain/electrumClient')>()),
  createElectrumClient: (_servers: unknown, options?: { chainId?: string }) => {
    const chainOf = (id?: string) => (id === 'ravencoin-mainnet' ? id : 'evrmore-mainnet');
    let chain = chainOf(options?.chainId);
    const by = ++hoisted.clients;
    return {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      setPoolChain: (next: string) => {
        chain = chainOf(next);
      },
      request: async (method: string, params: unknown[] = []) => {
        const [key, asset] = params as [string, string | true | undefined];
        const held = chain === 'evrmore-mainnet' ? (hoisted.coins.get(key) ?? []) : [];
        if (method === 'blockchain.scripthash.get_history') {
          hoisted.asked.push({ chain, hash: key, by });
          if (hoisted.down.has(chain) || hoisted.silent.has(`${chain} ${key}`)) throw new Error('socket closed mid-request');
          if (held.length > 0) return held.map((c) => ({ tx_hash: c.tx_hash, height: c.height }));
          return hoisted.used.has(`${chain} ${key}`) ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : [];
        }
        if (method === 'blockchain.scripthash.get_balance') {
          return { confirmed: asset === undefined ? held.reduce((n, c) => n + c.value, 0) : 0, unconfirmed: 0 };
        }
        if (method === 'blockchain.scripthash.listunspent') return typeof asset === 'string' ? [] : held;
        if (method === 'blockchain.transaction.get') return hoisted.raws.get(key);
        if (method === 'blockchain.estimatefee') return 0.0001;
        throw new Error(`unexpected ${method}`);
      },
    };
  },
}));

// Home's line is the Android app's alone (LiveHome.tsx): this is that app.
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeMagicKeys: { read: async () => ({ status: 'none' as const }), finish: async () => {} },
}));

vi.mock('../../services/prices', async (original) => ({
  ...(await original<typeof import('../../services/prices')>()),
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
}));

import { entropyToMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { base58check } from '@scure/base';
import { liveService, useLiveStore } from '../../store/liveStore';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import { addressToScript, deriveAddress, mnemonicToSeed, scriptToElectrumScripthash } from '../../services/chain/keys';
import { evrmoreAddressOfWif, evrmoreAddressOfWords, planMagicImport, runMagicImport } from '../../services/magicImport';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { coherentUtxos } from '../../test/prevout';
import { LiveApp } from './LiveApp';
import { resetMagicUsedLineForTests } from './MagicUsedLine';
import { shortAccountAddress } from './walletGroups';

/** Two phrases BIP39 publishes among its test vectors, never to be funded. */
const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
/** Where WORDS are on Ravencoin: the wallet's own first address, and the first
 *  at Bitcoin's coin type, where the old app kept its Ravencoin. */
const OWN = 'RDjNvZL1TJQ7R8L23jDutdEioQG4eTC38V';
const OLD = 'RV7NLxDC7un7Yp9wRd4xNC9gdnn9HQttus';
const APP_PASSWORD = 'one password for the whole wallet';
/** Single keys made up for this test, never to be funded, as the old app keeps them. */
const wifOf = (byte: number) => base58check(sha256).encode(Uint8Array.from([0x80, ...new Uint8Array(32).fill(byte), 1]));
const WIF = wifOf(0x2a);

const state = () => useLiveStore.getState();
const line = () => screen.queryByTestId('live-used-too');
const says = (name: string) => `${name} was used on Ravencoin too.Open`;

const hashOf = (address: string) => scriptToElectrumScripthash(addressToScript(address));
/** There is history at `address` on Ravencoin, or on Evrmore. */
const usedOnRavencoin = (address: string) => hoisted.used.add(`${RVN} ${hashOf(address)}`);
const usedOnEvrmore = (address: string) => hoisted.used.add(`${EVR} ${hashOf(address)}`);
/** Coins at `address` on Evrmore. */
function fundOnEvrmore(address: string, value: number): void {
  const coin = { tx_hash: 'a'.repeat(64), tx_pos: 0, height: 1, value };
  hoisted.coins.set(hashOf(address), coherentUtxos([coin], hoisted.raws, bytesToHex(addressToScript(address))));
}
const ravencoinOf = async (words: string) => deriveAddress(await mnemonicToSeed(words), RAVENCOIN_MAINNET, 0, 0, 0).address;

/** The first change address of `words` on Evrmore. */
const evrmoreChangeOf = async (words: string) => deriveAddress(await mnemonicToSeed(words), EVRMORE_MAINNET, 0, 1, 0).address;

/** The ids still on the record. */
const recorded = async () => ((await getStorage().get<{ id: string }[]>('magicUsed')) ?? []).map((e) => e.id);
const walletAt = (address: string) => state().wallets.find((w) => w.address === address)!;

/** Time for what was read to be on the screen: said before "there is no line". */
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 100))));

const lineSays = async (name: string) => {
  await vi.waitFor(() => expect(line()?.textContent).toBe(says(name)), { timeout: 30_000 });
};
/** Home is on screen and has no line. */
async function noLine(): Promise<void> {
  await settle();
  expect(screen.getByTestId('live-address')).toBeInTheDocument();
  expect(line()).toBeNull();
}

/** The old app held these words and single keys; this one is installed over it
 *  and opened, and the person sets the app password. */
async function installOver(...words: string[]): Promise<void> {
  await installWith(words);
}

async function installWith(words: string[], wifs: string[] = []): Promise<void> {
  const items = planMagicImport({ mnemonics: JSON.stringify(words), wifs: JSON.stringify(wifs) }).items;
  expect(Object.values(await runMagicImport(liveService(), items))).toEqual(items.map(() => 'moved'));
  render(<LiveApp />);
  await vi.waitFor(() => expect(state().phase).toBe('force-app-password'), { timeout: 30_000 });
  await act(async () => {
    expect((await state().completeForcedAppPassword(APP_PASSWORD)).ok).toBe(true);
    await state().finishForcedAppPassword();
  });
  expect(state().phase).toBe('ready');
  expect(state().address).toBe(evrmoreAddressOfWords(words[0]));
}

/** The app is closed and started again. */
async function nextStart(): Promise<void> {
  cleanup();
  state().stopAutoRefresh();
  await act(async () => state().lock());
  resetMagicUsedLineForTests();
  render(<LiveApp />);
  await act(async () => {
    expect(await state().unlockApp(APP_PASSWORD)).toBe(true);
  });
  await vi.waitFor(() => expect(state().phase).toBe('ready'), { timeout: 30_000 });
}

const askedOn = (chain: string) => hoisted.asked.filter((a) => a.chain === chain).map((a) => a.hash);

/** As the list of chains does it. */
const toChain = (chainId: string) =>
  act(async () => {
    await state().switchChain(chainId);
    expect(state().phase).toBe('ready');
  });
/** As the list of wallets does it. */
const toWallet = (id: string) =>
  act(async () => {
    await state().switchWallet(id);
    expect(state().phase).toBe('ready');
  });

async function tapOpen(address: string): Promise<void> {
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Open' })));
  await vi.waitFor(() => expect([state().phase, state().syncing !== 'switching', state().address]).toEqual(['ready', true, address]), {
    timeout: 30_000,
  });
}

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  resetMagicUsedLineForTests();
  hoisted.used.clear();
  hoisted.coins.clear();
  hoisted.raws.clear();
  hoisted.silent.clear();
  hoisted.down.clear();
  hoisted.asked.length = 0;
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  await state().resetLiveWallet();
});

afterEach(() => {
  state().stopAutoRefresh();
  cleanup();
});

describe('a wallet moved from the old app that was used on Ravencoin', () => {
  it.each([
    ["the wallet's own first address", OWN],
    ["the first at Bitcoin's coin type", OLD],
  ])(
    'is told of on home, for history at %s: its name, no amount, and nothing of the old app',
    async (_where, address) => {
      usedOnRavencoin(address);
      await installOver(WORDS);

      await lineSays('Wallet 1');
      expect(document.body.textContent).not.toMatch(/magic/i);
    },
    240_000,
  );

  it('is named as its Evrmore wallet is now', async () => {
    usedOnRavencoin(OWN);
    await installOver(WORDS);
    await lineSays('Wallet 1');

    await act(async () => void (await state().renameWallet(walletAt(evrmoreAddressOfWords(WORDS)).id, 'Savings')));

    await lineSays('Savings');
  }, 240_000);

  it('is named without its chain when its Evrmore wallet has been removed', async () => {
    usedOnRavencoin(OWN);
    await installOver(WORDS, OTHER_WORDS);
    await lineSays('Wallet 1');
    const gone = walletAt(evrmoreAddressOfWords(WORDS)).id;
    await toWallet(walletAt(evrmoreAddressOfWords(OTHER_WORDS)).id);
    await lineSays('Wallet 1');

    await act(async () => void (await state().removeWallet(gone)));

    expect(state().wallets.map((w) => w.name)).not.toContain('Wallet 1');
    await settle();
    await lineSays('Wallet 1');

    // Another Evrmore wallet takes the name: the one told of stands with its Ravencoin address, its only one.
    const there = walletAt(evrmoreAddressOfWords(OTHER_WORDS)).id;
    await act(async () => void (await state().renameWallet(there, 'Wallet 1')));
    await lineSays(`Wallet 1 (${shortAccountAddress(OWN)})`);
  }, 240_000);

  it('"Open" opens it, and from then on nothing is said of it, at the next start neither', async () => {
    usedOnRavencoin(OWN);
    await installOver(WORDS);
    await lineSays('Wallet 1');

    // From Activity too it lands on the wallet's own tab, as the list of wallets does.
    fireEvent.click(screen.getByTestId('live-tab-activity'));
    await tapOpen(OWN);
    expect(screen.getByTestId('live-tab-panel-assets')).toBeInTheDocument();
    await vi.waitFor(async () => expect(await recorded()).toEqual([]));
    await noLine();
    await toChain('mainnet');
    await noLine();
    await nextStart();
    expect(state().address).toBe(evrmoreAddressOfWords(WORDS));
    await noLine();
  }, 240_000);

  it('opened from the list of chains instead, it is said no more, at the next start neither', async () => {
    usedOnRavencoin(OWN);
    await installOver(WORDS);
    await lineSays('Wallet 1');

    await toChain('ravencoin-mainnet');
    expect(state().address).toBe(OWN);
    await vi.waitFor(async () => expect(await recorded()).toEqual([]));
    await toChain('mainnet');
    await noLine();
    await nextStart();
    await noLine();
  }, 240_000);

  it('opened while its servers were silent, it is not told of when they answer', async () => {
    usedOnRavencoin(OWN);
    hoisted.down.add(RVN);
    await installOver(WORDS);
    await vi.waitFor(() => expect(askedOn(RVN).length).toBeGreaterThan(0));
    await noLine();

    await toChain('ravencoin-mainnet');
    await toChain('mainnet');
    hoisted.down.clear();
    await nextStart();
    await noLine();
  }, 240_000);

  it('of two, one line at a time: the next when the first has been opened, and none on Ravencoin itself', async () => {
    const other = await ravencoinOf(OTHER_WORDS);
    usedOnRavencoin(OWN);
    usedOnRavencoin(other);
    await installOver(WORDS, OTHER_WORDS);
    await lineSays('Wallet 1');

    await tapOpen(OWN);
    // The second is still to be told of, but not to a person who is on Ravencoin.
    await noLine();
    expect(await recorded()).toEqual([walletAt(other).id]);

    await toChain('mainnet');
    await lineSays('Wallet 2');
    await tapOpen(other);
    await noLine();
    await toWallet(walletAt(evrmoreAddressOfWords(WORDS)).id);
    await noLine();
  }, 240_000);
});

describe('a wallet moved from the old app that was used on Evrmore, and is not the one on screen', () => {
  const second = () => evrmoreAddressOfWords(OTHER_WORDS);
  const evrBase = () => state().assets.find((a) => a.name === 'EVR')?.amountBase;
  const saysOnEvrmore = (name: string) => `${name} was used on Evrmore too.Open`;
  const lineIs = async (text: string) => vi.waitFor(() => expect(line()?.textContent).toBe(text), { timeout: 30_000 });

  it('coins in the second phrase alone: home names it, and "Open" shows its coins', async () => {
    fundOnEvrmore(second(), 500 * 100_000_000);
    await installOver(WORDS, OTHER_WORDS);
    expect(evrBase() ?? 0n).toBe(0n);
    await lineIs(saysOnEvrmore('Wallet 2'));

    await tapOpen(second());
    await vi.waitFor(() => expect(evrBase()).toBe(50_000_000_000n), { timeout: 30_000 });
    await noLine();
    await toWallet(walletAt(evrmoreAddressOfWords(WORDS)).id);
    await noLine();
    await nextStart();
    await noLine();
  }, 240_000);

  it('for history at its first change address alone', async () => {
    usedOnEvrmore(await evrmoreChangeOf(OTHER_WORDS));
    await installOver(WORDS, OTHER_WORDS);

    await lineIs(saysOnEvrmore('Wallet 2'));
  }, 240_000);

  it('a single key', async () => {
    usedOnEvrmore(evrmoreAddressOfWif(WIF));
    await installWith([WORDS], [WIF]);

    await lineIs(saysOnEvrmore('Keypair 1'));
    await tapOpen(evrmoreAddressOfWif(WIF));
    await noLine();
  }, 240_000);

  it('not while its server is silent: it is asked again at the next open, and then named', async () => {
    // The receive address answers "nothing", the change address, which was used, answers not at all.
    const change = await evrmoreChangeOf(OTHER_WORDS);
    usedOnEvrmore(change);
    hoisted.silent.add(`${EVR} ${hashOf(change)}`);
    await installOver(WORDS, OTHER_WORDS);
    await vi.waitFor(() => expect(askedOn(EVR)).toContain(hashOf(change)));
    await noLine();

    hoisted.silent.clear();
    await noLine();
    await nextStart();
    await lineIs(saysOnEvrmore('Wallet 2'));
  }, 240_000);

  it('never the wallet on screen', async () => {
    usedOnEvrmore(evrmoreAddressOfWords(WORDS));
    usedOnEvrmore(await evrmoreChangeOf(WORDS));
    await installOver(WORDS, OTHER_WORDS);

    await vi.waitFor(async () => expect(await recorded()).toEqual([]), { timeout: 30_000 });
    await noLine();
  }, 240_000);

  it('opened from the list by hand, it is named no more, at the next start neither', async () => {
    usedOnEvrmore(second());
    await installOver(WORDS, OTHER_WORDS);
    await lineIs(saysOnEvrmore('Wallet 2'));

    await toWallet(walletAt(second()).id);
    await noLine();
    await toWallet(walletAt(evrmoreAddressOfWords(WORDS)).id);
    await noLine();
    await nextStart();
    await noLine();
  }, 240_000);

  it('is not said of the wallet just opened while the disk is still writing it off', async () => {
    // A disk on which the record's write can be held: home reads the record again before it is through.
    class Disk extends MemoryStorageAdapter {
      hold?: Promise<void>;
      override async set(key: string, value: unknown): Promise<void> {
        if (key === 'magicUsed') await this.hold;
        return super.set(key, value);
      }
    }
    const disk = new Disk();
    setStorageForTests(disk);
    usedOnEvrmore(second());
    await installOver(WORDS, OTHER_WORDS);
    await lineIs(saysOnEvrmore('Wallet 2'));

    let written!: () => void;
    disk.hold = new Promise<void>((resolve) => (written = resolve));
    await tapOpen(second());
    await noLine();
    written();
  }, 240_000);

  it('with a name another Evrmore wallet has, stands with the start and end of its address', async () => {
    usedOnEvrmore(second());
    usedOnRavencoin(OWN);
    await installOver(WORDS, OTHER_WORDS);
    await lineIs(saysOnEvrmore('Wallet 2'));
    const [first, other] = [walletAt(evrmoreAddressOfWords(WORDS)).id, walletAt(second()).id];
    const rename = (id: string, name: string) => act(async () => void (await state().renameWallet(id, name)));

    // The one on screen and the one told of are both "Savings".
    await rename(first, 'Savings');
    await rename(other, 'Savings');
    await lineIs(saysOnEvrmore(`Savings (${shortAccountAddress(second())})`));

    // On that one, the first is told of for its Ravencoin: the address is its Evrmore one, as its name is.
    await tapOpen(second());
    await lineSays(`Savings (${shortAccountAddress(evrmoreAddressOfWords(WORDS))})`);

    // A name nobody else has stands alone.
    await rename(other, 'Daily');
    await lineSays('Savings');
  }, 240_000);

  it('before one that was used on Ravencoin', async () => {
    usedOnEvrmore(second());
    usedOnRavencoin(OWN);
    await installOver(WORDS, OTHER_WORDS);
    await lineIs(saysOnEvrmore('Wallet 2'));

    await tapOpen(second());
    await lineSays('Wallet 1');
    await tapOpen(OWN);
    await noLine();
  }, 240_000);
});

describe('nine wallets of the old app', () => {
  it('each is asked about once at the first home: its Evrmore addresses but for the one on screen, and its Ravencoin ones', async () => {
    // BIP39's own test entropy, and two made for this test.
    const phrases = [0x00, 0x7f, 0x80, 0xff, 0x11, 0x22].map((b) => entropyToMnemonic(new Uint8Array(16).fill(b), wordlist));
    await installWith(phrases, [wifOf(1), wifOf(2), wifOf(3)]);
    await vi.waitFor(async () => expect(await recorded()).toEqual([]), { timeout: 60_000 });
    await vi.waitFor(() => expect(state().addressScan.result).not.toBeNull(), { timeout: 60_000 });

    const kept = async (words: string, paths: ReadonlyArray<readonly [0 | 1, boolean]>, network: typeof RAVENCOIN_MAINNET) => {
      const seed = await mnemonicToSeed(words);
      return paths.map(([chain, legacy]) => hashOf(deriveAddress(seed, network, 0, chain, 0, legacy).address));
    };
    // The five wallets of words and three keys not on screen, on Evrmore.
    const changes = await Promise.all(phrases.slice(1).map(evrmoreChangeOf));
    const evrmore = [
      ...[...phrases.slice(1).map((w) => evrmoreAddressOfWords(w)), ...changes].map(hashOf),
      ...[1, 2, 3].map((b) => hashOf(evrmoreAddressOfWif(wifOf(b)))),
    ];
    // All nine on Ravencoin, the words at both coin types.
    const ravencoin = [
      ...(
        await Promise.all(
          phrases.map((w) => kept(w, [[0, false], [0, true], [1, false], [1, true]], RAVENCOIN_MAINNET)),
        )
      ).flat(),
      ...state()
        .wallets.filter((w) => w.kind === 'pk' && w.network === RVN)
        .map((w) => hashOf(w.address)),
    ];
    expect([evrmore.length, ravencoin.length]).toEqual([13, 27]);
    const times = (chain: string, hashes: string[]) => hashes.map((h) => askedOn(chain).filter((a) => a === h).length);
    expect(times(EVR, evrmore)).toEqual(evrmore.map(() => 1));
    expect(times(RVN, ravencoin)).toEqual(ravencoin.map(() => 1));
    // Those who asked about these asked nothing more, the wallet on screen included: 40 in all.
    const lookUps = new Set(
      hoisted.asked.filter((a) => (a.chain === EVR ? evrmore : ravencoin).includes(a.hash)).map((a) => a.by),
    );
    expect(hoisted.asked.filter((a) => lookUps.has(a.by))).toHaveLength(40);
  }, 300_000);
});

describe('nothing is said', () => {
  it('to a person with one old wallet used nowhere else: home is as it was', async () => {
    fundOnEvrmore(evrmoreAddressOfWords(WORDS), 100_000_000);
    await installOver(WORDS);
    await vi.waitFor(async () => expect(await recorded()).toEqual([]));
    await noLine();
  }, 240_000);

  it('when the servers fail, which are asked once for a run of the app', async () => {
    usedOnRavencoin(OWN);
    hoisted.down.add(RVN);
    await installOver(WORDS);
    await vi.waitFor(() => expect(askedOn(RVN).length).toBeGreaterThan(0));
    await noLine();
    expect(state().error).toBeNull();

    // Home is left for Settings and come back to: nothing more is asked in this run.
    hoisted.down.clear();
    const asked = askedOn(RVN).length;
    fireEvent.click(screen.getByTestId('live-settings-btn'));
    expect(screen.queryByTestId('live-address')).toBeNull();
    fireEvent.click(screen.getByTestId('live-tab-assets'));
    await noLine();
    expect(askedOn(RVN).length).toBe(asked);

    // The next run asks again.
    await nextStart();
    await lineSays('Wallet 1');
  }, 240_000);

  it('to a person with no wallet of the old app, and no server is asked', async () => {
    usedOnRavencoin(OWN);
    render(<LiveApp />);
    await act(async () => {
      await state().init();
      await state().importWallet(WORDS, APP_PASSWORD);
    });
    await vi.waitFor(() => expect(state().phase).toBe('ready'), { timeout: 30_000 });
    await noLine();
    expect(askedOn(RVN)).toEqual([]);
    expect(await getStorage().get('magicUsed')).toBeUndefined();
  }, 240_000);
});
