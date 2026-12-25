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
// becomes the only way back, but for keys of the old version still on the
// phone. On exactly these wallets that phrase is readable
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
import { KeyRound, ShieldAlert, Eye } from 'lucide-react';
import { Button } from '../../components/Button';
import { PasswordField } from '../../components/TextField';
import { PasswordStrengthBar } from '../../components/PasswordStrengthBar';
import { BrandLogo } from '../../components/BrandLogo';
import { ConstellationField } from '../../components/ConstellationField';
import { useLiveStore } from '../../store/liveStore';
import { MIN_PASSWORD_LENGTH } from '../../services/constants';
import { appName, inApp, isNativeShell } from '../../platform/shell';
import { opensByPhoneLock, phoneLockRefusal } from '../../services/phoneLock';
import { RevealSecretModal } from './RevealSecretModal';
import { backupNoun } from './walletKindTag';
import { IfPasswordLost } from './IfPasswordLost';
import { useOldVersionKept } from './useOldVersionKept';
import { byPassword, count, listed, MovedSentences, quoted, type Moved } from './appPasswordMove';
import { useTypedInView } from './useTypedInView';

export function LiveForceAppPassword() {
  const oldVersionKept = useOldVersionKept({ sure: true });
  const inStore = useLiveStore((s) => s.wallets);
  const setAppPassword = useLiveStore((s) => s.setAppPassword);
  const finishForcedAppPassword = useLiveStore((s) => s.finishForcedAppPassword);
  const revealPasswordlessBackup = useLiveStore((s) => s.revealPasswordlessBackup);
  const declineAppPassword = useLiveStore((s) => s.declineAppPassword);

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  /** The list as it stood when Set was pressed, held while Set is at work, and the screen speaks of that one: the
   *  store reads the list again before it answers, and over that list the offer says no wallet is left without a
   *  password. Not let go once the password is set: the offer is then on its way out. */
  const [pressedOn, setPressedOn] = useState<typeof inStore | null>(null);
  const wallets = pressedOn ?? inStore;
  const busy = pressedOn !== null;
  /** "Not now" was tapped: the phone's lock is being asked. */
  const [leaving, setLeaving] = useState(false);
  /** Which wallet's backup is on screen, if any. */
  const [revealId, setRevealId] = useState<string | null>(null);
  /** Set once the password is in place: what moved, and what still asks. */
  const [done, setDone] = useState<Moved | null>(null);

  // Each block typed in (a field and the line under it) stays above the keys, and a refusal is brought into view.
  const whileTyping = useTypedInView();
  const errorLine = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (error && isNativeShell()) errorLine.current?.scrollIntoView?.({ block: 'nearest' });
  }, [error]);

  // By wallet, not by entry, and namesakes told apart (appPasswordMove.tsx).
  const { counted, unprotected, ownPassword, apart, said, moved } = byPassword(wallets);
  const revealTarget = unprotected.find((w) => w.id === revealId) ?? null;

  // A read of the phone's store can be refused here: the page is then left as it is, to be pressed again.
  const handOver = () => finishForcedAppPassword().catch(() => {});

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
    setPressedOn(wallets);
    const result = await setAppPassword(password);
    // Written with none left behind is set, whatever failed after the move: no offer has a wallet left to name.
    if (!result.ok && !(result.written && result.kept.length === 0)) {
      setPressedOn(null);
      setError(result.error ?? 'Could not set the app password.');
      return;
    }
    setPassword('');
    setConfirm('');
    // ONE wallet, all of it moved, nothing left to explain: go straight in.
    // Anything else and the user is owed the state they are now in.
    if (counted.length <= 1 && ownPassword.length === 0 && result.kept.length === 0) {
      // Not after a lock meanwhile: its screen stands, and the handover would leave it for the wallet's.
      if (useLiveStore.getState().phase === 'force-app-password') await handOver();
      // Still here, the handover was refused: the password is set, and the end page says so.
      if (useLiveStore.getState().phase !== 'force-app-password') return;
    }
    // `moved` is this render's, of the list as it stood before the move.
    setDone(moved(result));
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

          <MovedSentences {...done} />

          <Button
            block
            style={{ marginTop: 18 }}
            data-testid="live-force-app-password-continue"
            onClick={() => void handOver()}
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
          {/* Where the old version's keys can be brought in past it, an app password does not fix that. */}
          {oldVersionKept
            ? `With an app password, ${appName()} asks for it when it opens, and ${n === 1 ? 'this wallet is' : 'they are'} encrypted on this device. Whoever can unlock this phone can still bring in the old version's wallets again.`
            : `An app password fixes that. It encrypts ${them} on this device, and ${appName()} asks for it when it opens.`}{' '}
          Nothing about your coins, {unchanged} changes.
        </p>

        <p className="text-faint force-pw-text" data-testid="live-force-app-password-wallets">
          {n === 1 ? 'Wallet with no password: ' : 'Wallets with no password: '}
          {listed(unprotected.map((c) => said(c)))}.
          {ownPassword.length > 0 && (
            <>
              {' '}
              {ownPassword.length === 1
                ? `${quoted(said(ownPassword[0]))} already has its own password and is not changed here.`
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
              // Its sheet derives a key of its own.
              disabled={busy || leaving}
              onClick={() => setRevealId(w.id)}
            >
              {n === 1
                ? `Show my ${w.kind === 'pk' ? 'private key' : 'recovery phrase'} first`
                : `${w.name}${apart(w)}: show ${w.kind === 'pk' ? 'private key' : 'recovery phrase'}`}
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
            <IfPasswordLost wallets={unprotected} /> You can change it later in Settings, but you cannot take it off again.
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
              phone can open {appName()}. You can set an app password later in Settings, Security.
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
              {revealTarget.name}&quot;{apart(revealTarget)}. Write it down before you set the app password.
            </p>
          }
        />
      )}
    </div>
  );
}
