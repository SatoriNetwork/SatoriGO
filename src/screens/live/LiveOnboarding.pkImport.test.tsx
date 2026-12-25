/**
 * @vitest-environment jsdom
 *
 * Private-key import form: the WIF version-byte notice.
 *
 * This is the ONLY boundary where a human pastes a key they believe belongs to a
 * particular chain, which is why the check lives here and not in the decoders
 * (enabling a chain on a single-key wallet re-imports that wallet's own WIF onto
 * another chain, and that must keep working — see keys.importGuards.test.ts).
 *
 * Three distinct outcomes, three distinct testids, on purpose (KNOWN_LIMITATIONS.md
 * #10): live-pk-error blocks the import, live-pk-chain-warning does not, and
 * live-pk-chain-notice is purely informational (the byte matches the selected
 * chain, it just isn't proof, because other chains share it too).
 *
 * The store action is replaced with a spy so the test asserts what the FORM does
 * about the key, without building a real scrypt vault.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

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
    appUnlocked() {
      return false;
    }
    async import() {}
  }
  return { LiveWalletService, BroadcastGatedError };
});

import { LiveOnboarding } from './LiveOnboarding';
import { useLiveStore } from '../../store/liveStore';
import { LiveWalletService } from '../../services/chain/liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import {
  BITCOIN_MAINNET,
  EVRMORE_MAINNET,
  LITECOIN_MAINNET,
  RAVENCOIN_MAINNET,
  WOJAKCOIN_MAINNET,
} from '../../services/chain/chainParams';
import { encodeWif, parsePrivateKey } from '../../services/chain/keys';
import { StoreWriteFailedError } from '../../services/chain/storeWrite';
import { sha256 } from '@noble/hashes/sha256';
import { concatBytes, bytesToHex } from '@noble/hashes/utils';
import { base58check } from '@scure/base';

const PRIV = Uint8Array.from(
  ('0101010101010101010101010101010101010101010101010101010101010101'.match(/../g) as string[]).map(
    (h) => parseInt(h, 16),
  ),
);

/** A Bitcoin TESTNET WIF (version 0xEF): the concrete "belongs to no chain this
 *  wallet offers" case. It currently parses fine and would mint a real, fundable
 *  mainnet address. */
const TESTNET_WIF = base58check(sha256).encode(
  concatBytes(Uint8Array.of(0xef), PRIV, Uint8Array.of(1)),
);

let importSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
  importSpy = vi.fn(async () => {});
  useLiveStore.setState({ importPrivateKeyWallet: importSpy, pendingMnemonic: null, addingWallet: false });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function byId(id: string): HTMLElement {
  return screen.getByTestId(id);
}

/** Render the onboarding screen and walk to the private-key form. */
function openPkForm() {
  render(<LiveOnboarding />);
  fireEvent.click(byId('live-choose-pk'));
  return byId('live-pk-input');
}

/** Fill in the key and a valid password pair, then submit. */
function submitWith(key: string) {
  fireEvent.change(byId('live-pk-input'), { target: { value: key } });
  fireEvent.change(byId('live-password'), { target: { value: 'password123' } });
  fireEvent.change(byId('live-password-confirm'), { target: { value: 'password123' } });
  fireEvent.click(byId('live-pk-submit'));
}

