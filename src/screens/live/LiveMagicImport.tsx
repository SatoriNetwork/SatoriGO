// MAGIC'S KEYS, MOVED IN (services/magicImport.ts). The Android app is an update of Magic, so on its
// first open this screen stands before the wallet: it lists what Magic held, makes each wallet and
// checks its address. On the screen Magic is "the old version": the app those people had called itself
// Satori everywhere they saw it, and it is one app updated, so never "the old app". With nothing to move it is only the boot spinner. Magic's files are never
// changed, so every way off this screen leaves the keys where they were. A later open shows it only
// when it has something new to tell. A set app password is asked first, so the wallets move under it.
// Asked for again (`again`), it goes through all of them once more and always says what it found; no later
// open follows from that, so it promises none. Asked for on the locked screen, past a forgotten app password
// (`pastPassword`, services/magicWayBack.ts), nothing runs until they have read what will not come back and
// said so. An end that did not bring the wallets in keeps no note and leaves what the app password locked
// where it was, but at `stuck`: putting it back failed, and the first write stays.

import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { BrandLogo } from '../../components/BrandLogo';
import { ConstellationField } from '../../components/ConstellationField';
import { PasswordField } from '../../components/TextField';
import { appName } from '../../platform/shell';
import { passwordSlot, savePasswordFor } from '../../services/biometricUnlock';
import { EVRMORE_MAINNET, RAVENCOIN_MAINNET } from '../../services/chain/chainParams';
import { readyOnceDrawn } from '../../services/launchReady';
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
  staysUnderOwnPassword,
  writeMagicNote,
  type MagicItem,
  type MagicNote,
  type MagicResult,
  type MagicTarget,
} from '../../services/magicImport';
import type { LiveWalletService, WalletSummary } from '../../services/chain/liveWallet';
import { bringBackPastPassword, canBeAddedAgain, leftBehind, type AddAgain } from '../../services/magicWayBack';
import { forgetPhoneLock, passPhoneLock, phoneLockRefusal } from '../../services/phoneLock';
import { liveService, useLiveStore } from '../../store/liveStore';
import { BiometricUnlockButton } from './BiometricUnlockButton';
import { useBiometricUnlock, type Opened } from './useBiometricUnlock';
import { BRING_AGAIN } from './useOldVersionKept';
import { AddAgainLater, END_HEADING, WayBackNotDone, WontComeBack, type Namesakes, type NotDone } from './LiveWayBack';

const APP_SLOT = passwordSlot('app');

type View =
  | { kind: 'reading'; again?: boolean }
  | { kind: 'password'; items: MagicItem[]; unreadable: string[] }
  | { kind: 'found'; items: MagicItem[]; unreadable: string[]; results: Record<string, MagicResult>; finished: boolean }
  /** Past the password: the page before the press, and an end that did not bring them in. `own`: the keys
   *  that are here under a password of their own, which therefore do not come back. */
  | { kind: 'ask'; items: MagicItem[]; unreadable: string[]; left: WalletSummary[]; again: AddAgain<WalletSummary>[]; namesakes: Namesakes; own: string[] }
  | { kind: 'back'; end: NotDone; items: MagicItem[]; results: Record<string, MagicResult> }
  | { kind: 'lost' }
  /** `read`: the keys were read, so it is the moving that failed. */
  | { kind: 'failed'; read: boolean };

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

/** The name of the row of words whose first key this single key is, once that row is in. The move makes such
 *  a key no wallet of its own beside the words', so its row is where a person learns which wallet has it. */
function heldIn(item: MagicItem, items: MagicItem[], results: Record<string, MagicResult>): string | undefined {
  if (item.kind !== 'wif') return undefined;
  return items.find((w) => w.kind === 'words' && w.address === item.address && isIn(results[w.key]))?.name;
}

/** How to ask for them once more, from where Continue leads: the button is on the first screen while the app
 *  has no wallet, else on the page "Add wallet" opens. Nothing until the wallets are read. */
const askAgain = (purpose: string, hasWallet: boolean | undefined) =>
  hasWallet === undefined ? '' : `${purpose}, tap ${hasWallet ? '“Add wallet”, then ' : ''}“${BRING_AGAIN}”.`;

