import { MemoryStorageAdapter } from '../services/storage';

/** A store in memory with a list of every call made to it: for the store that nothing should touch. */
export class WatchedStorage extends MemoryStorageAdapter {
  calls: string[] = [];

  override async get<T>(key: string): Promise<T | undefined> {
    this.calls.push(`get ${key}`);
    return super.get<T>(key);
  }

  override async set(key: string, value: unknown): Promise<void> {
    this.calls.push(`set ${key}`);
    return super.set(key, value);
  }

  override async remove(key: string): Promise<void> {
    this.calls.push(`remove ${key}`);
    return super.remove(key);
  }

  override async keys(): Promise<string[]> {
    this.calls.push('keys');
    return super.keys();
  }

  override async clearNamespace(): Promise<void> {
    this.calls.push('clear');
    return super.clearNamespace();
  }

  /** All it holds, as text, to compare byte for byte. Read past the list of calls. */
  async everything(): Promise<string> {
    const keys = (await super.keys()).sort();
    return JSON.stringify(await Promise.all(keys.map(async (key) => [key, await super.get(key)])));
  }
}
