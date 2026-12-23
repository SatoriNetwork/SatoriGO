// THE FORCED APP-PASSWORD SETUP (the app-password design notes §12).
//
// It appears at launch for exactly one user: someone who has at least one wallet
// that opens with NO PASSWORD AT ALL, and no app password on this device to
// protect it with. `passwordless: true` means the vault is encrypted under an
// EMPTY passphrase, so the seed is effectively at rest in the clear and anyone
// who can use this computer can spend from it. The password is REQUIRED
// rather than nudged for, so this screen has no skip, no dismiss and
// no route around it: LiveApp renders it INSTEAD of the whole wallet, and the
// only way past is setting the password.
//
// WHAT MAKES FORCING DEFENSIBLE, and it is not optional. Forcing a password on
// someone who then forgets it costs them the wallet, and the recovery phrase
// becomes the only way back. On exactly these wallets that phrase is readable
// RIGHT NOW with nothing typed, and this screen is what takes that away. So it
// offers the backup BEFORE it does: "Show my recovery phrase first" works here
// because no password is needed yet, it opens the SAME reveal screen (and the
// same warnings) the wallet has always used, and it stays reachable next to the
// password fields for as long as the screen is up. There is no state in which
// the wallet demands a password and offers no way to save what the user has.
//
// A MIXED INSTALL IS THE INTERESTING ONE. Wallets that already have their own
// password are not touched by any of this: their seeds cannot be read without
// the password the user has not typed, so they stay v1 and migrate lazily, each
// asking once, with the existing option to decline. That means the user
// temporarily has MORE to remember, not less, which the summary at the end says
// out loud rather than leaving them to discover it at a lock screen. It is also
// the property that makes forcing safe: forgetting the new app password does not
// cost those wallets, because their own passwords still open them.
//
// THE ANDROID APP IS THE ONE EXCEPTION (services/phoneLock.ts): there the vault is
// sealed by the phone's Keystore and the app is an update of Magic, whose wallets
// opened by the phone's own lock. So there this screen is an OFFER with a "Not now",
// which is kept, and the wallet then opens by the phone's lock. Everything above
// stands for every other build, where the screen has no such button.

import { useEffect, useRef, useState } from 'react';
import { KeyRound, AlertTriangle, ShieldAlert, Eye } from 'lucide-react';
import { Button } from '../../components/Button';
import { PasswordField } from '../../components/TextField';
import { PasswordStrengthBar } from '../../components/PasswordStrengthBar';
import { BrandLogo } from '../../components/BrandLogo';
import { ConstellationField } from '../../components/ConstellationField';
import { belongsToSeedGroup, sameSeed, useLiveStore } from '../../store/liveStore';
import type { WalletSummary } from '../../services/chain/liveWallet';
import { sameSecretByAddress } from '../../services/chain/siblings';
import { MIN_PASSWORD_LENGTH } from '../../services/constants';
import { appName, inApp, isNativeShell } from '../../platform/shell';
import { opensByPhoneLock, phoneLockRefusal } from '../../services/phoneLock';
import { RevealSecretModal } from './RevealSecretModal';

/** "one" .. "ten", then the digits. Copy reads better in words at small counts,
 *  and a wallet list is small by nature. */
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
function count(n: number): string {
  return n < WORDS.length ? WORDS[n] : String(n);
}

/** "A", "A and B", "A, B and C". */
function nameList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The list's entries gathered into wallets AS THE PERSON COUNTS THEM. A wallet of words, and a
 *  single key, has an entry on each chain it is used on (the move from Magic makes
 *  "<name> (Ravencoin)" beside each of its wallets), and those are one wallet with one thing to write
 *  down. Which entries are of the same words is the store's to say (sameSeed). Two single keys are
 *  one only where their addresses prove it, never by a name: a key left out of the count is a key
 *  nobody wrote down. A phrase and a single key are never one, and Monero from its own 25 words is
 *  of no other entry's (belongsToSeedGroup). In the list's order, each wallet led by its first
 *  entry. */
function bySecret(wallets: WalletSummary[]): WalletSummary[][] {
  const gathered: WalletSummary[][] = [];
  for (const w of wallets) {
    const same = gathered.find(([first]) =>
      belongsToSeedGroup(w)
        ? belongsToSeedGroup(first) && sameSeed(wallets, first, w)
        : sameSecretByAddress(first, w) === true,
    );
    if (same) same.push(w);
    else gathered.push([w]);
  }
  return gathered;
}

