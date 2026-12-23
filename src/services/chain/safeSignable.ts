// Which of a shared wallet's payments (Safe) can be signed here: one rule for the screen's Sign button and for the
// alert while the app is closed. Types only from evm/, so a build without that engine carries none of it.

import type { SafeTxMeaning } from './evm/safe';

export const paysZeroAddress = (meaning: SafeTxMeaning): boolean =>
  (meaning.kind === 'coin' || meaning.kind === 'token') && /^0x0{40}$/i.test(meaning.to);

/** `version` is null for a Safe this wallet does not sign for. */
export const safeSignable = (version: string | null, meaning: SafeTxMeaning): boolean =>
  !!version && meaning.kind !== 'unsupported' && !paysZeroAddress(meaning);
