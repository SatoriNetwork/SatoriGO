/**
 * @vitest-environment jsdom
 *
 * The alerts after the move from the old version: old wallets brought in and not
 * opened since are watched at the addresses they gave out before, not at their
 * first alone. The real move, store, watch and check; a stand-in Electrum server;
 * phrases and keys made up here.
 */

import { sha256 } from '@noble/hashes/sha256';
import { entropyToMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { base58check } from '@scure/base';
import { describe, expect, it, vi } from 'vitest';
import type { NativeAlerts } from '../../platform/types';
import { EVRMORE_MAINNET } from '../chain/chainParams';
import { deriveAddress, mnemonicToSeed } from '../chain/keys';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import { liveServers, runCheck, type CheckState, type Servers } from './run';
import { makeTx, Server } from './testing/electrum';
import type { Watch } from './watch';

const h = vi.hoisted(() => ({ alerts: null as unknown, server: null as unknown, empty: null as unknown }));
/** The money is on Evrmore. Each old phrase is a wallet on Ravencoin too, where its addresses are the same scripts. */
const serverOf = (chain?: string) => (!chain || chain === 'mainnet' ? h.server : h.empty) as Server;
vi.mock('#platform-native', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  get nativeAlerts() {
    return h.alerts as NativeAlerts | null;
  },
  nativePhoneLock: async () => 'passed' as const,
}));
vi.mock('../chain/electrumClient', async (original) => ({
  ...(await original<typeof import('../chain/electrumClient')>()),
  createElectrumClient: (_?: unknown, opts?: { chainId?: string }) => serverOf(opts?.chainId).client(),
}));
vi.mock('../prices', () => ({ fetchPrices: async () => ({}) }));

const PHRASES = [0x31, 0x32, 0x33].map((b) => entropyToMnemonic(new Uint8Array(16).fill(b), wordlist));
const KEY = base58check(sha256).encode(new Uint8Array([0x80, ...new Uint8Array(32).fill(5), 0x01]));
const EVR = 100_000_000n;
const at = async (wallet: number, index: number) => deriveAddress(await mnemonicToSeed(PHRASES[wallet]), EVRMORE_MAINNET, 0, 0, index).address;

describe('alerts switched on after old wallets moved in', () => {
  it('a payment to a later address of a wallet not opened since the move is told', async () => {
    setStorageForTests(new MemoryStorageAdapter());
    vi.stubGlobal('fetch', async () => {
      throw new Error('offline');
    });
    const server = new Server();
    h.server = server;
    h.empty = new Server();
    let paid = 0;
    const pay = async (to: string, value: bigint, height: number) =>
      server.add(makeTx([{ txid: (++paid).toString(16).padStart(64, 'e'), vout: 0 }], [{ to, value }]), height);

    const { liveService, useLiveStore } = await import('../../store/liveStore');
    const { writeWatch } = await import('./app');
    const { planMagicImport, runMagicImport } = await import('../magicImport');
    const state = () => useLiveStore.getState();

    // The second and third old wallets were used before, at their first and second addresses.
    for (const [wallet, index] of [[1, 0], [1, 1], [2, 0]]) await pay(await at(wallet, index), EVR, 10);
    await state().resetLiveWallet();
    await runMagicImport(liveService(), planMagicImport({ mnemonics: JSON.stringify(PHRASES), wifs: JSON.stringify([KEY]) }).items);
    await state().init();
    await state().declineAppPassword();
    await vi.waitFor(() => expect(state().addressScan.result).not.toBeNull(), { timeout: 120_000, interval: 200 });

    let written: string | null = null;
    h.alerts = {
      status: async () => ({ on: true, allowed: true, lastRun: null, answered: false, watched: null }),
      watching: async () => written,
      watch: async (json: string) => void (written = json),
      shown: async () => {},
    };
    const watch = () => JSON.parse(written!) as Watch;
    await writeWatch();
    // Every wallet of words, opened or not: 20 addresses past the last used.
    const words = () => watch().accounts.filter((a) => a.chain === 'mainnet' && a.addresses.length >= 20);
    await vi.waitFor(() => expect(words()).toHaveLength(PHRASES.length), { timeout: 60_000, interval: 100 });

    const kept: CheckState = {};
    const told: string[] = [];
    const servers = { ...liveServers, electrum: (a: { chain: string }) => serverOf(a.chain).client() } as Servers;
    const look = () =>
      runCheck(
        watch(),
        kept,
        async (key, alerts, next) => {
          kept[key] = next;
          told.push(...alerts.map((a) => `${a.title} | ${a.text}`));
        },
        { servers },
      );
    await look();
    expect(told).toEqual([]);

    // Money arrives at the second address of one old wallet and the first of another, neither opened since.
    server.tip = 1010;
    await pay(await at(1, 1), 500n * EVR, 1005);
    await pay(await at(2, 0), 300n * EVR, 1005);
    await look();
    await look();
    expect(told.sort()).toEqual(['Received 300 EVR | In Wallet 3 on Evrmore', 'Received 500 EVR | In Wallet 2 on Evrmore']);
  }, 500_000);
});
