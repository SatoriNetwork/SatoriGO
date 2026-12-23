// The one sentence for a wallet-store write that was given up on, in the words of where it runs.

import { afterEach, describe, expect, it, vi } from 'vitest';

import { StoreWriteFailedError } from './storeWrite';

afterEach(() => vi.unstubAllGlobals());

describe('what a store write that was given up on says', () => {
  it('names the other window in the extension', () => {
    expect(new StoreWriteFailedError().message).toBe(
      'Another window changed your wallets. Nothing was changed, please try again.',
    );
  });

  it('names no window in the phone app, which has none', () => {
    vi.stubGlobal('document', { documentElement: { dataset: { native: 'true' } } });
    expect(new StoreWriteFailedError().message).toBe(
      'Your wallets changed while this was being saved. Nothing was changed, please try again.',
    );
  });
});
