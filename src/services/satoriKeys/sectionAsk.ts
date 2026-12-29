// What the Satori section asks the wallet to sign (SatoriFrame.ask, SatoriSectionPlugin's event `request`): checked
// before any screen and again at its yes, and what the answer does. Three methods, on Base, for the account the request
// names, which has to be in this wallet with Satori on (that it is the one the section is open on is the section's to
// see to: satori-native/src/app.js, walletOf): a transaction and typed data pass the extension's checks
// (background/evmParams.ts) and name the account and Base besides. Its alias's link is text the wallet writes itself,
// from the alias in the account's entry and the account, and it signs only what is equal to it to the letter: of what
// was asked it takes the time of issue, in digits.

import { linkMessage } from '../../../satori-native/src/keys/link.js';
import { evmParamsRefusal } from '../../background/evmParams';
import type { NativeSatoriKeys, NativeSatoriSection, SatoriSectionRequest } from '../../platform/types';
import type { PendingEvmRequest } from '../../screens/dapp/DappApprovalEvm';
import { loadEvmModules } from '../chain/engine';

/** A request that passed: what the Sign screen shows, and for the link the text to keep if signed. */
export interface SectionAsk {
  pending: PendingEvmRequest;
  account: string;
  message?: string;
}

type Wallets = () => readonly { id: string; family?: string; address: string }[];

/** EIP-1193 and JSON-RPC: what the section is told. */
const DECLINED = 4001;
const REFUSED = -32602;
const FAILED = -32603;

const same = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

/** The message a personal_sign's bytes are, where they are text. */
const textOf = (data: string) => {
  if (!/^0x([0-9a-fA-F]{2})*$/.test(data)) return data;
  const bytes = Uint8Array.from(data.slice(2).match(/../g) ?? [], (b) => parseInt(b, 16));
  // A byte-order mark is kept: what is compared is every byte that would be signed.
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
};

/** The wallet of `account`, where it has Satori on and is in the wallet: asked as a request comes and at its yes. */
async function walletOf(account: string, keys: NativeSatoriKeys, wallets: Wallets) {
  const on = (await keys.list()).includes(account.toLowerCase());
  const wallet = wallets().find((w) => w.family === 'evm' && same(w.address, account));
  if (!on || !wallet) throw new Error('This account is not in your wallet with Satori on.');
  return wallet;
}

/** The link's text, where `params` ask for that of `address` to its own alias and nothing else. */
async function linkAsked(params: unknown[], address: string, keys: NativeSatoriKeys): Promise<string> {
  const [data, by] = params;
  const alias = /^alias: (0x[0-9a-fA-F]{40})$/m.exec(await keys.link(address))?.[1];
  const text = typeof data === 'string' ? textOf(data) : '';
  const issued = /\nissued: ([0-9]+)$/.exec(text)?.[1];
  if (!same(by, address) || !alias || !issued || text !== linkMessage({ alias, wallet: address, issued: Number(issued) })) {
    throw new Error('Your wallet signs only the link of this account to its own Satori alias.');
  }
  return text;
}

/** What a transaction or typed data must be: what any site's must, and then its account and Base named. */
async function callChecked(method: 'eth_sendTransaction' | 'eth_signTypedData_v4', params: unknown[], address: string) {
  const evm = (await loadEvmModules())!;
  const base = evm.evmChainByKey('base')!;
  const refusal = evmParamsRefusal(method, params, address, base, evm);
  // Its words are for a website: here it is Satori that asks.
  if (refusal) throw new Error(refusal.message.replace('this site', 'Satori'));
  if (method === 'eth_sendTransaction') {
    if ((params[0] as { from?: unknown }).from === undefined) throw new Error('The transaction does not name its account.');
  } else if (evm.typedDataChainId(evm.parseTypedData(params[1])) !== base.chainId) {
    throw new Error('The typed data does not name Base.');
  }
}

async function check(asked: SatoriSectionRequest, keys: NativeSatoriKeys, wallets: Wallets): Promise<SectionAsk> {
  const { method } = asked;
  if (method !== 'personal_sign' && method !== 'eth_sendTransaction' && method !== 'eth_signTypedData_v4') {
    throw new Error('Your wallet cannot do this for Satori.');
  }
  const wallet = await walletOf(asked.account, keys, wallets);
  const params = JSON.parse(asked.params) as unknown[];
  let message: string | undefined;
  if (method === 'personal_sign') message = await linkAsked(params, wallet.address, keys);
  else await callChecked(method, params, wallet.address);
  return {
    pending: {
      id: String(asked.id),
      origin: 'Satori',
      method,
      params: method === 'personal_sign' ? [params[0], wallet.address] : params,
      walletId: wallet.id,
      chainKey: 'base',
    },
    account: wallet.address,
    message,
  };
}

async function refuse(section: NativeSatoriSection, id: number, why: unknown): Promise<void> {
  await section.answer({ id, code: REFUSED, message: why instanceof Error ? why.message : String(why) });
}

/** The request to put on the Sign screen; null where it was refused, the section told why. */
export async function sectionAsk(
  asked: SatoriSectionRequest,
  section: NativeSatoriSection,
  keys: NativeSatoriKeys,
  wallets: Wallets,
): Promise<SectionAsk | null> {
  try {
    return await check(asked, keys, wallets);
  } catch (e) {
    await refuse(section, asked.id, e);
    return null;
  }
}

/** Asked again at the yes, before anything is signed or sent. False: not any more, and the section has been told. */
export async function stillAllowed(
  ask: SectionAsk,
  section: NativeSatoriSection,
  keys: NativeSatoriKeys,
  wallets: Wallets,
): Promise<boolean> {
  try {
    await walletOf(ask.account, keys, wallets);
    return true;
  } catch (e) {
    await refuse(section, Number(ask.pending.id), e);
    return false;
  }
}

/** The person's answer to `ask`, sent to the section: a signature, or a sent transaction's hash. A signed link is
 *  kept in the account's entry first: where that fails, the signature does not leave the wallet. `maybeSent`: a send
 *  of this request's went to the node unanswered, so a no is not said to be one. */
export async function answerSection(
  ask: SectionAsk,
  outcome: { result?: unknown; error?: unknown; maybeSent?: boolean },
  section: NativeSatoriSection,
  keys: NativeSatoriKeys,
): Promise<void> {
  const id = Number(ask.pending.id);
  const { result } = outcome;
  if (typeof result !== 'string') {
    await section.answer(
      outcome.maybeSent
        ? { id, code: FAILED, message: "It may have been sent. Check your wallet's activity before you try again." }
        : { id, code: DECLINED, message: 'Declined in the wallet app.' },
    );
    return;
  }
  if (ask.message !== undefined) {
    try {
      await keys.relink(ask.account, { message: ask.message, signature: result });
    } catch {
      await section.answer({ id, code: FAILED, message: 'Your phone could not save the new link. Try again.' });
      return;
    }
  }
  await section.answer({ id, result });
}
