/**
 * @vitest-environment jsdom
 *
 * The EVM row on the onboarding chain picker (phase 3): absent when this
 * build carries no EVM chains (evm.chains is empty, exactly like a package
 * built without --evm), offered once the store has loaded them, and the
 * store action receives the `evm:<key>` target unchanged, same as it already
 * receives a UTXO LiveNetworkId.
 *
 * And where each form starts: a NEW wallet on Base, what is IMPORTED (it
 * exists already) on Evrmore.
 *
 * The store action is replaced with a spy, same pattern as
 * LiveOnboarding.createPassphrase.test.tsx, so this asserts what the FORM
 * does without building a real scrypt vault or an EVM key.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../services/chain/liveWallet', () => {
  class BroadcastGatedError extends Error {}
  class LiveWalletService {
    async exists() {
      return false;
    }
    async listWallets() {
      return [];
    }
    activeWalletId() {
      return null;
    }
    isUnlocked() {
      return false;
    }
    activeWalletFamily() {
      return 'utxo';
    }
    evmChainKey() {
      return null;
    }
    getProvider() {
      return {};
    }
    lock() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

import { encodeWif } from '../../services/chain/keys';
import { EVRMORE_MAINNET } from '../../services/chain/chainParams';
import { LiveOnboarding } from './LiveOnboarding';
import { useLiveStore } from '../../store/liveStore';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';

const EVM_CHAINS = [
  {
    key: 'base',
    chainId: 8453,
    displayName: 'Base',
    nativeTicker: 'ETH',
    nativeDecimals: 18,
    explorerTxUrl: 'https://basescan.org/tx/{txid}',
    homepage: 'https://example.test',
    young: false,
    recentlyAdded: false,
    feeModel: 'eip1559' as const,
    l1DataFee: true,
    indexer: null,
    alchemy: false,
    trustWalletChain: null,
    tokenListSlug: null,
    defaultTokens: [],
  },
];

let createSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  createSpy = vi.fn(async () => {});
  useLiveStore.setState({
    createWallet: createSpy,
    pendingMnemonic: null,
    pendingMnemonicHasPassphrase: false,
    addingWallet: false,
    error: null,
    hiddenChains: [],
    evm: { chains: [], activeChainKey: null },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function byId(id: string): HTMLElement {
  return screen.getByTestId(id);
}

function openCreateForm() {
  render(<LiveOnboarding />);
  fireEvent.click(screen.getByText('Create new wallet'));
  return byId('live-create');
}

function fillPassword() {
  fireEvent.change(byId('live-password'), { target: { value: 'password123' } });
  fireEvent.change(byId('live-password-confirm'), { target: { value: 'password123' } });
}

describe('create form: the EVM chain row', () => {
  it('is absent from the picker when this build carries no EVM chains', () => {
    openCreateForm();
    expect(screen.queryByTestId('live-create-chain-evm:base')).toBeNull();
  });

  it('importing a WIF on Base says it will be converted, and hands the key to the store as pasted', async () => {
    const importSpy = vi.fn(async () => {});
    useLiveStore.setState({ evm: { chains: EVM_CHAINS, activeChainKey: null }, importPrivateKeyWallet: importSpy });
    render(<LiveOnboarding />);
    fireEvent.click(byId('live-choose-pk'));
    fireEvent.click(byId('live-pk-chain-evm:base'));
    const wif = encodeWif(new Uint8Array(32).fill(7), EVRMORE_MAINNET, true);
    fireEvent.change(byId('live-pk-input'), { target: { value: wif } });
    expect(byId('live-pk-chain-notice').textContent).toMatch(/same private key/);
    expect(screen.queryByTestId('live-pk-error')).toBeNull();
    fireEvent.change(byId('live-password'), { target: { value: 'password123' } });
    fireEvent.change(byId('live-password-confirm'), { target: { value: 'password123' } });
    fireEvent.click(byId('live-pk-submit'));
    await waitFor(() => expect(importSpy).toHaveBeenCalledWith(wif, 'password123', '', 'evm:base'));
  });

  it('a raw hex key on Base has nothing to explain', () => {
    useLiveStore.setState({ evm: { chains: EVM_CHAINS, activeChainKey: null } });
    render(<LiveOnboarding />);
    fireEvent.click(byId('live-choose-pk'));
    fireEvent.click(byId('live-pk-chain-evm:base'));
    fireEvent.change(byId('live-pk-input'), { target: { value: '07'.repeat(32) } });
    expect(screen.queryByTestId('live-pk-chain-notice')).toBeNull();
  });

  it('appears once evm.chains is loaded, and choosing it creates on the evm:<key> target', () => {
    useLiveStore.setState({ evm: { chains: EVM_CHAINS, activeChainKey: null } });
    openCreateForm();

    const baseOption = byId('live-create-chain-evm:base');
    expect(baseOption).toHaveTextContent('Base');
    fireEvent.click(baseOption);
    expect(baseOption.getAttribute('aria-pressed')).toBe('true');

    // Selecting it surfaces the one-EVM-account note, not the Ravencoin
    // shared-derivation privacy note.
    expect(byId('live-create-chain-evm-note').textContent).toMatch(/one evm account works on every evm chain/i);
    expect(screen.queryByTestId('live-create-chain-privacy-note')).toBeNull();

    fireEvent.change(byId('live-wallet-name'), { target: { value: 'My Base wallet' } });
    fillPassword();
    fireEvent.click(byId('live-create-submit'));

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith('password123', 'My Base wallet', 'evm:base', '');
  });
});

/** The picker's closed line: the chain the form is set to. */
function chosen(prefix: string): string | null {
  return byId(`toggle-${prefix}`).getAttribute('data-value');
}

