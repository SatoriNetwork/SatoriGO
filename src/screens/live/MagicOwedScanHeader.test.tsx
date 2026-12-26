/**
 * @vitest-environment jsdom
 *
 * Home and the header while a wallet has the one scan it is owed: the first balance
 * after the move is a part of the whole, so no amount is shown until the scan is
 * through, and the header says Syncing, never "Synced".
 * The real move, store, wallet service and app screens, over a scripted server.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { bytesToHex } from '@noble/hashes/utils';

const hoisted = vi.hoisted(() => ({
  /** Coins by script hash; an address with coins has history. */
  coins: new Map<string, { tx_hash: string; tx_pos: number; height: number; value: number }[]>(),
  /** The transactions those coins are outputs of, by id. */
  raws: new Map<string, string>(),
  /** Script hashes whose history the server never answers. */
  broken: new Set<string>(),
  /** Script hashes whose history waits until `release` is called. */
  held: new Set<string>(),
  /** The held history reads that are waiting. */
  waiting: [] as (() => void)[],
  /** Script hashes whose balance reads wait, and those waiting, oldest first. */
  heldBalances: new Set<string>(),
  balanceReads: [] as { at: string; answer: () => void }[],
}));

vi.mock('../../services/chain/electrumClient', async (original) => {
  const { scriptedClient, served } = await import('../../test/scriptedServer');
  return {
    ...(await original<typeof import('../../services/chain/electrumClient')>()),
    createElectrumClient: () =>
      scriptedClient(async (method, params = []) => {
        // An answer takes a moment, as over a network: the screen draws between them.
        await new Promise((r) => setTimeout(r, 1));
        const [key, asset] = params as [string, string | true | undefined];
        // As it was when asked: a read held back answers with that.
        const coins = hoisted.coins.get(key);
        if (method === 'blockchain.scripthash.get_history') {
          if (hoisted.held.has(key)) await new Promise<void>((resolve) => hoisted.waiting.push(resolve));
          if (hoisted.broken.has(key)) throw new Error('socket closed mid-request');
        }
        // The wallet's balance read is this list of coins.
        if (method === 'blockchain.scripthash.listunspent' && typeof asset !== 'string' && hoisted.heldBalances.has(key)) {
          await new Promise<void>((answer) => hoisted.balanceReads.push({ at: key, answer }));
        }
        // The tip: without it the wallet is offline.
        if (method === 'blockchain.headers.subscribe') return { height: 1 };
        return served(method, params, coins, hoisted.raws);
      }),
  };
});

// Home's line is the Android app's alone (LiveHome.tsx): this is that app.
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  nativeMagicKeys: (await import('../../test/noMagicKeys')).noMagicKeys,
}));

vi.mock('../../services/prices', async (original) => (await import('../../test/scriptedServer')).withNoPrices(await original<object>()));

import { liveService, useLiveStore } from '../../store/liveStore';
import { SyncStatusPill } from '../../components/SyncStatusPill';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import { addressToScript, deriveAddress, mnemonicToSeed, scriptToElectrumScripthash } from '../../services/chain/keys';
import { evrmoreAddressOfWords, planMagicImport, runMagicImport } from '../../services/magicImport';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { coherentUtxos } from '../../test/prevout';
import { unreadAmount } from './firstLoad';
import { LiveApp } from './LiveApp';
import { resetMagicUsedLineForTests } from './MagicUsedLine';
import { PartialBalanceNote } from './PartialBalanceNote';

/** Phrases BIP39 publishes among its test vectors, never to be funded. */
const WORDS =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const OTHER_WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const APP_PASSWORD = 'one password for the whole wallet';
const COIN = 100_000_000;

const state = () => useLiveStore.getState();

const addressOf = async (index: number) =>
  deriveAddress(await mnemonicToSeed(WORDS), EVRMORE_MAINNET, 0, 0, index).address;
const scriptHashOf = (address: string) => scriptToElectrumScripthash(addressToScript(address));

function fund(address: string, value: number, txid: string) {
  const script = addressToScript(address);
  const coin = coherentUtxos(
    [{ tx_hash: txid.repeat(64), tx_pos: 0, height: 1, value }],
    hoisted.raws,
    bytesToHex(script),
  )[0];
  hoisted.coins.set(scriptHashOf(address), [coin]);
}

