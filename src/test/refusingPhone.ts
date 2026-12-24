// An Android phone's two stores, as NativeStorageAdapter sees them: the vault's (sealed with a Keystore key)
// and the preferences. Either can be made to refuse reads, as SecureVaultPlugin.kt does: the call rejects.

import type { StringStore } from '../platform/types';

export class PhoneStore implements StringStore {
  map: Map<string, string>;
  /** True for a read that is refused, given the key and the calls that led to it. */
  refuse: (key: string, stack: string) => boolean = () => false;
  refused = 0;
  writes: string[] = [];

  constructor(kept: [string, string][] = []) {
    this.map = new Map(kept);
  }

  async get(key: string): Promise<string | null> {
    Error.stackTraceLimit = 40;
    if (this.refuse(key, new Error().stack ?? '')) {
      this.refused++;
      throw new Error('Could not read the vault entry');
    }
    return this.map.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<void> {
    this.writes.push(key);
    this.map.set(key, value);
  }
  async remove(key: string): Promise<void> {
    this.writes.push(key);
    this.map.delete(key);
  }
  async keys(): Promise<string[]> {
    return [...this.map.keys()];
  }
}
