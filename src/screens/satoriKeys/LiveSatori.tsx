// Settings > Satori (the Android app, where the Satori section is React Native's): for the open account, on and
// off. On is the Satori tab's own question and yes (SatoriKeysSheet); off takes the account's keys from this phone.

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { nativeSatoriKeys } from '#platform-native';
import { Toggle } from '../../components/Toggle';
import type { NativeSatoriKeys } from '../../platform/types';
import { turnSatoriOff, useSatoriSheet } from '../../services/satoriKeys/turnOn';
import { liveService, useLiveStore } from '../../store/liveStore';
import { hostedFrame } from '../dapp/DappApproval';
import { NEEDS_BASE, SatoriKeysSheet } from './SatoriKeysSheet';

const SWITCH = 'Satori for this account';
const OFF_SAYS = 'This phone no longer predicts for this account, and a stake made with it stays staked on Base.';
const UNREADABLE = 'Could not read which accounts have Satori on.';

/** Whether this build's Satori section is React Native's (the shell's switch): false until the shell has said. */
export function useSatoriSwitch(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => void nativeSatoriKeys?.on().then(setOn, () => undefined), []);
  return on;
}

export function LiveSatori({ keys }: { keys: NativeSatoriKeys }) {
  const wallet = useLiveStore((s) => s.wallets.find((w) => w.id === s.activeWalletId));
  const { ask, setAsk, busy, error, yes, no } = useSatoriSheet(liveService());
  const [on, setOn] = useState<boolean>();
  const [turnedOff, setTurnedOff] = useState(false);
  const [failed, setFailed] = useState('');
  const address = wallet?.family === 'evm' ? wallet.address : undefined;

  // Read as the screen opens, and again as the sheet goes, whatever was answered.
  useEffect(() => {
    if (!address || ask) return;
    keys.list().then(
      (list) => setOn(list.includes(address.toLowerCase())),
      () => setFailed(UNREADABLE),
    );
  }, [keys, address, ask]);

  if (!wallet || !address) return <p className="text-dim">{NEEDS_BASE}</p>;

  const onSwitch = (next: boolean) => {
    setFailed('');
    setTurnedOff(false);
    if (next) return setAsk({ kind: 'ask', name: wallet.name, address });
    void turnSatoriOff(keys, address).then(
      () => {
        setOn(false);
        setTurnedOff(true);
      },
      (e) => setFailed(e instanceof Error ? e.message : String(e)),
    );
  };

  return (
    <div data-testid="live-satori">
      {on !== undefined && (
        <div className="list-row" style={{ padding: 'var(--row-pad) 0', border: 0 }}>
          <span className="row-main">
            <span className="row-title" style={{ whiteSpace: 'normal' }}>{SWITCH}</span>
            <span className="desc-whole">{wallet.name}</span>
          </span>
          <Toggle checked={on} onChange={onSwitch} label={SWITCH} />
        </div>
      )}
      {turnedOff && (
        <p className="text-dim" role="status" style={{ margin: '10px 2px 0', lineHeight: 1.5 }}>
          {OFF_SAYS}
        </p>
      )}
      {failed && (
        <div className="banner danger" role="alert" style={{ marginTop: 10 }}>
          {failed}
        </div>
      )}
      {ask?.kind === 'ask' &&
        createPortal(
          hostedFrame(
            'satori-keys',
            <SatoriKeysSheet name={ask.name} address={ask.address} busy={busy} error={error} onYes={yes} onNo={no} />,
          ),
          document.body,
        )}
    </div>
  );
}