/** What the BACKUP of these wallets is called. A 'pk' wallet (a Satori-style
 *  imported key) has no recovery phrase at all: its private key IS its backup,
 *  and telling that user to write down a phrase they do not have would be the
 *  one promise this screen must never make. */
function backupNoun(wallets: { kind: string }[]): string {
  const seed = wallets.some((w) => w.kind !== 'pk');
  const pk = wallets.some((w) => w.kind === 'pk');
  if (seed && pk) return 'recovery phrase or private key';
  return pk ? 'private key' : 'recovery phrase';
}

/** On a phone the keys cover the lower half of the screen. While a field of `block` is typed in, the
 *  whole block (the field and the line under it) is kept in view: at the focus, and again each time
 *  the page's room changes as the keys come up. Returns how to stop. */
function keepShownWhileTyping(block: HTMLElement): () => void {
  // Optional call: jsdom (unit tests) has no scrollIntoView.
  const show = () => block.scrollIntoView?.({ block: 'center' });
  show();
  window.addEventListener('resize', show);
  window.visualViewport?.addEventListener('resize', show);
  return () => {
    window.removeEventListener('resize', show);
    window.visualViewport?.removeEventListener('resize', show);
  };
}

export function LiveForceAppPassword() {
  const wallets = useLiveStore((s) => s.wallets);
  const completeForcedAppPassword = useLiveStore((s) => s.completeForcedAppPassword);
  const finishForcedAppPassword = useLiveStore((s) => s.finishForcedAppPassword);
  const revealPasswordlessBackup = useLiveStore((s) => s.revealPasswordlessBackup);
  const declineAppPassword = useLiveStore((s) => s.declineAppPassword);

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** "Not now" was tapped: the phone's lock is being asked. */
  const [leaving, setLeaving] = useState(false);
  /** Which wallet's backup is on screen, if any. */
  const [revealId, setRevealId] = useState<string | null>(null);
  /** Set once the password is in place: what moved, and what still asks. */
  const [done, setDone] = useState<{ migrated: string[]; kept: string[]; own: string[] } | null>(
    null,
  );

  // The wallets this screen exists for, and the ones it deliberately leaves
  // alone. In the state that shows this screen NO wallet is app-protected yet,
  // so every wallet is one or the other.
  // THE PHONE'S KEYBOARD. The field in use stays in view with what is under it, and a refusal is
  // brought into view: both would otherwise sit behind the keys.
  const stopShowing = useRef<(() => void) | null>(null);
  const whileTyping = {
    onFocus: (e: React.FocusEvent<HTMLDivElement>) => {
      stopShowing.current?.();
      stopShowing.current = isNativeShell() ? keepShownWhileTyping(e.currentTarget) : null;
    },
    onBlur: () => {
      stopShowing.current?.();
      stopShowing.current = null;
    },
  };
  useEffect(() => () => stopShowing.current?.(), []);
  const errorLine = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (error && isNativeShell()) errorLine.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  // WHAT IS SAID IS BY WALLET, NOT BY ENTRY (bySecret): counted once, under its first entry's
  // name, with one backup to show, the one of an entry that opens with nothing typed (`id`).
  // Setting the password still moves every entry.
  const counted = bySecret(wallets).map((entries) => {
    const open = entries.filter((w) => w.passwordless);
    return { id: (open[0] ?? entries[0]).id, name: entries[0].name, kind: entries[0].kind, open };
  });
  const unprotected = counted.filter((c) => c.open.length > 0);
  const ownPassword = counted.filter((c) => c.open.length === 0);
  const revealTarget = unprotected.find((w) => w.id === revealId) ?? null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`App password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError('App passwords do not match.');
      return;
    }
    // Named BEFORE the move: afterwards these are ordinary app-protected wallets
    // and nothing on the entry says which ones this screen just protected.
    const ownNames = ownPassword.map((w) => w.name);
    setBusy(true);
    const result = await completeForcedAppPassword(password);
    setBusy(false);
    if (!result.ok) {
      setError(result.error ?? 'Could not set the app password.');
      return;
    }
    setPassword('');
    setConfirm('');
    // ONE wallet, all of it moved, nothing left to explain: go straight in.
    // Anything else and the user is owed the state they are now in.
    if (counted.length <= 1 && result.kept.length === 0) {
      await finishForcedAppPassword();
      return;
    }
    // A wallet is protected once every entry of it that opened with no password has moved. The
    // store names what moved entry by entry, and each name answers for one entry. An entry that
    // could not be moved is named by itself (`kept`).
    const moved = [...result.migrated];
    const took = (name: string) => {
      const at = moved.indexOf(name);
      if (at >= 0) moved.splice(at, 1);
      return at >= 0;
    };
    const migrated = unprotected.filter((c) => c.open.map((w) => took(w.name)).every(Boolean)).map((c) => c.name);
    setDone({ migrated, kept: result.kept, own: ownNames });
  };

  // ---- what is happening, in the user's own arithmetic ----------------------
  const total = counted.length;
  const n = unprotected.length;
  const mixed = n < total;
  const headline = !mixed
    ? total === 1
      ? 'Your wallet opens with no password at all.'
      : `${total === 2 ? 'Both' : `All ${count(total)}`} of your wallets open with no password at all.`
    : n === 1
      ? `One of your ${count(total)} wallets opens with no password at all.`
      : `${count(n).replace(/^./, (c) => c.toUpperCase())} of your ${count(total)} wallets open with no password at all.`;
  const them = n === 1 ? 'it' : 'them';
  // A single key has no recovery phrase: where one is listed, the sentences about the backup name
  // the key too.
  const keyListed = unprotected.some((w) => w.kind === 'pk');
  const backup = keyListed ? backupNoun(unprotected) : `recovery ${n === 1 ? 'phrase' : 'phrases'}`;
  // "addresses or private key"; with both nouns, "addresses, recovery phrase or private key".
  const unchanged = `addresses${backup.includes(' or ') ? ',' : ' or'} ${backup}`;
  const restoredFrom = [unprotected.some((w) => w.kind !== 'pk') && 'recovery phrases', keyListed && 'private keys']
    .filter(Boolean)
    .join(' or ');

  // ---- the summary after the password is set --------------------------------
  if (done) {
    return (
      <div className="app-frame screen-enter" data-testid="live-force-app-password-done">
        <ConstellationField variant="calm" />
        <div className="lock-screen" style={{ justifyContent: 'flex-start', paddingTop: 26 }}>
          <div className="lock-brand" style={{ marginBottom: 14 }}>
            <BrandLogo slot="satori" size={56} alt="Satori Network" />
            <span className="brand-title">{appName()}</span>
          </div>
          <h2 style={{ marginBottom: 10 }}>Your app password is set</h2>

          {done.migrated.length > 0 && (
            <p className="text-dim force-pw-text" data-testid="live-force-app-password-protected">
              {done.migrated.length === 1
                ? `"${done.migrated[0]}" is protected by it now.`
                : `${count(done.migrated.length).replace(/^./, (c) => c.toUpperCase())} wallets are protected by it now: ${nameList(done.migrated)}.`}
            </p>
          )}

          {done.own.length > 0 && (
            <p className="text-dim force-pw-text" data-testid="live-force-app-password-still-own">
              {done.own.length === 1
                ? `"${done.own[0]}" still has its own password. It asks for it once, the next time you open it, and then it moves to your app password too.`
                : `${count(done.own.length).replace(/^./, (c) => c.toUpperCase())} wallets still have their own password: ${nameList(done.own)}. Each one asks for its own password once, the next time you open it, and then it moves to your app password too.`}
            </p>
          )}

          {done.own.length > 0 && (
            <div
              className="banner info"
              style={{ marginTop: 4, alignItems: 'flex-start' }}
              data-testid="live-force-app-password-both"
            >
              <span>
                Until then you need both: your app password to open {appName()}, and{' '}
                {done.own.length === 1 ? 'that password' : 'those passwords'} once each. Forgetting
                the app password does not lock you out of{' '}
                {done.own.length === 1 ? 'that wallet' : 'those wallets'}.
              </span>
            </div>
          )}

          {done.kept.length > 0 && (
            <div
              className="banner warning"
              style={{ marginTop: 8, alignItems: 'flex-start' }}
              data-testid="live-force-app-password-kept"
            >
              <AlertTriangle size={14} />
              <span>
                {done.kept.length === 1
                  ? `"${done.kept[0]}" could not be moved and still opens with no password.`
                  : `${count(done.kept.length).replace(/^./, (c) => c.toUpperCase())} wallets could not be moved and still open with no password: ${nameList(done.kept)}.`}{' '}
                {appName()} offers to move {done.kept.length === 1 ? 'it' : 'them'} again the next
                time {done.kept.length === 1 ? 'it is' : 'they are'} opened.
              </span>
            </div>
          )}

          <Button
            block
            style={{ marginTop: 18 }}
            data-testid="live-force-app-password-continue"
            onClick={() => void finishForcedAppPassword()}
          >
            Continue
          </Button>
        </div>
      </div>
    );
  }

  const setButton = (style: React.CSSProperties) => (
    <Button
      type="submit"
      block={!opensByPhoneLock}
      loading={busy}
      disabled={leaving}
      icon={busy ? undefined : <KeyRound size={15} />}
      style={style}
      data-testid="live-force-app-pw-submit"
    >
      Set app password
    </Button>
  );

  // ---- the blocking screen ---------------------------------------------------
  return (
    <div className="app-frame screen-enter" data-testid="live-force-app-password">
      <ConstellationField variant="calm" />
      <div className="lock-screen force-pw" style={{ justifyContent: 'flex-start', paddingTop: 22 }}>
        <div className="lock-brand" style={{ marginBottom: 12 }}>
          <BrandLogo slot="satori" size={56} alt="Satori Network" />
          <span className="brand-title">{appName()}</span>
        </div>

        <h2 style={{ marginBottom: 14 }}>Set a password for {appName()}</h2>

        {/* The problem, stated once, as text with a warning mark rather than a
            filled amber box: the screen already blocks everything else, it does
            not need to shout as well. */}
        <div className="force-pw-why" data-testid="live-force-app-password-why">
          <ShieldAlert size={16} aria-hidden="true" />
          <p>
            {headline}{' '}
            <span className="text-dim">
              Anyone who can {opensByPhoneLock ? 'unlock this phone' : `use ${inApp('this device', 'this computer')}`} can open {appName()} and spend from {them}.
            </span>
          </p>
        </div>

        <p className="text-dim force-pw-text">
          An app password fixes that. It encrypts {them} on this device, and {appName()} asks for it
          when it opens. Nothing about your coins, {unchanged} changes.
        </p>

        <p className="text-faint force-pw-text" data-testid="live-force-app-password-wallets">
          {n === 1 ? 'Wallet with no password: ' : 'Wallets with no password: '}
          {nameList(unprotected.map((w) => w.name))}.
          {mixed && (
            <>
              {' '}
              {ownPassword.length === 1
                ? `"${ownPassword[0].name}" already has its own password and is not changed here.`
                : `${count(ownPassword.length).replace(/^./, (c) => c.toUpperCase())} wallets already have their own passwords and are not changed here.`}
            </>
          )}
        </p>

        {/* THE BACKUP, OFFERED BEFORE IT IS TAKEN AWAY. Always here, never behind
            a step the user has to finish first: a screen that demands a password
            and hides the way to the phrase is the one thing this must not be. */}
        <div className="card force-pw-backup" data-testid="live-force-app-password-backup">
          <span className="row-title">Back up first</span>
          <p className="text-dim force-pw-text" style={{ margin: '3px 0 8px' }}>
            Right now you can still see the {backupNoun(unprotected)} of{' '}
            {n === 1 ? 'this wallet' : 'these wallets'} without typing anything. After this step you
            will need your app password to see {n === 1 ? 'it' : 'them'} again. Write{' '}
            {n === 1 ? 'it' : 'them'} down somewhere only you can reach.
          </p>
          {unprotected.map((w, i) => (
            <Button
              key={w.id}
              block
              variant="secondary"
              size="sm"
              icon={<Eye size={14} />}
              style={{ marginTop: i === 0 ? 0 : 7 }}
              data-testid={`live-force-app-password-reveal-${i}`}
              onClick={() => setRevealId(w.id)}
            >
              {n === 1
                ? `Show my ${w.kind === 'pk' ? 'private key' : 'recovery phrase'} first`
                : `${w.name}: show ${w.kind === 'pk' ? 'private key' : 'recovery phrase'}`}
            </Button>
          ))}
        </div>

        <form onSubmit={submit} style={{ width: '100%', marginTop: 12 }}>
          {/* The keyboard's own key says where it leads: on to the second field, then "go", which
              sends the form. A field that says nothing gets "done" in the phone app, which only
              closes the keys (services/phoneGestures.ts). */}
          <div {...whileTyping}>
            <PasswordField
              label="App password"
              showLabel="Show password"
              hideLabel="Hide password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                setError('');
              }}
              placeholder="Choose an app password"
              enterKeyHint="next"
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                // Half a form is not sent. Android's "next" moves on by itself; a Return gets here.
                e.preventDefault();
                e.currentTarget.form?.querySelector<HTMLInputElement>('[data-testid="live-force-app-pw-confirm"]')?.focus();
              }}
              testId="live-force-app-pw-new"
            />
            <PasswordStrengthBar password={password} />
          </div>
          <div {...whileTyping}>
            <PasswordField
              label="Confirm app password"
              showLabel="Show password"
              hideLabel="Hide password"
              value={confirm}
              onChange={(e) => {
                setConfirm(e.target.value);
                setError('');
              }}
              placeholder="Enter it again"
              enterKeyHint="go"
              testId="live-force-app-pw-confirm"
            />
          </div>

          {/* The SAME sentences the Settings setup screen has always said, in the
              same order: what losing it costs, and that it cannot be removed.
              One quiet note under the fields they are about, not a second
              amber box. */}
          <p className="text-dim force-pw-text force-pw-note" data-testid="live-force-app-password-warning">
            If you lose this password, the wallets it protects can only be restored from their{' '}
            {restoredFrom}. You can change it later in Settings, but you cannot take it off again.
          </p>

          {error && (
            <span
              ref={errorLine}
              role="alert"
              data-testid="live-force-app-pw-error"
              style={{ fontSize: 11.5, color: 'var(--danger)', display: 'block', marginTop: 8 }}
            >
              {error}
            </span>
          )}

          {/* ONE button. No cancel, no "later", no close: see the header. The Android
              app alone has "Not now" beside it, so the choice is seen without scrolling. */}
          {opensByPhoneLock ? (
            <div style={{ display: 'flex', gap: 9, marginTop: 12 }}>
              <Button
                type="button"
                variant="secondary"
                loading={leaving}
                disabled={busy}
                style={{ flexShrink: 0, whiteSpace: 'nowrap' }}
                data-testid="live-force-app-pw-not-now"
                onClick={() => {
                  setLeaving(true);
                  // On to the wallet, or to its lock screen: either way this screen goes.
                  void declineAppPassword().finally(() => setLeaving(false));
                }}
              >
                Not now
              </Button>
              {setButton({ flex: 1 })}
            </div>
          ) : (
            setButton({ marginTop: 12 })
          )}
          {/* The move takes seconds on a phone, and a spinner alone does not say it is working. */}
          {busy && (
            <p className="text-dim force-pw-text" role="status" data-testid="live-force-app-pw-busy" style={{ marginTop: 8, textAlign: 'center' }}>
              Encrypting your {n === 1 ? 'wallet' : 'wallets'} with this password. This takes a little while: keep{' '}
              {appName()} open.
            </p>
          )}
          {opensByPhoneLock && (
            <p className="text-faint force-pw-text" data-testid="live-force-app-pw-not-now-means" style={{ marginTop: 8 }}>
              Not now leaves your {n === 1 ? 'wallet as it is' : 'wallets as they are'}: anyone who can unlock this
              phone can open {appName()}. You can set a password later in Settings, Security.
            </p>
          )}
        </form>
      </div>

      {revealTarget && (
        <RevealSecretModal
          kind={revealTarget.kind === 'pk' ? 'key' : 'seed'}
          noPassword
          noPasswordNote="This wallet has no password yet, so the secret is shown directly."
          reveal={async () => {
            const found = await revealPasswordlessBackup(revealTarget.id);
            // The phone's lock kept it shut (the Android app): back to this screen, which says so.
            const refusal = found ? null : phoneLockRefusal();
            if (refusal) {
              setRevealId(null);
              setError(refusal);
            }
            return found ? found.secret : null;
          }}
          onClose={() => setRevealId(null)}
          notes={
            <p className="text-dim" style={{ fontSize: 12, margin: '0 0 10px', lineHeight: 1.5 }}>
              {revealTarget.kind === 'pk' ? 'Private key' : 'Recovery phrase'} of &quot;
              {revealTarget.name}&quot;. Write it down before you set the app password.
            </p>
          }
        />
      )}
    </div>
  );
}