function loadChains() {
  useLiveStore.setState({ evm: { chains: EVM_CHAINS, activeChainKey: null } });
}

function submitCreate() {
  fillPassword();
  fireEvent.click(byId('live-create-submit'));
}

describe('create form: a new wallet starts on Base', () => {
  it('a first wallet made without touching the picker is a Base wallet', () => {
    loadChains();
    openCreateForm();
    expect(chosen('live-create-chain')).toBe('evm:base');
    expect(byId('live-create-chain-evm:base').getAttribute('aria-pressed')).toBe('true');
    submitCreate();
    expect(createSpy).toHaveBeenCalledWith('password123', '', 'evm:base', '');
  });

  it('"Add a wallet" starts on Base too', () => {
    loadChains();
    useLiveStore.setState({ addingWallet: true });
    openCreateForm();
    submitCreate();
    expect(createSpy).toHaveBeenCalledWith('password123', '', 'evm:base', '');
  });

  it('is on Base even when the chain list arrives after the form is drawn', () => {
    openCreateForm();
    act(() => loadChains());
    expect(chosen('live-create-chain')).toBe('evm:base');
    submitCreate();
    expect(createSpy).toHaveBeenCalledWith('password123', '', 'evm:base', '');
  });

  it('starts on Evrmore in a build with no EVM chains', () => {
    openCreateForm();
    expect(chosen('live-create-chain')).toBe('mainnet');
    submitCreate();
    expect(createSpy).toHaveBeenCalledWith('password123', '', 'mainnet', '');
  });

  it('starts on Evrmore when Base is switched off in Settings', () => {
    loadChains();
    useLiveStore.setState({ hiddenChains: ['evm:base'] });
    openCreateForm();
    expect(chosen('live-create-chain')).toBe('mainnet');
    expect(screen.queryByTestId('live-create-chain-evm:base')).toBeNull();
    submitCreate();
    expect(createSpy).toHaveBeenCalledWith('password123', '', 'mainnet', '');
  });

  it('keeps the chain the person picked, whatever loads afterwards', () => {
    openCreateForm();
    fireEvent.click(byId('live-create-chain-ravencoin-mainnet'));
    act(() => loadChains());
    expect(chosen('live-create-chain')).toBe('ravencoin-mainnet');
    fireEvent.click(byId('live-create-chain-mainnet'));
    submitCreate();
    expect(createSpy).toHaveBeenCalledWith('password123', '', 'mainnet', '');
  });
});

describe('import forms: what exists already still starts on Evrmore', () => {
  it('a recovery phrase', () => {
    loadChains();
    render(<LiveOnboarding />);
    fireEvent.click(screen.getByText('Import recovery phrase'));
    expect(chosen('live-import-chain')).toBe('mainnet');
  });

  it('a private key', () => {
    loadChains();
    render(<LiveOnboarding />);
    fireEvent.click(byId('live-choose-pk'));
    expect(chosen('live-pk-chain')).toBe('mainnet');
  });
});
