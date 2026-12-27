// Turning Satori on and off for the open account, where the Satori section is React Native's (the shell's switch).
// The wallet asks (screens/satoriKeys) as the Satori tab is chosen, for an account with Base that has no keys on the
// phone, and again from Settings. A yes makes its two Satori keys (derivedKeys.ts), signs the alias's link with the
// account and hands both to the phone to keep (SatoriKeysPlugin.kt): the same keys and the same link as the web view's
// way makes. A no, or an off in Settings, is remembered, and stands while Satori is on for another account.

import { useCallback, useEffect, useState } from 'react';
import { nativeSatoriKeys } from '#platform-native';
import { hexToBytes } from '@noble/hashes/utils';
import { linkMessage } from '../../../satori-native/src/keys/link.js';
import type { NativeSatoriKeys } from '../../platform/types';
import type { DappHostSession } from '../../screens/dapp/DappApproval';
import { useLiveStore } from '../../store/liveStore';
import { loadEvmModules } from '../chain/engine';
import { getStorage } from '../storage';

/** The accounts, by address in lower case, whose person said Not now or turned Satori off. */
const NOT_NOW = 'satoriNotNow';

/** What the tab has to put to the person: the question, or that the open account has no Base. */
export type SatoriAsk = { kind: 'ask'; name: string; address: string } | { kind: 'no-base' };

const notNow = async () => (await getStorage().get<string[]>(NOT_NOW)) ?? [];
const keepNotNow = async (address: string) =>
  getStorage().set(NOT_NOW, [...new Set([...(await notNow()), address.toLowerCase()])]);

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

const ANOTHER_OPEN = 'A different account is open now, so Satori was not turned on. Tap Not now, then try again.';

/** The yes, for the account the sheet shows: it has to be the one open and unlocked in `service`. */
async function turnSatoriOn(
  keys: NativeSatoriKeys,
  service: DappHostSession['service'],
  shown: { name: string; address: string },
): Promise<void> {
  const evm = (await loadEvmModules())!;
  // From here to the put nothing waits: what is derived and signed is one account's.
  const address = service.getAddress();
  if (address.toLowerCase() !== shown.address.toLowerCase()) throw new Error(ANOTHER_OPEN);
  const pair = service.satoriDerivedKeys();
  const alias = evm.privateKeyToEvmKey(hexToBytes(pair.alias));
  alias.privateKey.fill(0);
  const created = Math.floor(Date.now() / 1000);
  const message = linkMessage({ alias: alias.address, wallet: address, issued: created });
  const { signature } = service.personalSignEvm(new TextEncoder().encode(message));
  await keys.put({ address, name: shown.name, ...pair, link: { message, signature }, created });
}

/** Off, from Settings: the phone forgets the account's keys, and the tab does not ask about it again. */
export async function turnSatoriOff(keys: NativeSatoriKeys, address: string): Promise<void> {
  await keys.remove(address);
  await keepNotNow(address).catch(() => undefined);
}

/** The question and its two answers, for whoever draws the sheet: the Satori tab, Settings. */
export function useSatoriSheet(service: DappHostSession['service']) {
  const [ask, setAsk] = useState<SatoriAsk | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  /** The sheet goes: answered, or no longer to be asked. */
  const close = useCallback(() => {
    setAsk(null);
    setError('');
  }, []);

  const yes = async () => {
    if (ask?.kind !== 'ask') return;
    setBusy(true);
    setError('');
    try {
      await turnSatoriOn(nativeSatoriKeys!, service, ask);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const no = () => {
    if (ask?.kind === 'ask') void keepNotNow(ask.address);
    close();
  };

  return { ask, setAsk, close, busy, error, yes, no };
}

/** What the Satori tab asks of the person, while it is in front and the wallet open. */
export function useSatoriAsk(session: DappHostSession, inFront: boolean) {
  const sheet = useSatoriSheet(session.service);
  const { setAsk, close } = sheet;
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
      close();
    };
  }, [inFront, unlocked, activeWalletId, setAsk, close]);

  return { ...sheet, covers: !!sheet.ask || (section && !known) };
}
