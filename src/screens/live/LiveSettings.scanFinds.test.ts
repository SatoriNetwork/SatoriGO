import { describe, expect, it } from 'vitest';
import { scanFinds } from './LiveSettings';

describe('what a finished address scan says', () => {
  const none = { found: 0, watched: 0, accountsAdded: 0 };

  it('says "none" only when it found nothing of any kind', () => {
    expect(scanFinds(none)).toBe('No further used addresses found.');
    expect(scanFinds({ ...none, watched: 1 })).toContain('wrapped or Taproot');
    expect(scanFinds({ ...none, watched: 1 })).not.toContain('No further');
    expect(scanFinds({ ...none, accountsAdded: 1 })).toBe(
      'Found 1 more account of these words. It is in the wallet switcher.',
    );
    expect(scanFinds({ found: 2, watched: 0, accountsAdded: 2 })).toBe(
      'Found 2 more used addresses. Their balances are included now. Found 2 more accounts of these words. They are in the wallet switcher.',
    );
  });

  it('does not call an added address used where the scan cannot tell', () => {
    expect(scanFinds({ ...none, found: 8, upToLastUsed: true })).toBe(
      'Added 8 more addresses, up to the last used one. Their balances are included now.',
    );
    expect(scanFinds({ ...none, found: 1, upToLastUsed: true })).toContain('Added 1 more address,');
  });
});
