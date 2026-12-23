/**
 * @vitest-environment jsdom
 *
 * Home's line after the move: a wallet of the old app was used on Ravencoin too.
 * The real move, store, wallet service and app screens, over a scripted server,
 * gone the person's way.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const hoisted = vi.hoisted(() => ({
  /** Script hashes with history on Ravencoin. */
  used: new Set<string>(),
  /** The Ravencoin servers answer no history read. */
  down: { value: false },
  /** The script hash of every history read asked of a Ravencoin server. */
  asked: [] as string[],
}));

vi.mock('../../services/chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../../services/chain/electrumClient')>()),
  createElectrumClient: (_servers: unknown, options?: { chainId?: string }) => {
    let chain = options?.chainId;
    return {
      connect: async () => {},
      isConnected: () => true,
      endpoint: () => 'wss://fake',
      close: () => {},
      setPoolChain: (next: string) => {
        chain = next;
      },
      request: async (method: string, params: unknown[] = []) => {
        if (method === 'blockchain.scripthash.get_history') {
          if (chain !== 'ravencoin-mainnet') return [];
          const hash = params[0] as string;
          hoisted.asked.push(hash);
          if (hoisted.down.value) throw new Error('socket closed mid-request');
          return hoisted.used.has(hash) ? [{ tx_hash: 'a'.repeat(64), height: 1 }] : [];
        }
        if (method === 'blockchain.scripthash.get_balance') return { confirmed: 0, unconfirmed: 0 };
        if (method === 'blockchain.scripthash.listunspent') return [];
        throw new Error(`unexpected ${method}`);
      },
    };
  },
}));

vi.mock('../../services/prices', async (original) => ({
  ...(await original<typeof import('../../services/prices')>()),
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
}));

import { liveService, useLiveStore } from '../../store/liveStore';
import { RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import { addressToScript, deriveAddress, mnemonicToSeed, scriptToElectrumScripthash } from '../../services/chain/keys';
import { evrmoreAddressOfWords, planMagicImport, runMagicImport } from '../../services/magicImport';
import { getStorage, MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { LiveApp } from './LiveApp';
import { resetMagicRavencoinLineForTests } from './MagicRavencoinLine';

/** Two phrases BIP39 publishes among its test vectors, never to be funded. */
const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
/** Where WORDS are on Ravencoin: the wallet's own first address, and the first
 *  at Bitcoin's coin type, where the old app kept its Ravencoin. */
const OWN = 'RDjNvZL1TJQ7R8L23jDutdEioQG4eTC38V';
const OLD = 'RV7NLxDC7un7Yp9wRd4xNC9gdnn9HQttus';
const APP_PASSWORD = 'one password for the whole wallet';

const state = () => useLiveStore.getState();
const line = () => screen.queryByTestId('live-ravencoin-too');
const says = (name: string) => `${name} was used on Ravencoin too.Open`;

/** There is history at `address` on Ravencoin. */
const usedOnRavencoin = (address: string) => hoisted.used.add(scriptToElectrumScripthash(addressToScript(address)));
const ravencoinOf = async (words: string) => deriveAddress(await mnemonicToSeed(words), RAVENCOIN_MAINNET, 0, 0, 0).address;

/** The ids still on the record. */
const recorded = async () => ((await getStorage().get<{ id: string }[]>('magicRavencoin')) ?? []).map((e) => e.id);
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

/** The old app held these words; this one is installed over it and opened, and
 *  the person sets the app password. */
async function installOver(...words: string[]): Promise<void> {
  const items = planMagicImport({ mnemonics: JSON.stringify(words) }).items;
  expect(Object.values(await runMagicImport(liveService(), items))).toEqual(words.map(() => 'moved'));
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
  resetMagicRavencoinLineForTests();
  render(<LiveApp />);
  await act(async () => {
    expect(await state().unlockApp(APP_PASSWORD)).toBe(true);
  });
  await vi.waitFor(() => expect(state().phase).toBe('ready'), { timeout: 30_000 });
}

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
  resetMagicRavencoinLineForTests();
  hoisted.used.clear();
  hoisted.down.value = false;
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
    hoisted.down.value = true;
    await installOver(WORDS);
    await vi.waitFor(() => expect(hoisted.asked.length).toBeGreaterThan(0));
    await noLine();

    await toChain('ravencoin-mainnet');
    await toChain('mainnet');
    hoisted.down.value = false;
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

describe('nothing is said', () => {
  it('where no Ravencoin address has history', async () => {
    await installOver(WORDS);
    await vi.waitFor(async () => expect(await recorded()).toEqual([]));
    await noLine();
  }, 240_000);

  it('when the servers fail, which are asked once for a run of the app', async () => {
    usedOnRavencoin(OWN);
    hoisted.down.value = true;
    await installOver(WORDS);
    await vi.waitFor(() => expect(hoisted.asked.length).toBeGreaterThan(0));
    await noLine();
    expect(state().error).toBeNull();

    // Home is left for Settings and come back to: nothing more is asked in this run.
    hoisted.down.value = false;
    const asked = hoisted.asked.length;
    fireEvent.click(screen.getByTestId('live-settings-btn'));
    expect(screen.queryByTestId('live-address')).toBeNull();
    fireEvent.click(screen.getByTestId('live-tab-assets'));
    await noLine();
    expect(hoisted.asked.length).toBe(asked);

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
    expect(hoisted.asked).toEqual([]);
  }, 240_000);
});