describe('private-key import: WIF version-byte notice', () => {
  it('NOTICES (does not warn or block) when the matching byte is shared by several chains', async () => {
    openPkForm();
    // Evrmore is preselected. An Evrmore WIF's byte (128) is ALSO Bitcoin's and
    // Ravencoin's, so "it matches" is not proof it came from here. That gets an
    // informational notice, not silence and not the warning banner (which is for
    // a byte that does NOT match the selected chain).
    fireEvent.change(byId('live-pk-input'), {
      target: { value: encodeWif(PRIV, EVRMORE_MAINNET, true) },
    });
    const notice = byId('live-pk-chain-notice');
    expect(notice.textContent).toContain(EVRMORE_MAINNET.displayName);
    expect(notice.textContent).toContain(BITCOIN_MAINNET.displayName);
    expect(notice.textContent).toContain(RAVENCOIN_MAINNET.displayName);
    // It must not read as either existing state.
    expect(screen.queryByTestId('live-pk-chain-warning')).toBeNull();
    expect(screen.queryByTestId('live-pk-error')).toBeNull();

    // Purely informational: the import proceeds exactly as it would without it.
    submitWith(encodeWif(PRIV, EVRMORE_MAINNET, true));
    await waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
  });

  it('says nothing when the matching byte belongs to no other pickable chain', () => {
    openPkForm();
    // WojakCoin's WIF byte (201) is unique among the chains this wallet offers,
    // so once WojakCoin is selected there is nothing ambiguous to flag.
    fireEvent.click(byId('live-pk-chain-wojakcoin-mainnet'));
    fireEvent.change(byId('live-pk-input'), {
      target: { value: encodeWif(PRIV, WOJAKCOIN_MAINNET, true) },
    });
    expect(screen.queryByTestId('live-pk-chain-notice')).toBeNull();
    expect(screen.queryByTestId('live-pk-chain-warning')).toBeNull();
    expect(screen.queryByTestId('live-pk-error')).toBeNull();
  });

  it('says nothing for a raw hex key, which carries no version byte', () => {
    openPkForm();
    fireEvent.change(byId('live-pk-input'), { target: { value: bytesToHex(PRIV) } });
    expect(screen.queryByTestId('live-pk-chain-warning')).toBeNull();
  });

  it('WARNS about a key from another family, naming that family, and still imports', async () => {
    openPkForm();
    fireEvent.click(byId('live-pk-chain-bitcoin-mainnet'));
    fireEvent.change(byId('live-pk-input'), {
      target: { value: encodeWif(PRIV, LITECOIN_MAINNET, true) },
    });

    const warning = byId('live-pk-chain-warning');
    // Names come from the chain params, so a renamed chain renames the message.
    expect(warning.textContent).toContain(LITECOIN_MAINNET.displayName);
    expect(warning.textContent).toContain(BITCOIN_MAINNET.displayName);
    // And it admits what it cannot do, rather than reading as a chain check.
    expect(warning.textContent).toMatch(/share WIF prefixes/i);

    // A WARNING, not a gate: re-using one key across chains is a supported thing
    // to do, so the user is told and then trusted.
    submitWith(encodeWif(PRIV, LITECOIN_MAINNET, true));
    await waitFor(() => expect(importSpy).toHaveBeenCalledTimes(1));
    expect(importSpy.mock.calls[0][0]).toBe(encodeWif(PRIV, LITECOIN_MAINNET, true));
    expect(importSpy.mock.calls[0][3]).toBe('bitcoin-mainnet');
  });

  it('the warning tracks the chain picker, appearing and clearing as it changes', () => {
    openPkForm();
    // A WojakCoin WIF (byte 201, unique to that chain) while Evrmore is selected.
    fireEvent.change(byId('live-pk-input'), {
      target: { value: encodeWif(PRIV, WOJAKCOIN_MAINNET, true) },
    });
    expect(byId('live-pk-chain-warning').textContent).toContain(WOJAKCOIN_MAINNET.displayName);

    // Select WojakCoin and the mismatch is gone.
    fireEvent.click(byId('live-pk-chain-wojakcoin-mainnet'));
    expect(screen.queryByTestId('live-pk-chain-warning')).toBeNull();
  });

  it('REJECTS a key whose prefix belongs to no chain the wallet offers', async () => {
    openPkForm();
    submitWith(TESTNET_WIF);

    const error = await screen.findByTestId('live-pk-error');
    expect(error.textContent).toMatch(/another network/i);
    expect(error.textContent).toContain('239'); // the version byte, stated plainly
    expect(error.textContent).toContain(EVRMORE_MAINNET.displayName);
    // Nothing was created: this is the case where importing would have produced
    // a real, fundable mainnet address holding none of the key's coins.
    expect(importSpy).not.toHaveBeenCalled();
  });

  it('the rejection is about the KEY, so it beats the password complaints to the screen', async () => {
    openPkForm();
    fireEvent.change(byId('live-pk-input'), { target: { value: TESTNET_WIF } });
    fireEvent.change(byId('live-password'), { target: { value: 'short' } });
    fireEvent.click(byId('live-pk-submit'));

    const error = await screen.findByTestId('live-pk-error');
    expect(error.textContent).toMatch(/another network/i);
    expect(error.textContent).not.toMatch(/password/i);
    expect(importSpy).not.toHaveBeenCalled();
  });

  it('an empty field still reports the empty field, not a chain problem', async () => {
    openPkForm();
    fireEvent.click(byId('live-pk-submit'));
    const error = await screen.findByTestId('live-pk-error');
    expect(error.textContent).toMatch(/Enter a private key/i);
  });
});