/** 1.01 EVR on the first address and 320 on the next, as after two receipts in the old app. */
async function fundBoth() {
  fund(await addressOf(0), 1.01 * COIN, 'a');
  fund(await addressOf(1), 320 * COIN, 'b');
}

/** WORDS on Ravencoin at Bitcoin's coin type, where the old app kept it. */
const oldRavencoin = async (index: number) =>
  deriveAddress(await mnemonicToSeed(WORDS), RAVENCOIN_MAINNET, 0, 0, index, true).address;
/** A read only the scan makes: held, the scan is under way. */
const holdTheScan = async () => hoisted.held.add(scriptHashOf(await addressOf(10)));
const scanIsHeld = () => vi.waitFor(() => expect(hoisted.waiting).not.toHaveLength(0), { timeout: 30_000 });
const release = () => {
  hoisted.held.clear();
  hoisted.waiting.splice(0).forEach((go) => go());
};
/** The balance reads of one address that are waiting. */
const waitingBalances = (address: string) => hoisted.balanceReads.filter((r) => r.at === scriptHashOf(address));
const balanceIsAsked = (address: string, times = 1) =>
  vi.waitFor(() => expect(waitingBalances(address).length).toBeGreaterThanOrEqual(times), { timeout: 30_000 });
/** The server answers the oldest of them, or all of them. */
function answerBalances(address: string, which: 'oldest' | 'all' = 'all') {
  for (const read of waitingBalances(address).slice(0, which === 'oldest' ? 1 : undefined)) {
    hoisted.balanceReads.splice(hoisted.balanceReads.indexOf(read), 1);
    read.answer();
  }
}
/** Time for what an answer brings to be on the screen. */
const settle = () => new Promise((r) => setTimeout(r, 200));

/** What the person sees: the balance, the header's dot and its words. */
function seen(): string {
  const balance = screen.queryByTestId('live-balance-hero')?.textContent ?? '';
  const dot = screen.queryByTestId('live-led')?.dataset.state ?? '';
  const words = screen.queryByTestId('sync-status')?.textContent ?? '';
  return `${balance} | ${dot} | ${words}`;
}
const syncing = (balance: string) => `${balance} | syncing | Syncing…`;
const synced = (balance: string) => `${balance} | connected | `;

/** Every different thing seen, in order. */
const noted: string[] = [];
const watcher = new MutationObserver(() => {
  const now = seen();
  if (now !== noted.at(-1)) noted.push(now);
});
/** Every time this part of the balance was on screen. */
const partial = (balance: string) => noted.filter((s) => s.startsWith(`${balance} |`));
/** No amount: what stands there is the grey placeholder. */
const UNREAD = '';

const sees = (expected: string) => vi.waitFor(() => expect(seen()).toBe(expected), { timeout: 30_000 });

/** The old app held these words; this one is installed over it and opened, and the person sets the app password. */
async function moveAndOpen(...phrases: string[]): Promise<void> {
  const words = phrases.length > 0 ? phrases : [WORDS];
  const items = planMagicImport({ mnemonics: JSON.stringify(words) }).items;
  expect(Object.values(await runMagicImport(liveService(), items))).toEqual(words.map(() => 'moved'));
  render(<LiveApp />);
  await vi.waitFor(() => expect(state().phase).toBe('force-app-password'), { timeout: 30_000 });
  watcher.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  expect((await state().setAppPassword(APP_PASSWORD)).ok).toBe(true);
  await state().finishForcedAppPassword();
  expect(state().phase).toBe('ready');
}

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  hoisted.coins.clear();
  hoisted.raws.clear();
  hoisted.broken.clear();
  hoisted.held.clear();
  hoisted.waiting.length = 0;
  hoisted.heldBalances.clear();
  hoisted.balanceReads.length = 0;
  noted.length = 0;
  resetMagicUsedLineForTests();
  vi.stubGlobal('fetch', async () => {
    throw new Error('offline');
  });
  await state().resetLiveWallet();
});

