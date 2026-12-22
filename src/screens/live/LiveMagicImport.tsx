// MAGIC'S KEYS, MOVED IN (services/magicImport.ts). The Android app is an update of Magic, so on its
// first open this screen stands before the wallet: it lists what Magic held, makes each wallet and
// checks its address. With nothing to move it is only the boot spinner. Magic's files are never
// changed, so every way off this screen leaves the keys where they were: Continue records that the
// moving is over (keys.finish), "Skip for now" records nothing and the next open asks again. When an
// app password is set by then (after a Skip), it is asked for first, so the moved wallets are under it.

import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { BrandLogo } from '../../components/BrandLogo';
import { ConstellationField } from '../../components/ConstellationField';
import { PasswordField } from '../../components/TextField';
import { appName } from '../../platform/shell';
import { passwordSlot, savePasswordFor } from '../../services/biometricUnlock';
import type { NativeMagicKeys } from '../../platform/types';
import { planMagicImport, runMagicImport, type MagicItem, type MagicResult, type MagicTarget } from '../../services/magicImport';
import { liveService } from '../../store/liveStore';
import { BiometricUnlockButton } from './BiometricUnlockButton';
import { useBiometricUnlock } from './useBiometricUnlock';

const APP_SLOT = passwordSlot('app');

type View =
  | { kind: 'reading' }
  | { kind: 'password'; items: MagicItem[]; more: boolean }
  | { kind: 'found'; items: MagicItem[]; more: boolean; results: Record<string, MagicResult>; finished: boolean }
  | { kind: 'lost' }
  | { kind: 'failed' };

const wallets = (n: number) => `${n} ${n === 1 ? 'wallet' : 'wallets'}`;

function summary(items: MagicItem[], results: Record<string, MagicResult>): string {
  const n = items.length;
  const checked = items.filter((i) => results[i.key] && results[i.key] !== 'not-moved').length;
  if (checked < n) return `${checked} of ${n} checked.`;
  return n === 1 ? "Checked. Magic's copy stays on your phone." : `All ${n} checked. Magic's copies stay on your phone.`;
}

interface LiveMagicImportProps {
  keys: NativeMagicKeys;
  onDone: () => void;
  service?: MagicTarget;
}

