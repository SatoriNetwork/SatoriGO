// MAGIC'S KEYS, MOVED IN (services/magicImport.ts). The Android app is an update of Magic, so on its
// first open this screen stands before the wallet: it lists what Magic held, makes each wallet and
// checks its address. On the screen Magic is "the old version": the app those people had called itself
// Satori everywhere they saw it, and it is one app updated, so never "the old app". With nothing to move it is only the boot spinner. Magic's files are never
// changed, so every way off this screen leaves the keys where they were. A later open shows it only
// when it has something new to tell. A set app password is asked first, so the wallets move under it.
// Asked for again (`again`), it goes through all of them once more and always says what it found; no later
// open follows from that, so it promises none.

import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { BrandLogo } from '../../components/BrandLogo';
import { ConstellationField } from '../../components/ConstellationField';
import { PasswordField } from '../../components/TextField';
import { appName } from '../../platform/shell';
import { passwordSlot, savePasswordFor } from '../../services/biometricUnlock';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import type { NativeMagicKeys } from '../../platform/types';
import {
  isHalf,
  isIn,
  magicIsOver,
  magicShowedOnRavencoin,
  magicTold,
  magicWaits,
  planMagicImport,
  readMagicNote,
  runMagicImport,
  writeMagicNote,
  type MagicItem,
  type MagicNote,
  type MagicResult,
  type MagicTarget,
} from '../../services/magicImport';
import { liveService } from '../../store/liveStore';
import { BiometricUnlockButton } from './BiometricUnlockButton';
import { useBiometricUnlock, type Opened } from './useBiometricUnlock';
import { BRING_AGAIN } from './useOldVersionKept';

const APP_SLOT = passwordSlot('app');

type View =
  | { kind: 'reading'; again?: boolean }
  | { kind: 'password'; items: MagicItem[]; unreadable: string[] }
  | { kind: 'found'; items: MagicItem[]; unreadable: string[]; results: Record<string, MagicResult>; finished: boolean }
  | { kind: 'lost' }
  | { kind: 'failed' };

/** Said wherever something of Magic's is not in: it is all still there, and uninstalling is what would lose it. */
const KEPT = "Nothing was deleted. Do not uninstall this app or clear its data: that would delete what the old version kept.";
/** The list is not all of it: said before KEPT, so a person who counts their rows knows one may be absent. */
const UNREAD = "Some of the old version's keys could not be read, so a wallet may be missing here.";
/** Magic's records of these can be the only way to their money, and only Magic's files hold them until the
 *  copy is made. */
const UNCOPIED = 'Your shared wallets and payment channels, if you have any, could not be copied yet.';

const wallets = (n: number) => `${n} ${n === 1 ? 'wallet' : 'wallets'}`;

/** The wallets that are in: made and checked at this look, or found already there. */
const inNow = (items: MagicItem[], results: Record<string, MagicResult>) => items.filter((i) => isIn(results[i.key]));

/** Where the wallets are once the move has ended, saying only what is true of that end. `warned`: the warning
 *  under it says that nothing was deleted, so it is not said here too. */
function summary(items: MagicItem[], results: Record<string, MagicResult>, warned: boolean): string {
  const n = items.length;
  const moved = inNow(items, results).length;
  // Not "yet" where one was removed: that one is not coming.
  const yet = items.some((i) => results[i.key] === 'removed') ? '' : ' yet';
  if (moved === 0) return n === 1 ? `This wallet is not in the new version${yet}.` : `None of these wallets is in the new version${yet}.`;
  if (moved < n) return `${moved} of ${n} wallets ${moved === 1 ? 'is' : 'are'} now in the new version.`;
  const here = `${n === 1 ? 'Your wallet is' : `${n === 2 ? 'Both' : `All ${n}`} wallets are`} now in the new version.`;
  return warned ? here : `${here} The old version's ${n === 1 ? 'copy stays' : 'copies stay'} on your phone.`;
}

const NO_RAVENCOIN = `Its ${RAVENCOIN_MAINNET.displayName} wallet could not be made yet.`;
/** Of a wallet the move cannot open, so never "Checked". */
const OWN_PASSWORD = 'Already here, under the password you gave it.';

