/**
 * @vitest-environment jsdom
 *
 * What a NEW wallet is, end to end: the real form, store and wallet service on
 * in-memory storage, with the phrase generator answering BIP39's own test
 * phrase. Made without touching the picker it is a Base wallet, at the address
 * every standard wallet gives that phrase (m/44'/60'/0'/0/0), and Evrmore
 * opens from it by the chain list, on the same words.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { HDKey } from '@scure/bip32';
import { secp256k1 } from '@noble/curves/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { createBase58check } from '@scure/base';

const hoisted = vi.hoisted(() => ({
  phrase: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
}));

vi.mock('../../services/chain/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/chain/engine')>()),
  loadEvmModules: async () => await import('../../services/chain/evm'),
}));
vi.mock('../../services/chain/keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/chain/keys')>()),
  generateMnemonic: () => hoisted.phrase,
}));

import { LiveOnboarding } from './LiveOnboarding';
import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

/** The first Ethereum-style address of the phrase, as MetaMask and the rest show it. */
const STANDARD_ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
/** BIP39's own vector: the seed of the same phrase with the passphrase "TREZOR". */
const TREZOR_SEED =
  'c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04';

/** Addresses worked out here, apart from the app's own code. */
function keyAt(path: string): Uint8Array {
  return HDKey.fromMasterSeed(hexToBytes(TREZOR_SEED)).derive(path).privateKey!;
}
function evmAddress(): string {
  const point = secp256k1.getPublicKey(keyAt("m/44'/60'/0'/0/0"), false);
  return `0x${bytesToHex(keccak_256(point.slice(1)).slice(-20))}`;
}
function evrmoreAddress(): string {
  const hash = ripemd160(sha256(secp256k1.getPublicKey(keyAt("m/44'/175'/0'/0/0"), true)));
  return createBase58check(sha256).encode(new Uint8Array([33, ...hash]));
}

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

beforeAll(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  vi.stubGlobal('WebSocket', NoNetWebSocket);
  vi.stubGlobal('fetch', async () => {
    throw new Error('no network in unit tests');
  });
  await useLiveStore.getState().init();
  await waitFor(() => expect(useLiveStore.getState().evm.chains.length).toBeGreaterThan(0));
});

afterEach(cleanup);

const byId = (id: string) => screen.getByTestId(id);

function activeWallet() {
  const { wallets, activeWalletId } = useLiveStore.getState();
  return wallets.find((w) => w.id === activeWalletId);
}

/** Create a wallet by the form, leaving the network picker alone. */
async function createByForm(fill: () => void) {
  render(<LiveOnboarding />);
  fireEvent.click(screen.getByText('Create new wallet'));
  expect(byId('live-create').textContent).toContain('on the real Base mainnet');
  fill();
  fireEvent.click(byId('live-create-submit'));
  await waitFor(() => expect(useLiveStore.getState().pendingMnemonic).toBe(hoisted.phrase), { timeout: 20_000 });
  cleanup();
  useLiveStore.getState().clearPendingMnemonic();
}

describe('a new wallet, made without touching the picker', () => {
  it('is a Base wallet at the address any standard wallet gives its phrase', async () => {
    await createByForm(() => {
      fireEvent.change(byId('live-password'), { target: { value: 'password123' } });
      fireEvent.change(byId('live-password-confirm'), { target: { value: 'password123' } });
    });
    await waitFor(() => expect(activeWallet()?.address).toBe(STANDARD_ADDRESS));
    expect(activeWallet()).toMatchObject({ family: 'evm', evmChainKey: 'base' });
  });

  it('added with no password and a passphrase it is one too, and Evrmore opens from it on the same words', async () => {
    useLiveStore.getState().addWalletStart();
    await createByForm(() => {
      fireEvent.click(byId('live-no-password'));
      fireEvent.click(byId('passwordless-ack'));
      fireEvent.click(byId('live-create-passphrase-optin'));
      fireEvent.change(byId('live-create-passphrase'), { target: { value: 'TREZOR' } });
      fireEvent.change(byId('live-create-passphrase-confirm'), { target: { value: 'TREZOR' } });
    });
    await waitFor(() => expect(activeWallet()?.address.toLowerCase()).toBe(evmAddress()));
    expect(activeWallet()).toMatchObject({ family: 'evm', evmChainKey: 'base', passwordless: true });

    expect(await useLiveStore.getState().enableChain('mainnet', '')).toEqual({ ok: true });
    expect(activeWallet()).toMatchObject({ network: 'mainnet', address: evrmoreAddress() });
  });
});