describe('private-key import: what a failed import says', () => {
  const SENTENCE = "That doesn't look like a valid private key. Paste a WIF or a 64-character hex key.";

  /** Submit `key` and give what the form says under it. */
  async function saidOf(key: string): Promise<string> {
    openPkForm();
    submitWith(key);
    return (await screen.findByTestId('live-pk-error')).textContent ?? '';
  }

  const NOT_IMPORTED = 'The key was not imported and nothing was changed. Try again.';

  it("a mistyped key is refused by the form, with its own sentence, before the import is asked", async () => {
    // As the real action would refuse it: the real decoder, so the message is the one the library
    // really throws (an 'l' is not a base58 letter).
    importSpy.mockImplementation(async (key: string) => {
      parsePrivateKey(key);
    });
    expect(await saidOf('hello')).toBe(SENTENCE);
    expect(importSpy).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/Unknown letter/);
  });

  it('a good key whose import failed is not called a bad one', async () => {
    importSpy.mockRejectedValue(new Error("Failed to execute 'setItem' on 'Storage'"));
    expect(await saidOf(bytesToHex(PRIV))).toBe(NOT_IMPORTED);
    expect(document.body.textContent).not.toMatch(/setItem/);
  });

  it("nor does the failure's own line turn up on New wallet, opened after it", async () => {
    // As the store's action does on a failure: it keeps the raw message as well.
    importSpy.mockImplementation(async () => {
      useLiveStore.setState({ error: "Failed to execute 'setItem' on 'Storage'" });
      throw new Error("Failed to execute 'setItem' on 'Storage'");
    });
    await saidOf(bytesToHex(PRIV));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create new wallet' }));
    expect(byId('live-create').textContent).not.toMatch(/setItem/);
  });

  it.each([
    new Error('This is an uncompressed private key. Bitcoin uses native segwit addresses, which require a compressed key.'),
    new StoreWriteFailedError(),
    new Error('The stored wallet data under "liveWallets" could not be read. Nothing was changed.'),
  ])('keeps its own words, being true of what happened: $message', async (err) => {
    importSpy.mockRejectedValue(err);
    expect(await saidOf(bytesToHex(PRIV))).toBe(err.message);
  });

  describe('a NEB key', () => {
    const NEB_UNREADABLE = 'That is not a valid NEB secret key. Paste the 64 hexadecimal characters.';
    const NEB_KEY = '07'.repeat(32);
    let nebSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      nebSpy = vi.fn(async () => {});
      useLiveStore.setState({ importNebKeyWallet: nebSpy });
    });

    async function saidOfNeb(key: string): Promise<string> {
      openPkForm();
      fireEvent.click(byId('live-pk-chain-neb:mainnet'));
      submitWith(key);
      return (await screen.findByTestId('live-pk-error')).textContent ?? '';
    }

    it.each(['hello', 'zz'.repeat(32), '07'.repeat(31), `0x${NEB_KEY}`])(
      'one that does not read is refused by the form, before the import is asked: %s',
      async (key) => {
        expect(await saidOfNeb(key)).toBe(NEB_UNREADABLE);
        expect(nebSpy).not.toHaveBeenCalled();
      },
    );

    it('a good one whose import failed is not called a bad one', async () => {
      nebSpy.mockRejectedValue(new Error("Failed to execute 'setItem' on 'Storage'"));
      expect(await saidOfNeb(NEB_KEY)).toBe(NOT_IMPORTED);
      expect(document.body.textContent).not.toMatch(/setItem/);
    });

    it('one that is here already is said to be', async () => {
      nebSpy.mockRejectedValue(new Error('already-added'));
      expect(await saidOfNeb(NEB_KEY)).toBe('This NEB key is already in the wallet.');
    });

    it.each([
      new StoreWriteFailedError(),
      new Error('The stored wallet data under "liveWallets" could not be read. Nothing was changed.'),
    ])('keeps the words written for a person: $message', async (err) => {
      nebSpy.mockRejectedValue(err);
      expect(await saidOfNeb(NEB_KEY)).toBe(err.message);
    });
  });
});