/** What a row says of its wallet. */
function rowText(result: MagicResult | undefined, inside?: string, hasWallet?: boolean): string {
  const where = inside === undefined ? '' : ` Its key is in “${inside}”.`;
  switch (result) {
    case undefined:
      return 'Checking…';
    case 'moved':
      return 'Checked';
    case 'already':
      return where ? `Checked.${where}` : 'Checked';
    case 'half':
      return `Checked.${where} ${NO_RAVENCOIN}`;
    case 'own':
      return OWN_PASSWORD;
    case 'own-half':
      return `${OWN_PASSWORD} ${NO_RAVENCOIN}`;
    case 'removed':
      return `The wallet at this address was removed, or a backup file took its place. The app does not add it back by itself. ${askAgain('To bring it back', hasWallet)}`;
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

/** Said once more than one is in: the old version could show its wallets of words and keys together, its "All
 *  Wallets", and home here shows one. Daily had a screen of its own there; here it is on Base, which the list
 *  under the wallet's name does not show from another network. */
const TOGETHER_ON_BOTH =
  `The old version could show all your wallets together, on ${EVRMORE_MAINNET.displayName} and ${RAVENCOIN_MAINNET.displayName} at once. ` +
  `Here the home screen shows one wallet on one network at a time. To see your other wallets, tap the wallet's name at the top of the home screen. ` +
  `To see a wallet on ${RAVENCOIN_MAINNET.displayName}, tap ${EVRMORE_MAINNET.displayName} at the top, then tap ${RAVENCOIN_MAINNET.displayName}. ` +
  `The addresses listed here are the ${EVRMORE_MAINNET.displayName} ones.`;
const TOGETHER =
  "The old version could show your wallets together. Here the home screen shows one wallet at a time. To see your other wallets, tap the wallet's name at the top of the home screen.";
const ONE_AT_A_TIME = 'The home screen shows one wallet at a time.';
const DAILY_ON_BASE = `Satori Daily is on Base. To see it, tap ${EVRMORE_MAINNET.displayName} at the top of the home screen, then Base, and open it there.`;
const TWO_OF_DAILY = `${ONE_AT_A_TIME} To see the other, tap the wallet's name at the top of the home screen.`;

/** Under the rows once the move has ended: how to see each of those that are in. */
function WhereTheyAre({ items, results }: { items: MagicItem[]; results: Record<string, MagicResult> }) {
  const here = inNow(items, results);
  /** Those the old version showed together, on Ravencoin too: all but Daily's. */
  const together = here.filter(magicShowedOnRavencoin);
  const daily = here.length - together.length;
  /** Not of a Ravencoin wallet that is not there yet. */
  const raven = together.some((i) => !isHalf(results[i.key]));
  const first = together.length > 1 ? (raven ? TOGETHER_ON_BOTH : TOGETHER) : raven ? RAVENCOIN_ROWS : null;
  let second: string | null = null;
  if (together.length === 0) second = daily > 1 ? TWO_OF_DAILY : null;
  else if (daily > 0) second = together.length > 1 ? DAILY_ON_BASE : `${ONE_AT_A_TIME} ${DAILY_ON_BASE}`;
  return (
    <>
      {first && (
        <p className="text-dim" data-testid={`live-magic-import-${raven ? 'ravencoin' : 'together'}`} style={PARA}>
          {first}
        </p>
      )}
      {second && (
        <p className="text-dim" data-testid="live-magic-import-others" style={PARA}>
          {second}
        </p>
      )}
    </>
  );
}

/** Said while the move runs, which can take a minute: a screen of "Checked" rows alone reads as stopped. */
function working(items: MagicItem[], results: Record<string, MagicResult>): string {
  const done = Object.keys(results).length;
  return done < items.length ? `Still working. ${done} of ${wallets(items.length)} done.` : 'Still working. Finishing up.';
}

/** A key of the old version: its name and address, and what became of it where something is to be said. */
function Row({ item, result, inside, hasWallet, bare = false }: { item: MagicItem; result?: MagicResult; inside?: string; hasWallet?: boolean; bare?: boolean }) {
  return (
    <div className="card" data-testid={`live-magic-wallet-${item.key}`} style={{ marginBottom: 8, textAlign: 'left', flexShrink: 0, overflowWrap: 'anywhere' }}>
      <strong>{item.name}</strong>
      {item.address && (
        <div className="mono text-dim" style={{ wordBreak: 'break-all' }}>
          {item.address}
        </div>
      )}
      {bare ? null : result === 'not-moved' || isHalf(result) ? (
        <div className="banner warning" style={{ marginTop: 6 }}>
          {rowText(result, inside)}
        </div>
      ) : (
        <div className="text-dim">{rowText(result, inside, hasWallet)}</div>
      )}
    </div>
  );
}

const BACK = 'Back to the password';

/** The one line above the rows: first that it is working, then the answer, in the same spot. */
const LEAD = { display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 14, flexShrink: 0 } as const;
const PARA = { marginTop: 12 } as const;

interface LiveMagicImportProps {
  keys: NativeMagicKeys;
  onDone: () => void;
  service?: MagicTarget & Pick<LiveWalletService, 'lockApp'>;
  /** The person asked for the old version's wallets once more: what was moved or told before is set aside. */
  again?: boolean;
  /** Asked on the locked screen by one who forgot the app password, the phone's lock just passed. */
  pastPassword?: boolean;
}

export function LiveMagicImport({ keys, onDone, service, again: askedAgain = false, pastPassword = false }: LiveMagicImportProps) {
  /** Past the password they asked for them once more too. */
  const again = askedAgain || pastPassword;
  /** A recovery code was made. It lies in the app password's record, which the way back takes away. */
  const codeMade = useLiveStore((s) => s.recoveryCodeSet);
  const [view, setView] = useState<View>({ kind: 'reading', again: pastPassword });
  const [busy, setBusy] = useState(false);
  /** The effect below starts `move` once: in development React runs an effect twice. */
  const started = useRef(false);
  /** Left before the press (below): a read that answers after that is nobody's. */
  const left = useRef(false);
  /** `run` is at work on the wallets; and the app was left since the app password was given. */
  const moving = useRef(false);
  const wasLeft = useRef(false);
  const [password, setPassword] = useState('');
  const [wrong, setWrong] = useState(false);
  /** Why "Try again" past the password did nothing: the phone's lock did not let it. */
  const [refusal, setRefusal] = useState<string | null>(null);
  const target = () => service ?? liveService();
  /** Locks the app where the app password's key is held: elsewhere there is nothing here to lock. */
  const lockHeld = () => {
    if (target().appUnlocked()) target().lockApp();
  };
  /** What the person was told at an earlier open. */
  const note = useRef<MagicNote | null>(null);
  /** The app's copy of what else Magic held is made (the keys do not wait for it). */
  const copied = useRef(true);

  /** Off the screen, keeping that it is over for good or what the person has now been told. (A later open with
   *  nothing new marks it over in `run`.) */
  const settle = async (over: boolean, told: string, moved: string[] = [], owed = note.current?.owed) => {
    setBusy(true);
    const remember = () => writeMagicNote({ in: [...new Set([...(note.current?.in ?? []), ...moved])], told, owed });
    // A marker that cannot be written only means looking again. The note alone holds nobody up.
    if (over) await keys.finish().catch(remember);
    else void remember();
    onDone();
  };
  const leave = () => {
    // Past the password, a note that calls a key "in" would keep it from ever coming: written once they are.
    if (pastPassword && !(view.kind === 'found' && view.items.length > 0)) return onDone();
    if (view.kind === 'found') {
      const { items, unreadable, results } = view;
      const moved = inNow(items, results).map((i) => i.key);
      const owed = items.filter((i) => isHalf(results[i.key])).map((i) => i.key);
      void settle(magicIsOver(items, results, unreadable, copied.current), magicTold(items, results, unreadable), moved, owed);
    } else void settle(false, view.kind);
  };
  /** An end with no wallet to list: shown once, not at each open. */
  const end = (kind: 'lost' | 'failed', read = false) => {
    // Past the password the press passed the phone's lock for this one read: the next one asks.
    if (pastPassword) forgetPhoneLock();
    return !again && note.current?.told === kind ? onDone() : setView(kind === 'lost' ? { kind } : { kind, read });
  };

  const move = async () => {
    let read = false;
    try {
      const answer = await keys.read(again);
      if (left.current) return;
      if (answer.status === 'none' || answer.status === 'done') return onDone();
      note.current = await readMagicNote();
      if (answer.status !== 'found') return end(answer.status);
      read = true;
      copied.current = answer.copied !== false;
      const { items, unreadable } = planMagicImport(answer.values, answer.unreadable);
      if (items.length === 0) {
        if (unreadable.length > 0) return end('lost');
        // Asked for, it is answered; else there is nothing to say.
        return again ? setView({ kind: 'found', items, unreadable, results: {}, finished: true }) : await settle(copied.current, '');
      }
      if (pastPassword) {
        // A damaged entry gives no address, so no wallet comes of it: with no other there is none to bring.
        if (!items.some((i) => i.address !== null)) return end('lost');
        const wallets = await liveService().listWallets();
        const own = items.filter((i) => staysUnderOwnPassword(wallets, i)).map((i) => i.key);
        const { lost, again: addable } = await canBeAddedAgain(leftBehind(items, wallets), items, wallets);
        const namesakes = [...wallets, ...items].map((w) => ({ id: (w.address ?? '').toLowerCase(), name: w.name }));
        return setView({ kind: 'ask', items, unreadable, left: lost, again: addable, namesakes, own });
      }
      if ((await target().hasAppPassword()) && !target().appUnlocked() && (again || !note.current || (await magicWaits(target(), items, note.current))))
        return setView({ kind: 'password', items, unreadable });
      await run(items, unreadable);
    } catch {
      if (!left.current) end('failed', read);
    }
  };

  const onRow = (key: string, result: MagicResult) =>
    setView((v) => (v.kind === 'found' ? { ...v, results: { ...v.results, [key]: result } } : v));

  /** Past the password, once they have said so. Pressed twice, it is the one run (magicWayBack.ts). */
  const bringIn = async (items: MagicItem[], unreadable: string[]) => {
    setView({ kind: 'found', items, unreadable, results: {}, finished: false });
    const { end: how, results } = await bringBackPastPassword(liveService(), items, onRow);
    // And for this one run, however it ended.
    forgetPhoneLock();
    setView(how === 'done' ? { kind: 'found', items, unreadable, results, finished: true } : { kind: 'back', end: how, items, results });
  };

  const tryAgain = async () => {
    setRefusal(null);
    if (pastPassword && !(await passPhoneLock())) return setRefusal(phoneLockRefusal());
    setView({ kind: 'reading' });
    void move();
  };

  const run = async (items: MagicItem[], unreadable: string[]) => {
    const before = again ? null : note.current;
    moving.current = true;
    try {
      // A later open works behind the spinner until it has something new to say.
      setView(before ? { kind: 'reading', again: true } : { kind: 'found', items, unreadable, results: {}, finished: false });
      const results = await runMagicImport(target(), items, onRow, before, again);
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
      end('failed', true);
    } finally {
      moving.current = false;
      // The lock that waited for the run, also where the person is back by now: a phone may hold a run until then.
      if (wasLeft.current) lockHeld();
    }
  };

  /** The app password, typed or handed over by the fingerprint: the move runs once it is right. One is tried at a
   *  time, so that one move is started. */
  const open = async (entered: string): Promise<Opened> => {
    if (view.kind !== 'password' || busy) return 'failed';
    wasLeft.current = false;
    setBusy(true);
    let ok: boolean;
    try {
      ok = await target().unlockApp(entered);
    } catch {
      setView({ kind: 'failed', read: true });
      return 'failed';
    } finally {
      setBusy(false);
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

  // This screen has no idle lock, so leaving the app is what locks. Past the password, from the spinner to the
  // press, leaving is "Back to the password"; only a page that has been seen is left: one still hidden while the
  // phone's own lock prompt closes throws nobody out. With the app password's key held, the app is locked and the
  // page stays with what it says. A run is never cut: left while one goes, `run` locks as it ends.
  const unpressed = pastPassword && (view.kind === 'reading' || view.kind === 'ask');
  useEffect(() => {
    let seen = false;
    const look = () => {
      if (document.visibilityState === 'visible') seen = true;
      else if (!unpressed) {
        wasLeft.current = true;
        if (!moving.current) lockHeld();
      } else if (seen) {
        left.current = true;
        onDone();
      }
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
    // Only as the page comes and goes: `onDone` is new at each render, and `seen` is to outlast them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unpressed]);

  /** Whether the app has a wallet, read as a page that has ended is shown: it says what to tap to ask again. */
  const [hasWallet, setHasWallet] = useState<boolean>();
  const ended = view.kind === 'lost' || (view.kind === 'found' && view.finished);
  useEffect(() => {
    if (ended) void target().listWallets().then((all) => setHasWallet(all.length > 0));
    // `target` is new at each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ended]);

  // Any page drawn here lets the launch animation leave. Not the spinner, which at most starts passes straight
  // on to the wallet.
  useEffect(() => {
    if (view.kind !== 'reading') readyOnceDrawn();
  }, [view.kind]);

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
  const hasList = view.kind === 'found' || view.kind === 'password' || view.kind === 'ask';
  /** The page before the press counts and lists the keys it can read: one with no address is no wallet. */
  const readable = view.kind === 'ask' ? view.items.filter((i) => i.address !== null) : [];
  /** Of those, the ones here already under a password of their own, and the ones that come back. */
  const own = view.kind === 'ask' ? readable.filter((i) => view.own.includes(i.key)) : [];
  const coming = readable.filter((i) => !own.includes(i));
  /** The first words of the page before the press. Beside a wallet here under its own password "it" or "they"
   *  would not say which, so those that come back are counted. With none to come, no new app password is
   *  promised: the app offers one only while some wallet has no password. */
  const comes =
    own.length === 0
      ? `${coming.length === 1 ? 'It comes' : 'They come'} back without the app password.`
      : coming.length === 0
        ? 'This takes the app password off.'
        : `${coming.length === 1 ? 'One of them comes' : `${coming.length} of them come`} back without the app password.`;
  /** Some of the old version's keys could not be read: what the page knows of its wallets is not all. */
  const unread = view.kind === 'ask' && (view.unreadable.length > 0 || readable.length < view.items.length);
  /** Every name on the page before the press, for the wallets that share one. */
  const names = view.kind === 'ask' ? [...view.items, ...view.left, ...view.again.map((a) => a.wallet)].map((w) => w.name) : [];
  const listed = view.kind === 'ask' ? readable.length : hasList ? view.items.length : 0;
  const retry = askAgain('To try again', hasWallet);
  /** Under "Try again", as the row that leads here says it. */
  const refused = refusal && (
    <p role="alert" style={{ color: 'var(--warning)', fontSize: 11.5, margin: '6px 2px 0', lineHeight: 1.5 }}>
      {refusal}
    </p>
  );
  /** What is read scrolls, and the buttons stay at the bottom. */
  const pinned = view.kind === 'found' || view.kind === 'ask' || view.kind === 'back';
  const heading = view.kind === 'back'
    ? END_HEADING[view.end]
    : hasList
      ? listed > 0
        ? `We found ${wallets(listed)} from the old version`
        : 'The old version kept no wallets on this phone'
      : view.kind === 'lost'
        ? "The old version's keys cannot be opened"
        : view.kind === 'failed' && view.read
          ? 'The wallets could not be moved in right now'
          : "The old version's keys could not be read right now";

  return (
    <div className="live-scope">
      <div className="app-frame screen-enter" data-testid={`live-magic-import-${view.kind}`}>
        <ConstellationField variant="calm" />
        <div className="lock-screen" style={{ justifyContent: 'flex-start', paddingTop: 22, ...(pinned && { overflow: 'hidden' }) }}>
          {/* The send screens' pair: what there is to read scrolls, Continue stays at the bottom. */}
          <div className={pinned ? 'send-scroll' : undefined} style={{ display: 'flex', flexDirection: 'column' }}>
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
                {view.items.map((item) => (
                  <Row key={item.key} item={item} result={view.results[item.key]} inside={heldIn(item, view.items, view.results)} hasWallet={hasWallet} />
                ))}
                {view.finished && (
                  <>
                    <WhereTheyAre items={view.items} results={view.results} />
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

            {view.kind === 'ask' && (
              <>
                <p style={{ marginBottom: 14 }}>
                  {comes}
                  {coming.length > 0 && ' After that, the app offers to set a new one.'}
                  {codeMade && ' Your recovery code stops working in the app then. Keep it: a backup file you saved before may ask for it.'}
                </p>
                {view.left.length > 0 && <WontComeBack left={view.left} names={names} unread={unread} codeMade={codeMade} />}
                {view.again.length > 0 && <AddAgainLater again={view.again} names={names} namesakes={view.namesakes} />}
                {unread && (
                  <div className="banner warning" style={{ marginBottom: 14, textAlign: 'left', flexShrink: 0 }}>
                    {UNREAD}
                  </div>
                )}
                {/* As the page after the run says of them, and above the words for those that come back. */}
                {own.map((item) => (
                  <Row key={item.key} item={item} result="own" />
                ))}
                {/* Said over the rows, so that none of them is read as one of those above. */}
                {view.left.length + view.again.length > 0 && coming.length > 0 && (
                  <p style={{ marginBottom: 8 }}>
                    <strong>{coming.length === 1 ? 'This one comes back:' : 'These come back:'}</strong>
                  </p>
                )}
                {coming.map((item) => (
                  <Row key={item.key} item={item} bare />
                ))}
              </>
            )}

            {view.kind === 'back' && (
              <WayBackNotDone
                end={view.end}
                kept={KEPT}
                missing={view.items.filter((i) => !isIn(view.results[i.key])).map((i) => <Row key={i.key} item={i} result={view.results[i.key]} />)}
              />
            )}

            {view.kind === 'password' && (
              <form
                className="lock-form"
                // The heading's own gap is enough, and a small phone has no room for the form's on top.
                style={{ marginTop: 0 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  // Sent while a password is being tried: dropped here, so that the field is left as it is.
                  if (busy) return;
                  void open(password).then((opened) => {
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
                <BiometricUnlockButton {...biometric} held={busy} />
                {/* Not while either check is at work: the move would run behind the lock screen. */}
                <Button type="button" block variant="secondary" style={{ marginTop: 10 }} disabled={busy || biometric.busy} onClick={onDone}>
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
                  {KEPT} {pastPassword ? 'The app password still locks your wallets.' : again ? retry : 'The app looks again each time it opens.'}
                </p>
                {!pastPassword && <p style={PARA}>If you wrote down your words or keys, that is the way back: add them yourself in the wallet.</p>}
                <Button block style={{ marginTop: 14 }} disabled={busy} onClick={leave}>
                  {pastPassword ? BACK : 'Continue'}
                </Button>
              </>
            )}

            {view.kind === 'failed' && (
              <>
                <p className="text-dim">
                  {KEPT}{' '}
                  {pastPassword
                    ? 'Try again now, or go back to the password.'
                    : again
                      ? 'Try again now, or cancel.'
                      : view.read
                        ? 'Try again now, or skip: the app tries again each time it opens.'
                        : 'Try again now, or skip: the app looks again each time it opens, and shows them once it can read them.'}
                </p>
                <Button block style={{ marginTop: 14 }} onClick={() => void tryAgain()}>
                  Try again
                </Button>
                {refused}
                <Button block variant="secondary" style={{ marginTop: 8 }} disabled={busy} onClick={leave}>
                  {pastPassword ? BACK : again ? 'Cancel' : 'Skip for now'}
                </Button>
              </>
            )}
          </div>
          {view.kind === 'found' && view.finished && (
            <div className="send-cta">
              <Button block disabled={busy} onClick={leave}>
                {pastPassword && view.items.length === 0 ? BACK : 'Continue'}
              </Button>
            </div>
          )}
          {view.kind === 'ask' && (
            <div className="send-cta">
              <Button block onClick={() => void bringIn(view.items, view.unreadable)}>
                {/* With none to come back the press is still the way past the app password. */}
                {coming.length === 0 ? 'Remove the app password' : coming.length === 1 ? 'Bring it in' : 'Bring them in'}
              </Button>
              <Button block variant="secondary" style={{ marginTop: 8 }} onClick={leave}>
                {BACK}
              </Button>
            </div>
          )}
          {view.kind === 'back' && (
            <div className="send-cta">
              {view.end === 'failed' && (
                <>
                  <Button block onClick={() => void tryAgain()}>
                    Try again
                  </Button>
                  {refused}
                </>
              )}
              {/* Stuck, what was written has no app password to go back to. */}
              <Button block variant={view.end === 'failed' ? 'secondary' : 'primary'} style={{ marginTop: view.end === 'failed' ? 8 : 0 }} onClick={leave}>
                {view.end === 'stuck' ? 'Continue' : BACK}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