afterEach(() => {
  if (process.env.NOTED) process.stdout.write(`NOTED ${expect.getState().currentTestName}\n  ${noted.join('\n  ')}\n`);
  watcher.disconnect();
  release();
  hoisted.heldBalances.clear();
  hoisted.balanceReads.splice(0).forEach((read) => read.answer());
  state().stopAutoRefresh();
  cleanup();
  vi.restoreAllMocks();
});

/** The two wallets the move makes of the words, each holding more than its first read shows. */
const MOVED = [
  {
    where: 'Evrmore, coins on a later address',
    funded: fundBoth,
    onlyTheScanReads: () => addressOf(10),
    open: async () => {},
    part: '1.01EVR',
    whole: '321.01EVR',
  },
  {
    where: "Ravencoin, coins where the old app kept them alone, opened by home's line",
    funded: async () => {
      fund(await oldRavencoin(0), 1.01 * COIN, 'c');
      fund(await oldRavencoin(1), 320 * COIN, 'd');
    },
    onlyTheScanReads: () => oldRavencoin(10),
    open: async () => {
      const line = () => screen.queryByTestId('live-used-too')?.textContent;
      await vi.waitFor(() => expect(line()).toBe('Wallet 1 was used on Ravencoin too.Open'), { timeout: 30_000 });
      fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    },
    part: '0RVN',
    whole: '321.01RVN',
  },
];

