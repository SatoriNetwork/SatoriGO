// Shapes shared by the native app's platform layer (`#platform-native`) and the
// code that uses it. This file imports nothing, so anything may import it
// without pulling a native module into an extension build.

/** A flat string store: what the iOS Keychain and UserDefaults both are, seen
 *  from the web view. Values are opaque strings (the storage adapter JSON
 *  encodes them); a missing key reads as null.
 *
 *  A read that FAILS must reject. It must never answer null: for the vault
 *  keys "could not read" and "nothing stored" lead to opposite screens, and
 *  mistaking the first for the second would offer onboarding over a wallet
 *  that is still there. */
export interface StringStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

/** A GET answered by the phone's own HTTP stack, outside the web view, so the
 *  host's CORS headers do not matter. `data` is the parsed JSON body, or the
 *  raw text when the body is not JSON. Rejects only when no answer came. */
export type NativeGetJson = (url: string, timeoutMs: number) => Promise<{ status: number; data: unknown }>;
