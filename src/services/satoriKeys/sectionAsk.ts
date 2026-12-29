// What the Satori section asks the wallet to sign (SatoriFrame.ask, SatoriSectionPlugin's event `request`): checked
// before any screen and again at its yes, and what the answer does. Three methods, on Base, for the account the request
// names, which has to be in this wallet with Satori on (that it is the one the section is open on is the section's to
// see to: satori-native/src/app.js, walletOf): a transaction and typed data pass the extension's checks
// (background/evmParams.ts) and name the account and Base besides. Its alias's link is text the wallet writes itself,
// from the alias in the account's entry and the account, and it signs only what is equal to it to the letter: of what
// was asked it takes the time of issue, in digits.

import { hexToBytes } from '@noble/hashes/utils';
import { linkMessage } from '../../../satori-native/src/keys/link.js';
import { evmParamsRefusal, isAddress, isHexData, sameAddress } from '../../background/evmParams';
import type { NativeSatoriKeys, NativeSatoriSection, SatoriSectionRequest } from '../../platform/types';
import type { PendingEvmRequest } from '../../screens/dapp/DappApprovalEvm';
import { loadEvmModules } from '../chain/engine';

/** A request that passed: what the Sign screen shows, and for the link the text to keep if signed. */
export interface SectionAsk {
  pending: PendingEvmRequest;
  account: string;
  message?: string;
  /** A send of it went to the node unanswered: from then on, however it ends, it is not refused. */
  maybeSent?: boolean;
}

type Wallets = () => readonly { id: string; family?: string; address: string }[];

/** EIP-1193 and JSON-RPC: what the section is told. */
const DECLINED = 4001;
const REFUSED = -32602;
const FAILED = -32603;

/** The wallet of `account`, where it has Satori on and is in the wallet: asked as a request comes and at its yes. */
async function walletOf(account: string, keys: NativeSatoriKeys, wallets: Wallets) {
  const on = (await keys.list()).includes(account.toLowerCase());
  const wallet = wallets().find((w) => w.family === 'evm' && sameAddress(w.address, account));
  if (!on || !wallet) throw new Error('This account is not in your wallet with Satori on.');
  return wallet;
}

/** The link's text, where `params` ask for that of `address` to its own alias and nothing else. */
async function linkAsked(params: unknown[], address: string, keys: NativeSatoriKeys): Promise<string> {
  const [data, by] = params;
  const alias = /^alias: (0x[0-9a-fA-F]{40})$/m.exec(await keys.link(address))?.[1];
  // What is compared is every byte that would be signed, a byte-order mark too.
  const text = isHexData(data) ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(hexToBytes(data.slice(2))) : '';
  const issued = /\nissued: ([0-9]+)$/.exec(text)?.[1];
  const own = isAddress(by) && sameAddress(by, address);
  if (!own || !alias || !issued || text !== linkMessage({ alias, wallet: address, issued: Number(issued) })) {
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
      params,
      walletId: wallet.id,
      chainKey: 'base',
    },
    account: wallet.address,
    message,
  };
}

async function refuse(section: NativeSatoriSection, id: number, why: unknown, code = REFUSED): Promise<void> {
  await section.answer({ id, code, message: why instanceof Error ? why.message : String(why) });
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
    await answerSection(ask, { refused: e }, section, keys);
    return false;
  }
}

/** The one answer to a request that passed, sent to the section: a signature or a sent transaction's hash, or a no,
 *  the person's or, `refused` being why, the wallet's own. Where it may have been sent, neither no is said: Satori
 *  could send it again as new, a second payment. A signed link is kept in the account's entry first: where that fails,
 *  the signature does not leave the wallet. */
export async function answerSection(
  ask: SectionAsk,
  outcome: { result?: unknown; error?: unknown; refused?: unknown },
  section: NativeSatoriSection,
  keys: NativeSatoriKeys,
): Promise<void> {
  const id = Number(ask.pending.id);
  const { result } = outcome;
  if (typeof result !== 'string') {
    if (ask.maybeSent) {
      const message = "It may have been sent. Check your wallet's activity before you try again.";
      await section.answer({ id, code: FAILED, message });
    } else if (outcome.refused) {
      await refuse(section, id, outcome.refused);
    } else {
      await section.answer({ id, code: DECLINED, message: 'Declined in the wallet app.' });
    }
    return;
  }
  if (ask.message !== undefined) {
    try {
      await keys.relink(ask.account, { message: ask.message, signature: result });
    } catch (e) {
      // In the phone's own words (SatoriKeysPlugin).
      return refuse(section, id, e, FAILED);
    }
  }
  await section.answer({ id, result });
}
