// Turning Satori on for the open account, where the Satori section is React Native's (the shell's switch). The
// wallet asks (screens/satoriKeys) as the Satori tab is chosen: an account with Base that has no keys on the phone.
// A yes makes its two Satori keys (derivedKeys.ts), signs the alias's link with the account and hands both to the
// phone to keep (SatoriKeysPlugin.kt): the same keys and the same link as the web view's way makes. A no is
// remembered, and stands while Satori is on for another account.

import { useEffect, useState } from 'react';
import { nativeSatoriKeys } from '#platform-native';
import { hexToBytes } from '@noble/hashes/utils';
import { linkMessage } from '../../../satori-native/src/keys/link.js';
import type { NativeSatoriKeys } from '../../platform/types';
import type { DappHostSession } from '../../screens/dapp/DappApproval';
import { useLiveStore } from '../../store/liveStore';
import { loadEvmModules } from '../chain/engine';
import { getStorage } from '../storage';

/** The accounts, by address in lower case, whose person said Not now. */
const NOT_NOW = 'satoriNotNow';

/** What the tab has to put to the person: the question, or that the open account has no Base. */
export type SatoriAsk = { kind: 'ask'; name: string; address: string } | { kind: 'no-base' };

const notNow = async () => (await getStorage().get<string[]>(NOT_NOW)) ?? [];

/** What to ask: null, nothing; undefined, nothing ever, where the Satori section is not React Native's. */
async function question(keys: NativeSatoriKeys, walletId: string | null): Promise<SatoriAsk | null | undefined> {
  if (!(await keys.on())) return undefined;
  const wallet = useLiveStore.getState().wallets.find((w) => w.id === walletId);
  if (!wallet) return null;
  const on = await keys.list();
  // With another account on, the section has something to show: nothing is put in its way.
  if (wallet.family !== 'evm') return on.length ? null : { kind: 'no-base' };
  const address = wallet.address.toLowerCase();
  if (on.includes(address) || (on.length && (await notNow()).includes(address))) return null;
  return { kind: 'ask', name: wallet.name, address: wallet.address };
}

/** The yes, for the account that is open and unlocked in `service`. */
async function turnSatoriOn(keys: NativeSatoriKeys, service: DappHostSession['service'], name: string): Promise<void> {
  const evm = (await loadEvmModules())!;
  // From here to the put nothing waits: what is derived and signed is one account's.
  const address = service.getAddress();
  const pair = service.satoriDerivedKeys();
  const alias = evm.privateKeyToEvmKey(hexToBytes(pair.alias));
  alias.privateKey.fill(0);
  const created = Math.floor(Date.now() / 1000);
  const message = linkMessage({ alias: alias.address, wallet: address, issued: created });
  const { signature } = service.personalSignEvm(new TextEncoder().encode(message));
  await keys.put({ address, name, ...pair, link: { message, signature }, created });
}

/** What the Satori tab asks of the person, while it is in front and the wallet open, and the two answers to it. */
export function useSatoriAsk(session: DappHostSession, inFront: boolean) {
  const [ask, setAsk] = useState<SatoriAsk | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // Once React Native's section is seen to be there, it stays under a cover until this visit's question is
  // answered: else it would be seen for a moment before its sheet.
  const [section, setSection] = useState(false);
  const [known, setKnown] = useState(false);
  const { unlocked, activeWalletId } = session;

  useEffect(() => {
    if (!nativeSatoriKeys || !inFront || !unlocked) return;
    let current = true;
    question(nativeSatoriKeys, activeWalletId).then(
      (found) => {
        if (!current) return;
        setSection(found !== undefined);
        setAsk(found ?? null);
        setKnown(true);
      },
      // A phone that does not answer is not asked over: the section says what it cannot read.
      () => current && setKnown(true),
    );
    return () => {
      current = false;
      setKnown(false);
      setAsk(null);
      setError('');
    };
  }, [inFront, unlocked, activeWalletId]);

  /** The question is answered: the tab is the section's from here. What the section needs then goes here. */
  const answered = () => {
    setAsk(null);
    setError('');
  };

  const yes = async () => {
    if (ask?.kind !== 'ask') return;
    setBusy(true);
    setError('');
    try {
      await turnSatoriOn(nativeSatoriKeys!, session.service, ask.name);
      answered();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const no = () => {
    if (ask?.kind === 'ask') {
      const address = ask.address.toLowerCase();
      void notNow().then((list) => getStorage().set(NOT_NOW, [...new Set([...list, address])]));
    }
    answered();
  };

  return { ask, covers: !!ask || (section && !known), busy, error, yes, no };
}