/** Every amount drawn from here on: the big figure, the coin's row, the value. */
function amountsDrawn(coin: string) {
  const texts = new Set<string>();
  const observer = new MutationObserver(() => {
    for (const id of ['live-balance-hero', `live-balance-${coin}`, 'total-balance']) {
      const text = screen.queryByTestId(id)?.textContent;
      if (text) texts.add(text);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  return { all: () => [...texts].sort(), stop: () => observer.disconnect() };
}
/** The open wallet's part is summed, and none of it is drawn. */
async function showsNoPart(coin: string, amounts: ReturnType<typeof amountsDrawn>) {
  await vi.waitFor(() => expect(state().assets[0]?.amountBase).toBe(BigInt(1.01 * COIN)), { timeout: 30_000 });
  await vi.waitFor(() => expect(state().lastSyncAt).not.toBeNull(), { timeout: 30_000 });
  useLiveStore.setState({ prices: { [coin]: 2 } });
  await settle();
  expect(amounts.all()).toEqual([]);
  expect(seen()).toBe(syncing(UNREAD));
  expect(document.querySelector('.hero .skeleton')).not.toBeNull();
  expect(unreadAmount(state())).toBe('Loading…');
}
/** And the whole, once the second address has answered. */
async function showsTheWhole(coin: string, amounts: ReturnType<typeof amountsDrawn>) {
  release();
  await sees(synced(`321.01${coin}`));
  expect(screen.getByTestId(`live-balance-${coin}`).textContent).toBe('321.01');
  expect(screen.getByTestId('total-balance').textContent).toBe('$642.02');
  expect(amounts.all()).toEqual(['$642.02', '321.01', `321.01${coin}`]);
  amounts.stop();
}

/** The screens, from the first of them, with every change of what is seen noted. */
async function openTheApp() {
  render(<LiveApp />);
  await vi.waitFor(() => expect(state().phase).toBe('onboarding'), { timeout: 30_000 });
  watcher.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
}

describe('no part of the balance while the wallet is still looking for its addresses', () => {
  it('shows none after a restore from a phrase while the second address has not answered', async () => {
    await fundBoth();
    hoisted.held.add(scriptHashOf(await addressOf(1)));
    await openTheApp();
    const amounts = amountsDrawn('EVR');

    await state().importWallet(WORDS, APP_PASSWORD, 'Restored');
    await scanIsHeld();
    await showsNoPart('EVR', amounts);

    await showsTheWhole('EVR', amounts);
  }, 180_000);

  it('shows none after the same phrase is added on a second network', async () => {
    const seed = await mnemonicToSeed(WORDS);
    const ravencoin = (index: number) => deriveAddress(seed, RAVENCOIN_MAINNET, 0, 0, index).address;
    await openTheApp();
    await state().importWallet(WORDS, APP_PASSWORD, 'Restored');
    await vi.waitFor(() => expect(state().addressScan.result?.complete).toBe(true), { timeout: 30_000 });
    await sees(synced('0EVR'));
    // Only now: these words have the same scripts on both chains.
    fund(ravencoin(0), 1.01 * COIN, 'c');
    fund(ravencoin(1), 320 * COIN, 'd');
    hoisted.held.add(scriptHashOf(ravencoin(1)));
    const amounts = amountsDrawn('RVN');
    noted.length = 0;

    expect(await state().enableChain('ravencoin-mainnet', APP_PASSWORD)).toEqual({ ok: true });
    await scanIsHeld();
    await showsNoPart('RVN', amounts);

    await showsTheWhole('RVN', amounts);
    expect(partial('1.01RVN')).toEqual([]);
  }, 180_000);
  it('shows none in the figure, the row or the value while the second address has not answered', async () => {
    await fundBoth();
    hoisted.held.add(scriptHashOf(await addressOf(1)));
    const amounts = amountsDrawn('EVR');
    await moveAndOpen();
    await scanIsHeld();
    await showsNoPart('EVR', amounts);

    await showsTheWhole('EVR', amounts);
  }, 180_000);

  it('keeps the whole amount when a read of the first address alone comes back last', async () => {
    await fundBoth();
    await holdTheScan();
    await moveAndOpen();
    await scanIsHeld();
    await vi.waitFor(() => expect(state().lastSyncAt).not.toBeNull(), { timeout: 30_000 });

    const first = await addressOf(0);
    hoisted.heldBalances.add(scriptHashOf(first));
    const poll = state().refresh({ silent: true });
    await balanceIsAsked(first);
    release();
    await balanceIsAsked(first, 3);
    hoisted.heldBalances.clear();
    // Every read but the poll's is answered; the poll's comes last.
    const late = waitingBalances(first)[0];
    for (const read of waitingBalances(first).slice(1)) read.answer();
    hoisted.balanceReads.length = 0;
    await sees(synced('321.01EVR'));

    late.answer();
    await poll;
    await settle();

    expect(seen()).toBe(synced('321.01EVR'));
  }, 180_000);
});

describe('the header while a moved wallet has its owed scan', () => {
  it.each(MOVED)(
    'says Syncing from the first balance to the whole one, on home and on the other headers: $where',
    async ({ funded, onlyTheScanReads, open, part, whole }) => {
      await funded();
      hoisted.held.add(scriptHashOf(await onlyTheScanReads()));
      await moveAndOpen();
      await open();
      await scanIsHeld();
      // The history of what is shown has been read: nothing else is under way.
      await vi.waitFor(() => expect(state().lastSyncAt).not.toBeNull(), { timeout: 30_000 });
      await sees(syncing(UNREAD));
      render(<SyncStatusPill />);
      expect(screen.getByTestId('live-sync-pill').textContent).toBe('Syncing…');

      release();

      await sees(synced(whole));
      expect(screen.getByTestId('live-sync-pill').textContent).toBe('Synced');
      expect(partial(part)).toEqual([]);
    },
    180_000,
  );

  it('says so when a read begun before the scan found the addresses comes back after it', async () => {
    await fundBoth();
    await holdTheScan();
    await moveAndOpen();
    await scanIsHeld();
    await vi.waitFor(() => expect(state().lastSyncAt).not.toBeNull(), { timeout: 30_000 });

    // The 20 second poll, with the first address alone, waits for the balance.
    const first = await addressOf(0);
    hoisted.heldBalances.add(scriptHashOf(first));
    const poll = state().refresh({ silent: true });
    await balanceIsAsked(first);
    release();
    // The scan ends: the reads of what it found wait too.
    await balanceIsAsked(first, 3);
    await vi.waitFor(() => expect(state().addressScan.scanning).toBe(false), { timeout: 30_000 });
    await settle();

    answerBalances(first, 'oldest');
    await poll;
    await settle();
    expect(seen()).toBe(syncing(UNREAD));

    answerBalances(first);
    await sees(synced('321.01EVR'));
    expect(partial('1.01EVR')).toEqual([]);
  }, 180_000);

  it('says so before the scan has started', async () => {
    await fundBoth();
    // The store is slow to say what the wallet is owed, once the balance is read.
    const owes = liveService().needsWiderScan.bind(liveService());
    let answer = () => {};
    const slow = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(liveService(), 'needsWiderScan').mockImplementation(async () => {
      if (state().assets.length > 0) await slow;
      return owes();
    });
    await moveAndOpen();
    await vi.waitFor(() => expect(state().lastSyncAt).not.toBeNull(), { timeout: 30_000 });

    await sees(syncing(UNREAD));
    expect(state().addressScan.scanning).toBe(false);
    answer();
    await sees(synced('321.01EVR'));
    expect(partial('1.01EVR')).toEqual([]);
  }, 180_000);

  it('says so until what the scan found is read, not only until the scan ends', async () => {
    // Coins where the old app kept its Ravencoin: stored when the scan ends, read after it.
    const seed = await mnemonicToSeed(WORDS);
    fund(deriveAddress(seed, RAVENCOIN_MAINNET, 0, 0, 0).address, 1.01 * COIN, 'c');
    fund(deriveAddress(seed, RAVENCOIN_MAINNET, 0, 0, 1, true).address, 320 * COIN, 'd');
    await moveAndOpen();
    await vi.waitFor(() => expect(state().addressScan.result).not.toBeNull(), { timeout: 30_000 });
    noted.length = 0;

    await state().switchChain('ravencoin-mainnet');

    await sees(synced('321.01RVN'));
    expect(partial('1.01RVN')).toEqual([]);
  }, 180_000);
});

/** Two moved wallets: WORDS' still owed its scan (its first one failed), OTHER_WORDS' scanned and on screen. */
async function oneOwedOneNot() {
  await fundBoth();
  fund(evrmoreAddressOfWords(OTHER_WORDS), 5 * COIN, 'f');
  vi.spyOn(liveService(), 'discoverUsedAddresses').mockRejectedValueOnce(new Error('no answer'));
  await moveAndOpen(WORDS, OTHER_WORDS);
  await sees(synced('1.01EVR'));
  const id = (words: string) => state().wallets.find((w) => w.address === evrmoreAddressOfWords(words))!.id;
  await state().switchWallet(id(OTHER_WORDS));
  await vi.waitFor(() => expect(state().addressScan.result?.complete).toBe(true), { timeout: 30_000 });
  await sees(synced('5EVR'));
  return { owed: id(WORDS), not: id(OTHER_WORDS) };
}

describe('another wallet opened while the one before still waits', () => {
  it('has its own header: one owed nothing, after an owed one whose answer is still out', async () => {
    const { owed, not } = await oneOwedOneNot();
    const owes = liveService().needsWiderScan.bind(liveService());
    let answer = () => {};
    const slow = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(liveService(), 'needsWiderScan').mockImplementation(async () => {
      const its = liveService().activeWalletId();
      const value = await owes();
      if (its === owed) await slow;
      return value;
    });
    await state().switchWallet(owed);
    await sees(syncing(UNREAD));

    await state().switchWallet(not);
    await sees(synced('5EVR'));
    answer();
    await settle();

    expect(seen()).toBe(synced('5EVR'));
    expect(state().addressScan).toMatchObject({ scanning: false, result: null });
  }, 180_000);

  it('has its own header: an owed one, after one owed nothing whose read is still out', async () => {
    const { owed } = await oneOwedOneNot();
    const [ofOwed, ofOther] = [await addressOf(0), evrmoreAddressOfWords(OTHER_WORDS)];
    state().lock();
    hoisted.heldBalances.add(scriptHashOf(ofOwed)).add(scriptHashOf(ofOther));
    await holdTheScan();
    noted.length = 0;
    expect(await state().unlockApp(APP_PASSWORD)).toBe(true);
    await balanceIsAsked(ofOther);
    // Owed nothing: it says nothing of its own from the first answer on, the read still out.
    await vi.waitFor(() => expect(state().addressScan.owed).toBeUndefined(), { timeout: 30_000 });

    await state().switchWallet(owed);
    await balanceIsAsked(ofOwed);
    answerBalances(ofOther);
    await settle();
    hoisted.heldBalances.clear();
    answerBalances(ofOwed);
    await scanIsHeld();
    await vi.waitFor(() => expect(state().lastSyncAt).not.toBeNull(), { timeout: 30_000 });
    await settle();
    expect(seen()).toBe(syncing(UNREAD));

    release();
    await sees(synced('321.01EVR'));
    expect(partial('1.01EVR')).toEqual([]);
  }, 180_000);
});

describe('the header once no owed scan is running', () => {
  it.each([
    // The first check fails: the second still says the wallet is owed, and the scan runs.
    { which: 1, ends: '321.01EVR' },
    // The second fails: nothing is scanned.
    { which: 2, ends: '1.01EVR' },
  ])('is as before when check $which of what the wallet is owed cannot be read', async ({ which, ends }) => {
    await fundBoth();
    const owes = liveService().needsWiderScan.bind(liveService());
    let asked = 0;
    vi.spyOn(liveService(), 'needsWiderScan').mockImplementation(async () => {
      if (++asked === which) throw new Error('the storage could not be read');
      return owes();
    });
    await moveAndOpen();

    await sees(synced(ends));
    expect(asked).toBe(2);
  }, 180_000);

  it('is as before after a scan that ended short, and says Syncing again while it is run again', async () => {
    await fundBoth();
    // The server never answers for the later address: the scan ends short, with nothing found.
    const later = scriptHashOf(await addressOf(1));
    hoisted.broken.add(later);
    await moveAndOpen();
    await sees(synced('1.01EVR'));
    expect(state().addressScan.result?.complete).toBe(false);

    hoisted.broken.clear();
    hoisted.held.add(later);
    noted.length = 0;
    // The poll runs the owed scan again.
    void state().refresh({ silent: true });
    await scanIsHeld();
    await sees(syncing(UNREAD));

    release();
    await sees(synced('321.01EVR'));
  }, 180_000);

  it('is as before after a scan that failed', async () => {
    await fundBoth();
    const scan = vi.spyOn(liveService(), 'discoverUsedAddresses').mockRejectedValue(new Error('no answer'));
    await moveAndOpen();

    await sees(synced('1.01EVR'));
    expect(scan).toHaveBeenCalledOnce();
  }, 180_000);

  it('is as before at a later open, when nothing is owed', async () => {
    await fundBoth();
    await moveAndOpen();
    await sees(synced('321.01EVR'));

    state().lock();
    expect(await state().unlockApp(APP_PASSWORD)).toBe(true);

    await sees(synced('321.01EVR'));
    expect(state().addressScan).toMatchObject({ scanning: false, result: null });
  }, 180_000);

  it('is as before during the scan each open runs where the reward key moves', async () => {
    const seed = await mnemonicToSeed(WORDS);
    await state().importWallet(WORDS, '', 'Miner', 'xfer-mainnet');
    await vi.waitFor(() => expect(state().addressScan.result).not.toBeNull(), { timeout: 30_000 });
    state().lock();
    const { XFER_MAINNET } = await import('../../services/chain/chainParams');
    fund(deriveAddress(seed, XFER_MAINNET, 0, 0, 0).address, 5 * COIN, 'e');
    hoisted.held.add(scriptHashOf(deriveAddress(seed, XFER_MAINNET, 0, 0, 10).address));
    render(<LiveApp />);
    expect(await state().unlock('')).toBe(true);
    await scanIsHeld();

    await sees(synced('5XFER'));
  }, 180_000);
});

/** The line under the amount, its button's words last; null where there is none. */
const note = () => screen.queryByTestId('live-partial-balance')?.textContent ?? null;
const NOTE = 'This may not be all of it. 1 address could not be checked.Look again';
const NOTE_NO_COUNT = 'This may not be all of it.Look again';
const lookAgain = () => fireEvent.click(screen.getByRole('button', { name: 'Look again' }));

/** A moved wallet whose later address the server refuses through both looks: the open's and the poll's. */
async function endsShortTwice() {
  await fundBoth();
  const later = scriptHashOf(await addressOf(1));
  hoisted.broken.add(later);
  const looks = vi.spyOn(liveService(), 'discoverUsedAddresses');
  await moveAndOpen();
  await sees(synced('1.01EVR'));
  await state().refresh({ silent: true });
  await vi.waitFor(
    () => {
      expect(looks).toHaveBeenCalledTimes(2);
      expect(state().addressScan).toMatchObject({ scanning: false, owed: undefined });
    },
    { timeout: 30_000 },
  );
  await sees(synced('1.01EVR'));
  return { later, looks };
}

describe('a balance that may be only a part, once the look for more addresses has ended short', () => {
  it('says so by the amount, with the count, after both looks, and no third look runs by itself', async () => {
    const { looks } = await endsShortTwice();
    expect(note()).toBe(NOTE);

    await state().refresh({ silent: true });
    await settle();

    expect(looks).toHaveBeenCalledTimes(2);
    expect(note()).toBe(NOTE);
  }, 180_000);

  it('looks again on a tap: Syncing, no amount and no note until it is through, then the whole and no note', async () => {
    const { later } = await endsShortTwice();
    hoisted.broken.clear();
    hoisted.held.add(later);
    noted.length = 0;

    lookAgain();
    await scanIsHeld();
    await sees(syncing(UNREAD));
    expect(note()).toBeNull();

    release();
    await sees(synced('321.01EVR'));
    await settle();
    expect(note()).toBeNull();
    expect(partial('1.01EVR')).toEqual([]);
  }, 180_000);

  it('shows no note beside Syncing', async () => {
    await endsShortTwice();
    const first = await addressOf(0);
    hoisted.heldBalances.add(scriptHashOf(first));
    const read = state().refresh();
    await balanceIsAsked(first);
    await sees(syncing('1.01EVR'));
    expect(note()).toBeNull();

    hoisted.heldBalances.clear();
    answerBalances(first);
    await read;
    await sees(synced('1.01EVR'));
    expect(note()).toBe(NOTE);
  }, 180_000);

  it('keeps a hidden amount hidden, the note still there', async () => {
    await endsShortTwice();
    fireEvent.click(screen.getByRole('button', { name: 'Hide balances' }));
    await vi.waitFor(() => expect(seen()).not.toContain('1.01'), { timeout: 30_000 });

    expect(note()).toBe(NOTE);
    expect(document.querySelector('.hero')?.textContent).not.toContain('1.01');

    fireEvent.click(screen.getByRole('button', { name: 'Show balances' }));
  }, 180_000);

  it('gives no count after a look that threw, the note still there', async () => {
    const { looks } = await endsShortTwice();
    looks.mockRejectedValueOnce(new Error('no answer'));

    lookAgain();
    await vi.waitFor(() => expect(state().addressScan).toMatchObject({ error: 'no answer', owed: undefined }), { timeout: 30_000 });
    await sees(synced('1.01EVR'));

    expect(note()).toBe(NOTE_NO_COUNT);
  }, 180_000);

  it('gives no count on Zcash, whose look says only that a read failed', () => {
    vi.spyOn(liveService(), 'activeWalletFamily').mockReturnValue('zcash');
    const result = { found: 0, addressCount: 1, complete: false, failedReads: 1, watched: 0, accountsAdded: 0 };
    useLiveStore.setState({ addressScan: { scanning: false, scanned: 0, result, error: null, part: true } });

    render(<PartialBalanceNote shown />);

    expect(note()).toBe(NOTE_NO_COUNT);
  });

  it('says nothing on a wallet owed no look, where a scan from Settings ends short', async () => {
    await fundBoth();
    await moveAndOpen();
    await sees(synced('321.01EVR'));
    hoisted.broken.add(scriptHashOf(await addressOf(10)));

    // As Settings' button asks.
    expect(await state().scanForUsedAddresses()).toMatchObject({ ok: true });
    await settle();

    expect(state().addressScan.result?.complete).toBe(false);
    expect(note()).toBeNull();
    expect(seen()).toBe(synced('321.01EVR'));
  }, 180_000);

  it('claims nothing for a scan from Settings of a wallet not marked: the amount stays, no Syncing', async () => {
    await fundBoth();
    await moveAndOpen();
    await sees(synced('321.01EVR'));
    await holdTheScan();
    noted.length = 0;

    const scan = state().scanForUsedAddresses();
    await scanIsHeld();
    await settle();
    expect(state().addressScan.owed).toBeUndefined();
    expect(seen()).toBe(synced('321.01EVR'));

    release();
    await scan;
    expect(noted.filter((s) => s.includes('syncing'))).toEqual([]);
  }, 180_000);
});
