// An Evrmore or Ravencoin asset's name.

/** As the chain has it: trimmed, upper-case up to the first # and as it is from there on. A unique
 *  asset's tag takes small letters, so ABC#a and ABC#A are two assets. */
export function normalizeAssetName(name: string): string {
  const text = name.trim();
  const tag = text.indexOf('#');
  return tag < 0 ? text.toUpperCase() : text.slice(0, tag).toUpperCase() + text.slice(tag);
}

/** What a unique asset's tag may hold, after its #. */
export const UNIQUE_TAG = /^[-A-Za-z0-9@$%&*()[\]{}_.?:]+$/;
