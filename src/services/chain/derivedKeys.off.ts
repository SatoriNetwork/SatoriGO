// The Satori page's two keys in every build but the Android app's, which alone has that page and
// alone asks for them (vite.config.ts picks, by `#derived-keys`). It is not beside derivedKeys.ts
// because that folder is refused in these builds. Nothing here calls it.

export type { SatoriDerivedKeys } from '../satoriPage/derivedKeys';

export const derivedKeysOf: typeof import('../satoriPage/derivedKeys').derivedKeysOf = () => {
  throw new Error('The Satori page is in the Android app alone.');
};
