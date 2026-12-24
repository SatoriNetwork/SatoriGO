// The phone's plugin over the old version's keys (platforms/android/.../MagicKeysPlugin.kt) on a phone that
// has none of them. Typed: a method the plugin gets is a type error here until it is answered too.
import type { NativeMagicKeys } from '../platform/types';

export const noMagicKeys: NativeMagicKeys = {
  read: async () => ({ status: 'none' }),
  kept: async () => ({ status: 'none' }),
  finish: async () => {},
};