describe('recovery-phrase import: what a failed import says', () => {
  /** BIP39's own first vector: a phrase that checks. */
  const GOOD = `${Array(11).fill('abandon').join(' ')} about`;
  const NOT_IMPORTED = 'The wallet was not imported and nothing was changed. Try again.';

  /** The store's own action runs, over this service. */
  function submitPhrase(phrase: string) {
    render(<LiveOnboarding />);
    fireEvent.click(screen.getByRole('button', { name: 'Import recovery phrase' }));
    fireEvent.change(byId('live-import-input'), { target: { value: phrase } });
    fireEvent.change(byId('live-password'), { target: { value: 'password123' } });
    fireEvent.change(byId('live-password-confirm'), { target: { value: 'password123' } });
    fireEvent.click(byId('live-import-submit'));
  }

  it('a phrase that does not check is refused by the form, before the import is asked', async () => {
    const asked = vi.spyOn(LiveWalletService.prototype, 'import');
    submitPhrase(Array(12).fill('abandon').join(' '));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'These words do not make a phrase together. Check each word against what you wrote down, and their order.',
    );
    expect(byId('live-import-input').getAttribute('aria-invalid')).toBe('true');
    expect(asked).not.toHaveBeenCalled();
  });

  it('a good phrase whose import failed is not called a bad one', async () => {
    vi.spyOn(LiveWalletService.prototype, 'import').mockRejectedValue(new Error("Failed to execute 'setItem' on 'Storage'"));
    submitPhrase(GOOD);
    expect((await screen.findByRole('alert')).textContent).toBe(NOT_IMPORTED);
    expect(byId('live-import-input').getAttribute('aria-invalid')).toBe('false');
    expect(document.body.textContent).not.toMatch(/setItem/);
  });

  it.each([
    ['a write that lost to another', new StoreWriteFailedError()],
    ['stored data that did not read', new Error('The stored wallet data under "liveWallets" could not be read. Nothing was changed.')],
    ['a NEB wallet that is here already', new Error('You already have a NEB wallet for this recovery phrase.')],
  ])('%s keeps its own words, and not under the phrase', async (_, err) => {
    vi.spyOn(LiveWalletService.prototype, 'import').mockRejectedValue(err);
    submitPhrase(GOOD);
    expect((await screen.findByRole('alert')).textContent).toBe(err.message);
    expect(byId('live-import-input').getAttribute('aria-invalid')).toBe('false');
  });

  it("nor does the failure's own line turn up on New wallet, opened after it", async () => {
    vi.spyOn(LiveWalletService.prototype, 'import').mockRejectedValue(new Error("Failed to execute 'setItem' on 'Storage'"));
    submitPhrase(GOOD);
    await screen.findByRole('alert');

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create new wallet' }));
    expect(byId('live-create').textContent).not.toMatch(/setItem/);
  });
});
