// What the Satori section asks the wallet to sign (SatoriFrame.ask, SatoriSectionPlugin's event `request`): checked
// before any screen, and what the answer does. For now its alias's link alone: the wallet writes that text itself, from
// the alias in the account's entry and the account, and signs only what is equal to it to the letter. Of what was asked
// it takes the time of issue, in digits.

import { linkMessage } from '../../../satori-native/src/keys/link.js';
import type { NativeSatoriKeys, NativeSatoriSection, SatoriSectionRequest } from '../../platform/types';
import type { PendingEvmRequest } from '../../screens/dapp/DappApprovalEvm';

/** A request that passed: what the Sign screen shows, and the link it will keep if signed. */
export interface SectionAsk {
  pending: PendingEvmRequest;
  account: string;
  message: string;
}

/** EIP-1193 and JSON-RPC: what the section is told. */
const DECLINED = 4001;
const REFUSED = -32602;
const FAILED = -32603;

const same = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

/** The message a personal_sign's bytes are, where they are text. */
const textOf = (data: string) => {
  if (!/^0x([0-9a-fA-F]{2})*$/.test(data)) return data;
  const bytes = Uint8Array.from(data.slice(2).match(/../g) ?? [], (b) => parseInt(b, 16));
  return new TextDecoder().decode(bytes);
};

async function check(
  asked: SatoriSectionRequest,
  keys: NativeSatoriKeys,
  wallets: () => readonly { id: string; family?: string; address: string }[],
): Promise<SectionAsk> {
  if (asked.method !== 'personal_sign') throw new Error('Your wallet cannot do this for Satori yet.');
  const account = asked.account;
  const on = (await keys.list()).includes(account.toLowerCase());
  const wallet = wallets().find((w) => w.family === 'evm' && same(w.address, account));
  if (!on || !wallet) throw new Error('This account is not in your wallet with Satori on.');
  const [data, by] = JSON.parse(asked.params) as unknown[];
  const alias = /^alias: (0x[0-9a-fA-F]{40})$/m.exec(await keys.link(wallet.address))?.[1];
  const text = typeof data === 'string' ? textOf(data) : '';
  const issued = /\nissued: ([0-9]+)$/.exec(text)?.[1];
  if (!same(by, wallet.address) || !alias || !issued || text !== linkMessage({ alias, wallet: wallet.address, issued: Number(issued) })) {
    throw new Error('Your wallet signs only the link of this account to its own Satori alias.');
  }
  return {
    pending: {
      id: String(asked.id),
      origin: 'Satori',
      method: 'personal_sign',
      params: [data, wallet.address],
      walletId: wallet.id,
      chainKey: 'base',
    },
    account: wallet.address,
    message: text,
  };
}

/** The request to put on the Sign screen; null where it was refused, the section told why. */
export async function sectionAsk(
  asked: SatoriSectionRequest,
  section: NativeSatoriSection,
  keys: NativeSatoriKeys,
  wallets: () => readonly { id: string; family?: string; address: string }[],
): Promise<SectionAsk | null> {
  try {
    return await check(asked, keys, wallets);
  } catch (e) {
    await section.answer({ id: asked.id, code: REFUSED, message: e instanceof Error ? e.message : String(e) });
    return null;
  }
}

/** The person's answer to `ask`, sent to the section. A signed link is kept in the account's entry first: where
 *  that fails, the signature does not leave the wallet. */
export async function answerSection(
  ask: SectionAsk,
  outcome: { result?: unknown; error?: unknown },
  section: NativeSatoriSection,
  keys: NativeSatoriKeys,
): Promise<void> {
  const id = Number(ask.pending.id);
  const signature = outcome.result;
  if (typeof signature !== 'string') {
    await section.answer({ id, code: DECLINED, message: 'Declined in the wallet app.' });
    return;
  }
  try {
    await keys.relink(ask.account, { message: ask.message, signature });
  } catch {
    await section.answer({ id, code: FAILED, message: 'Your phone could not save the new link. Try again.' });
    return;
  }
  await section.answer({ id, result: signature });
}
