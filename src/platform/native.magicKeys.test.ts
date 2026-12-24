import { describe, expect, it, vi } from 'vitest';

// What the page asks of MagicKeysPlugin.kt, by the names the plugin reads.
const read = vi.hoisted(() => vi.fn(async () => ({ status: 'done' })));
const kept = vi.hoisted(() => vi.fn(async () => ({ status: 'kept' })));

vi.mock('@capacitor/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@capacitor/core')>()),
  Capacitor: { getPlatform: () => 'android', isNativePlatform: () => true },
  registerPlugin: (name: string) => (name === 'MagicKeys' ? { read, kept, finish: async () => {} } : {}),
}));

import { nativeMagicKeys } from './native';

describe("the old version's keys, asked of the plugin", () => {
  it('asks to read again only when told to', async () => {
    await nativeMagicKeys!.read();
    await nativeMagicKeys!.read(true);
    expect(read.mock.calls).toEqual([[{ again: false }], [{ again: true }]]);
  });

  it('asks only whether they are there of `kept`, which reads nothing', async () => {
    read.mockClear();
    expect(await nativeMagicKeys!.kept()).toEqual({ status: 'kept' });
    expect(kept.mock.calls).toEqual([[]]);
    expect(read).not.toHaveBeenCalled();
  });
});