export function LiveMagicImport({ keys, onDone, service }: LiveMagicImportProps) {
  const [view, setView] = useState<View>({ kind: 'reading' });
  const [busy, setBusy] = useState(false);
  /** The first run is under way: two at once would make every wallet twice. */
  const started = useRef(false);
  const [password, setPassword] = useState('');
  const [wrong, setWrong] = useState(false);
  const target = () => service ?? liveService();

  /** Over for good: never offered again. A marker that cannot be written only means being asked again. */
  const finish = async () => {
    setBusy(true);
    await keys.finish().catch(() => undefined);
    onDone();
  };

  const move = async () => {
    try {
      const answer = await keys.read();
      if (answer.status === 'none' || answer.status === 'done') return onDone();
      if (answer.status !== 'found') return setView({ kind: answer.status });
      const { items, unreadable } = planMagicImport(answer.values, answer.unreadable);
      const more = unreadable.length > 0;
      if (items.length === 0) return more ? setView({ kind: 'lost' }) : await finish();
      if ((await target().hasAppPassword()) && !target().appUnlocked()) return setView({ kind: 'password', items, more });
      await run(items, more);
    } catch {
      setView({ kind: 'failed' });
    }
  };

  const run = async (items: MagicItem[], more: boolean) => {
    try {
      setView({ kind: 'found', items, more, results: {}, finished: false });
      await runMagicImport(target(), items, (key, result) =>
        setView((v) => (v.kind === 'found' ? { ...v, results: { ...v.results, [key]: result } } : v)),
      );
      setView((v) => (v.kind === 'found' ? { ...v, finished: true } : v));
    } catch {
      setView({ kind: 'failed' });
    }
  };

  /** The app password, typed or handed over by the fingerprint: the move runs once it is right. */
  const open = async (entered: string) => {
    if (view.kind !== 'password') return false;
    let ok: boolean;
    try {
      ok = await target().unlockApp(entered);
    } catch {
      setView({ kind: 'failed' });
      return false;
    }
    setWrong(!ok);
    if (ok) void run(view.items, view.more);
    return ok;
  };
  const biometric = useBiometricUnlock(view.kind === 'password' ? APP_SLOT : null, open);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void move();
    // Once: `move` is new each render and must not start another.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (view.kind === 'reading') {
    return (
      <div className="app-frame" data-testid="live-magic-import-reading">
        <div className="result-screen">
          <span className="spinner lg" style={{ color: 'var(--accent)' }} />
        </div>
      </div>
    );
  }

  const heading =
    view.kind === 'found' || view.kind === 'password'
      ? `We found ${wallets(view.items.length)} from Magic`
      : view.kind === 'lost'
        ? "Magic's keys cannot be opened"
        : "Magic's keys could not be read right now";

  return (
    <div className="live-scope">
      <div className="app-frame screen-enter" data-testid={`live-magic-import-${view.kind}`}>
        <ConstellationField variant="calm" />
        <div className="lock-screen" style={{ justifyContent: 'flex-start', paddingTop: 22 }}>
          <div className="lock-brand" style={{ marginBottom: 12 }}>
            <BrandLogo slot="satori" size={56} alt="Satori Network" />
            <span className="brand-title">{appName()}</span>
          </div>
          <h2 style={{ marginBottom: 14 }}>{heading}</h2>

          {view.kind === 'found' && (
            <>
              {view.items.map((item) => {
                const result = view.results[item.key];
                return (
                  <div className="card" key={item.key} data-testid={`live-magic-wallet-${item.key}`} style={{ marginBottom: 8, textAlign: 'left', flexShrink: 0 }}>
                    <strong>{item.name}</strong>
                    {item.address && (
                      <div className="mono text-dim" style={{ wordBreak: 'break-all' }}>
                        {item.address}
                      </div>
                    )}
                    {result === 'not-moved' ? (
                      <div className="banner warning" style={{ marginTop: 6 }}>
                        Not moved. Your words are safe, enter them by hand.
                      </div>
                    ) : (
                      <div className="text-dim">{result ? 'Checked' : 'Checking…'}</div>
                    )}
                  </div>
                );
              })}
              {view.more && (
                <p className="text-dim" data-testid="live-magic-import-more">
                  Magic held more that could not be read. If a wallet is missing here, enter its written-down words by hand.
                </p>
              )}
              {view.finished && (
                <>
                  <p data-testid="live-magic-import-summary">{summary(view.items, view.results)}</p>
                  <Button block style={{ marginTop: 10 }} disabled={busy} onClick={() => void finish()}>
                    Continue
                  </Button>
                </>
              )}
            </>
          )}

          {view.kind === 'password' && (
            <form
              className="lock-form"
              onSubmit={(e) => {
                e.preventDefault();
                setBusy(true);
                void open(password).then((ok) => {
                  setBusy(false);
                  if (ok) void savePasswordFor(APP_SLOT, password);
                  else setPassword('');
                });
              }}
            >
              <p className="text-dim" style={{ marginBottom: 12 }}>
                Your app password protects your wallets. Enter it and these are moved in under it.
              </p>
              <PasswordField
                label="Password"
                showLabel="Show password"
                hideLabel="Hide password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                enterKeyHint="go"
                testId="live-magic-password"
                error={wrong ? 'Incorrect password. Try again.' : undefined}
              />
              <Button type="submit" block loading={busy} disabled={!password} style={{ marginTop: 16 }}>
                Unlock
              </Button>
              <BiometricUnlockButton {...biometric} />
              <Button type="button" block variant="secondary" style={{ marginTop: 10 }} onClick={onDone}>
                Skip for now
              </Button>
              <p className="text-faint" style={{ fontSize: 11, marginTop: 8 }}>
                If you skip, you are asked again the next time the app opens.
              </p>
            </form>
          )}

          {view.kind === 'lost' && (
            <>
              <p className="text-dim">
                Magic locked its keys with a lock key that stays on the phone. It is not on this phone (restoring a phone from
                a backup does not bring it), so no wallet was created.
              </p>
              <p>Your written-down words are the way back: enter them when you set up your wallet.</p>
              <Button block style={{ marginTop: 14 }} disabled={busy} onClick={() => void finish()}>
                Continue
              </Button>
            </>
          )}

          {view.kind === 'failed' && (
            <>
              <p className="text-dim">Magic&apos;s keys are still on your phone. If you skip, you are asked again the next time the app opens.</p>
              <Button
                block
                style={{ marginTop: 14 }}
                onClick={() => {
                  setView({ kind: 'reading' });
                  void move();
                }}
              >
                Try again
              </Button>
              <Button block variant="secondary" style={{ marginTop: 8 }} onClick={onDone}>
                Skip for now
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