/** What a row says of its wallet. */
function rowText(result: MagicResult | undefined): string {
  switch (result) {
    case undefined:
      return 'Checking…';
    case 'moved':
    case 'already':
      return 'Checked';
    case 'half':
      return `Checked. ${NO_RAVENCOIN}`;
    case 'own':
      return OWN_PASSWORD;
    case 'own-half':
      return `${OWN_PASSWORD} ${NO_RAVENCOIN}`;
    case 'removed':
      return (
        'The wallet at this address was removed, or a backup file took its place. The app does not add it back by itself. ' +
        `To bring it back, add a wallet, then tap “${BRING_AGAIN}”.`
      );
    case 'not-moved':
      return 'Not moved. It is still on your phone.';
  }
}

/** The move makes each wallet Magic showed on Ravencoin its Ravencoin wallet beside it (runMagicImport), and
 *  the addresses listed here are the Evrmore ones. This says so, and how to reach the other from home (ChainSwitcher). */
const RAVENCOIN_ROWS =
  `In the old version one wallet showed both ${EVRMORE_MAINNET.displayName} and ${RAVENCOIN_MAINNET.displayName}. ` +
  `The addresses listed here are the ${EVRMORE_MAINNET.displayName} ones. To see your ${RAVENCOIN_MAINNET.displayName} wallet, ` +
  `tap ${EVRMORE_MAINNET.displayName} at the top of the home screen, then tap ${RAVENCOIN_MAINNET.displayName}.`;

/** Said while the move runs, which can take a minute: a screen of "Checked" rows alone reads as stopped. */
function working(items: MagicItem[], results: Record<string, MagicResult>): string {
  const done = Object.keys(results).length;
  return done < items.length ? `Still working. ${done} of ${wallets(items.length)} done.` : 'Still working. Finishing up.';
}

/** The one line above the rows: first that it is working, then the answer, in the same spot. */
const LEAD = { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 14, flexShrink: 0 } as const;
const PARA = { marginTop: 12 } as const;

interface LiveMagicImportProps {
  keys: NativeMagicKeys;
  onDone: () => void;
  service?: MagicTarget;
  /** The person asked for the old version's wallets once more: what was moved or told before is set aside. */
  again?: boolean;
}

