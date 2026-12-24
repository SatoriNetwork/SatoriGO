// The words a person reads. An asset's name comes from strangers, so one is shown
// only when the wallet itself would vouch for it, and always through the
// wallet's sanitiser. No amount while balances are hidden.

import type { AlertPlace } from '../../platform/types';
import { formatAmount } from '../chain/amounts';
import { SATORI_ASSET } from '../chain/network';
import { displaySymbol, displayTokenName, MAX_DISPLAY_ASSET_NAME_LENGTH } from '../displaySymbol';
import { channelIn } from './read/channel';
import type { Told } from './rule';
import type { WatchAccount, WatchToken } from './watch';
import { normalizeAssetName } from '../chain/assetName';

export interface Alert {
  id: string;
  walletId: string;
  title: string;
  text: string;
  /** Where in the wallet a tap goes. Absent: the wallet's first page. */
  to?: AlertPlace;
}

export interface ChainWords {
  chainName: string;
  coin: string;
  /** EVM: the chain's own default tokens. */
  tokens?: readonly WatchToken[];
}

const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
/** A chain asset's name by its own rule: ABC#a and ABC#A are two. */
const sameAsset = (a: string, b: string) => normalizeAssetName(a) === normalizeAssetName(b);

/** What to call the asset, or null for one the person never chose. */
function symbolOf(account: WatchAccount, asset: string, words: ChainWords): string | null {
  if (asset === '') return words.coin;
  if (account.kind === 'evm') {
    const token = [...(words.tokens ?? []), ...(account.tokens ?? [])].find((t) => same(t.address, asset));
    return token ? token.symbol : null;
  }
  const chosen = (words.coin === 'EVR' && asset === SATORI_ASSET.name) || account.named?.some((n) => sameAsset(n, asset));
  return chosen ? asset : null;
}

/** A shared wallet on an EVM chain (Safe) says it in words of its own. Its tap goes to the first page: a switch of
 *  wallet keeps the EVM network on screen, so the shared wallets opened there could be another network's. */
const safeWaits = (name: string, words: ChainWords) => ({
  title: 'Payment needs your signature',
  text: `In ${displayTokenName(name)} on ${words.chainName}. Open Shared wallets to see it.`,
});

/** A shared wallet (multisig): what a member wrote is sealed, so this does not say that the person is wanted. */
const memberSigned = (name: string) => ({
  title: 'A member signed a payment',
  text: `Open Shared wallets in ${displayTokenName(name)} to see if it needs you.`,
  to: 'groups' as const,
});

/** A payment channel: its payer's note is sealed, so this does not say that money came, or how much. */
const channelUpdated = (name: string) => ({
  title: 'Payment channel updated',
  text: `Open ${displayTokenName(name)} to see it.`,
  to: 'channels' as const,
});

/** A channel whose lock ends soon. It holds where there is nothing to claim after all, and where the lock has ended:
 *  the phone may know of neither. */
const claimSoon = (name: string) => ({
  title: 'Check a payment channel',
  text: `Open ${displayTokenName(name)} and claim anything paid to you, before the payer takes it back.`,
  to: 'channels' as const,
});

/** The same in the lock's last stretch, in words of its own, so that it does not read as a repeat. */
const claimLast = (name: string) => ({
  title: 'Last chance: check a channel',
  text: `Its lock ends within days, or has ended. Open ${displayTokenName(name)} and claim anything paid to you, before the payer takes it back.`,
  to: 'channels' as const,
});

export function alertsFor(account: WatchAccount, news: readonly Told[], words: ChainWords, hideBalances: boolean): Alert[] {
  const where = `In ${displayTokenName(account.walletName)} on ${words.chainName}`;
  const alerts: Alert[] = [];
  // Assets the person never chose: one notice for all of them, however many came.
  const strange: string[] = [];
  for (const n of news) {
    // A notice posted again under its id takes its own place, without a second sound: for a channel every later note of
    // it does. Its money to be claimed has two places, so that the word in the lock's last stretch sounds too.
    const claimed = n.ref === 'last' ? `${account.key}|last` : account.key;
    const id = account.claim ? claimed : `${account.key}|${account.channel ? channelIn(n.ref) : n.ref}`;
    // No amount: the payment is to be read in the wallet before it is signed.
    if ('waits' in n) {
      const said = account.claim
        ? (n.ref === 'last' ? claimLast : claimSoon)(account.walletName)
        : account.safe
          ? safeWaits(account.safe.name || account.walletName, words)
          : account.channel
            ? channelUpdated(account.walletName)
            : memberSigned(account.walletName);
      alerts.push({ id, walletId: account.walletId, ...said });
      continue;
    }
    const symbol = symbolOf(account, n.asset, words);
    if (account.hidden?.some((h) => (account.kind === 'evm' ? same : sameAsset)(h, symbol ?? n.asset))) continue;
    if (symbol === null) {
      strange.push(n.ref);
      continue;
    }
    const title = hideBalances ? 'Money received' : `Received ${formatAmount(n.base, n.decimals)} ${displaySymbol(symbol, MAX_DISPLAY_ASSET_NAME_LENGTH)}`;
    alerts.push({ id, walletId: account.walletId, title, text: where });
  }
  if (strange.length) {
    // Named by the first of them, so that the same run come again is the same notice.
    const id = `${account.key}|new|${strange.sort()[0]}`;
    alerts.push({ id, walletId: account.walletId, title: 'New asset received', text: `${where}. Open the app to see it.` });
  }
  return alerts;
}