export function LiveMagicImport({ keys, onDone, service, again = false }: LiveMagicImportProps) {
  const [view, setView] = useState<View>({ kind: 'reading' });
  const [busy, setBusy] = useState(false);
  /** The first run is under way: two at once would make every wallet twice. */
  const started = useRef(false);
  const [password, setPassword] = useState('');
  const [wrong, setWrong] = useState(false);
  const target = () => service ?? liveService();
  /** What the person was told at an earlier open. */
  const note = useRef<MagicNote | null>(null);
  /** The app's copy of what else Magic held is made (the keys do not wait for it). */
  const copied = useRef(true);

  /** The one way out that keeps something: over for good, or what the person has now been told. */
  const settle = async (over: boolean, told: string, moved: string[] = [], owed = note.current?.owed) => {
    setBusy(true);
    const remember = () => writeMagicNote({ in: [...new Set([...(note.current?.in ?? []), ...moved])], told, owed });
    // A marker that cannot be written only means looking again. The note alone holds nobody up.
    if (over) await keys.finish().catch(remember);
    else void remember();
    onDone();
  };
  const leave = () => {
    if (view.kind === 'found') {
      const { items, unreadable, results } = view;
      const moved = inNow(items, results).map((i) => i.key);
      const owed = items.filter((i) => isHalf(results[i.key])).map((i) => i.key);
      void settle(magicIsOver(items, results, unreadable, copied.current), magicTold(items, results, unreadable), moved, owed);
    } else void settle(false, view.kind);
  };
  /** An end with no wallet to list: shown once, not at each open. */
  const end = (kind: 'lost' | 'failed') => (!again && note.current?.told === kind ? onDone() : setView({ kind }));

  const move = async () => {
    try {
      const answer = await keys.read(again);
      if (answer.status === 'none' || answer.status === 'done') return onDone();
      note.current = await readMagicNote();
      if (answer.status !== 'found') return end(answer.status);
      copied.current = answer.copied !== false;
      const { items, unreadable } = planMagicImport(answer.values, answer.unreadable);
      if (items.length === 0) {
        if (unreadable.length > 0) return end('lost');
        // Asked for, it is answered; else there is nothing to say.
        return again ? setView({ kind: 'found', items, unreadable, results: {}, finished: true }) : await settle(copied.current, '');
      }
      if ((await target().hasAppPassword()) && !target().appUnlocked() && (again || !note.current || (await magicWaits(target(), items, note.current))))
        return setView({ kind: 'password', items, unreadable });
      await run(items, unreadable);
    } catch {
      end('failed');
    }
  };

  const run = async (items: MagicItem[], unreadable: string[]) => {
    const before = again ? null : note.current;
    try {
      // A later open works behind the spinner until it has something new. No button stays to press:
      // a second run beside this one would take away what it had just made.
      setView(before ? { kind: 'reading', again: true } : { kind: 'found', items, unreadable, results: {}, finished: false });
      const results = await runMagicImport(
        target(),
        items,
        (key, result) => setView((v) => (v.kind === 'found' ? { ...v, results: { ...v.results, [key]: result } } : v)),
        before,
        again,
      );
      const told = magicTold(items, results, unreadable);
      // A wallet removed while its Ravencoin one was owed: a removal too, and no news.
      const gone = (before?.owed ?? []).filter((key) => results[key] === 'removed');
      const butRemoved = magicTold(items, { ...results, ...Object.fromEntries(gone.map((key) => [key, 'half' as const])) }, unreadable);
      if (before?.told === told || before?.told === butRemoved) {
        if (magicIsOver(items, results, unreadable, copied.current)) await keys.finish().catch(() => undefined);
        return onDone();
      }
      setView({ kind: 'found', items, unreadable, results, finished: true });
    } catch {
      end('failed');
    }
  };

  /** The app password, typed or handed over by the fingerprint: the move runs once it is right. */
  const open = async (entered: string): Promise<Opened> => {
    if (view.kind !== 'password') return 'failed';
    let ok: boolean;
    try {
      ok = await target().unlockApp(entered);
    } catch {
      setView({ kind: 'failed' });
      return 'failed';
    }
    setWrong(!ok);
    if (!ok) return 'wrong';
    void run(view.items, view.unreadable);
    return 'opened';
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
          {view.again && <p className="text-dim">Looking for the old version&apos;s wallets again.</p>}
        </div>
      </div>
    );
  }

  /** The move has ended and is not over, asked as the marker asks it: warned of above the list, where Continue
   *  cannot be pressed without it in sight. */
  const notOver = view.kind === 'found' && view.finished && !magicIsOver(view.items, view.results, view.unreadable, copied.current);
  /** A wallet of Magic's is not in, or may not even be listed. */
  const missing = view.kind === 'found' && (view.unreadable.length > 0 || inNow(view.items, view.results).length < view.items.length);
  const listed = view.kind === 'found' || view.kind === 'password' ? view.items.length : 0;
  const retry = `To try again, add a wallet, then tap “${BRING_AGAIN}”.`;
  const heading =
    view.kind === 'found' || view.kind === 'password'
      ? listed > 0
        ? `We found ${wallets(listed)} from the old version`
        : 'The old version kept no wallets on this phone'
      : view.kind === 'lost'
        ? "The old version's keys cannot be opened"
        : "The old version's keys could not be read right now";

  return (
    <div className="live-scope">
      <div className="app-frame screen-enter" data-testid={`live-magic-import-${view.kind}`}>
        <ConstellationField variant="calm" />
        <div className="lock-screen" style={{ justifyContent: 'flex-start', paddingTop: 22, ...(view.kind === 'found' && { overflow: 'hidden' }) }}>
          {/* The send screens' pair: what there is to read scrolls, Continue stays at the bottom. */}
          <div className={view.kind === 'found' ? 'send-scroll' : undefined} style={{ display: 'flex', flexDirection: 'column' }}>
            <div className="lock-brand" style={{ marginBottom: 12 }}>
              <BrandLogo slot="satori" size={56} alt="Satori Network" />
              <span className="brand-title">{appName()}</span>
            </div>
            <h2 style={{ marginBottom: 14 }}>{heading}</h2>

            {view.kind === 'found' && (
              <>
                {view.finished ? (
                  listed > 0 && <p data-testid="live-magic-import-summary" style={LEAD}>{summary(view.items, view.results, notOver)}</p>
                ) : (
                  <p data-testid="live-magic-import-working" style={LEAD}>
                    <span className="spinner" aria-hidden style={{ color: 'var(--accent)' }} />
                    <span>{working(view.items, view.results)}</span>
                  </p>
                )}
                {notOver && (
                  <div className="banner warning" data-testid="live-magic-import-warning" style={{ marginBottom: 14, textAlign: 'left', flexShrink: 0 }}>
                    {view.unreadable.length > 0 && `${UNREAD} `}
                    {!copied.current && `${UNCOPIED} `}
                    {KEPT}
                  </div>
                )}
                {view.items.map((item) => {
                  const result = view.results[item.key];
                  return (
                    <div className="card" key={item.key} data-testid={`live-magic-wallet-${item.key}`} style={{ marginBottom: 8, textAlign: 'left', flexShrink: 0 }}>
                      <strong style={{ overflowWrap: 'anywhere' }}>{item.name}</strong>
                      {item.address && (
                        <div className="mono text-dim" style={{ wordBreak: 'break-all' }}>
                          {item.address}
                        </div>
                      )}
                      {result === 'not-moved' || isHalf(result) ? (
                        <div className="banner warning" style={{ marginTop: 6 }}>
                          {rowText(result)}
                        </div>
                      ) : (
                        <div className="text-dim">{rowText(result)}</div>
                      )}
                    </div>
                  );
                })}
                {view.finished && (
                  <>
                    {/* Not of a Ravencoin wallet that is not there yet. */}
                    {inNow(view.items, view.results).some((i) => magicShowedOnRavencoin(i) && !isHalf(view.results[i.key])) && (
                      <p className="text-dim" data-testid="live-magic-import-ravencoin" style={PARA}>
                        {RAVENCOIN_ROWS}
                      </p>
                    )}
                    {notOver && (
                      <p className="text-dim" style={PARA}>
                        {again ? retry : 'The app tries again each time it opens.'}
                        {missing && ' If you wrote down the words or key of one that is missing, you can also add it yourself in the wallet.'}
                      </p>
                    )}
                  </>
                )}
              </>
            )}

            {view.kind === 'password' && (
              <form
                className="lock-form"
                // The heading's own gap is enough, and a small phone has no room for the form's on top.
                style={{ marginTop: 0 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  setBusy(true);
                  void open(password).then((opened) => {
                    setBusy(false);
                    if (opened === 'opened') void savePasswordFor(APP_SLOT, password);
                    else setPassword('');
                  });
                }}
              >
                <p className="text-dim" style={{ marginBottom: 12 }}>
                  {!again && note.current && 'Not everything from the old version is in yet. '}
                  Your app password protects your wallets. Enter it to move the old version&apos;s wallets in under it.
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
                  {again ? 'Cancel' : 'Skip for now'}
                </Button>
                <p className="text-faint" style={{ fontSize: 11, marginTop: 8 }}>
                  {!again && 'If you skip, you are asked again the next time the app opens. '}
                  {KEPT}
                </p>
              </form>
            )}

            {view.kind === 'lost' && (
              <>
                <p className="text-dim">The old version&apos;s keys are on this phone but cannot be opened, so no wallet was made from them.</p>
                <p className="text-dim" style={PARA}>
                  {KEPT} {again ? retry : 'The app looks again each time it opens.'}
                </p>
                <p style={PARA}>If you wrote down your words or keys, that is the way back: add them yourself in the wallet.</p>
                <Button block style={{ marginTop: 14 }} disabled={busy} onClick={leave}>
                  Continue
                </Button>
              </>
            )}

            {view.kind === 'failed' && (
              <>
                <p className="text-dim">
                  {KEPT}{' '}
                  {again ? 'Try again now, or cancel.' : 'Try again now, or skip: the app looks again each time it opens, and shows them once it can read them.'}
                </p>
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
                <Button block variant="secondary" style={{ marginTop: 8 }} disabled={busy} onClick={leave}>
                  {again ? 'Cancel' : 'Skip for now'}
                </Button>
              </>
            )}
          </div>
          {view.kind === 'found' && view.finished && (
            <div className="send-cta">
              <Button block disabled={busy} onClick={leave}>
                Continue
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
