// LOSING THE APP PASSWORD, in Settings > Security (the app-password design notes §13).
//
// Three things live here, and they are three because they answer three
// different failures:
//
//   RECOVERY CODE  "I forgot my password."      Recovers this install whole.
//   BACKUP FILE    "My computer is gone."       Recovers it onto another one.
//   RESTORE        "Put that file back."        Replaces what is here.
//
// The copy on all three is written for someone reading it in the emergency,
// not for someone browsing settings: it says what each one recovers, what it
// does NOT recover, and (for the code) that it is a second full key to the
// wallet rather than a convenience.
//
// Kept out of LiveSettings.tsx because that file is already long, and because
// everything here is one feature with one design doc behind it.

import { saveTextFile } from '../../services/saveFile';
import type { SavedFile } from '../../platform/types';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { AlertTriangle, Download, KeyRound, Upload } from 'lucide-react';
import { Button } from '../../components/Button';
import { TextField, PasswordField } from '../../components/TextField';
import { CopyButton } from '../../components/CopyButton';
import { useLiveStore, chainDisplayName, headerWalletName } from '../../store/liveStore';
import { EVM_NETWORK } from '../../services/chain/engine';
import type { BackupPreview, WalletSummary } from '../../services/chain/liveWallet';
import type { RestoreKey } from '../../services/chain/restoreKey';
import { isAndroid, nativeMagicKeys } from '#platform-native';
import { inApp } from '../../platform/shell';
import { backHeld } from '../../services/phoneGestures';
import { opensByPhoneLock } from '../../services/phoneLock';
import { useSecureWindow } from '../../services/secureWindow';
import { BACKUP_NOT_SAVED, backupAnswered, backupAsked } from '../../store/backupMark';
import { backupNoun, restoredFrom } from './walletKindTag';
import { apartFromNamesake, accountNumberOf } from './walletGroups';
import { walletsBySecret } from './walletsBySecret';
import { useTypedInView } from './useTypedInView';
import { useOldVersionKept } from './useOldVersionKept';
import { BringAgainPastPassword } from './BringAgainPastPassword';

/** The shortest an app password may be, mirrored for the backup file: a file
 *  someone else may hold is the one place a short password is worst. */
const MIN_PASSWORD = 8;

/**
 * Hand the browser a file to save.
 *
 * An object URL and a synthetic click, which is the only route an extension
 * page has without the `downloads` permission — and asking for a new permission
 * to save one file would be a worse trade than this. The URL is revoked on a
 * timer rather than immediately: revoking it in the same tick can cancel the
 * download it was created for.
 */
/** A stored network id as the user knows the chain: "Evrmore", "Monero",
 *  "EVM" (one account across every EVM chain), never the raw 'mainnet' or
 *  'xmr:mainnet' the file carries. An id this build cannot name (a file from
 *  a newer build) falls back to the id itself. */
export function backupNetworkLabel(network: string): string {
  if (network === EVM_NETWORK) return 'EVM';
  try {
    return chainDisplayName(network) || network;
  } catch {
    return network;
  }
}

/** The entries one wallet is called by: the first of each of its names, a name with its network's tag
 *  counting as that name. So an entry renamed since and a second account are each named, no name is
 *  ever left out, and one kept on several chains is said once. */
function namedBy(entries: WalletSummary[]): WalletSummary[] {
  return entries.filter((w, i) => entries.findIndex((o) => headerWalletName(o) === headerWalletName(w)) === i);
}

/** What one wallet is called where `shown` are all the entries named on the screen. */
function namesOf(entries: WalletSummary[], shown: WalletSummary[]): string {
  // U+2060 keeps the short address whole: a line breaks before it, never after its dots.
  return namedBy(entries).map((w) => w.name + apartFromNamesake(w, shown).replace('…', '…\u2060')).join(', ');
}

/** An entry that opens with a password of its own: not the app password, and not with none. */
const hasOwnPassword = (w: WalletSummary) => !w.appProtected && !w.passwordless;

/** Which password the entries of one wallet in a backup file will ask for, from what the file holds. */
function opensWith(entries: WalletSummary[]): string {
  const kinds = [...new Set(entries.map((w) => (w.appProtected ? 'the app password' : hasOwnPassword(w) ? 'its own password' : 'no password')))];
  return kinds.length > 1 ? `Part opens with ${kinds.join(', part with ')}` : `Opens with ${kinds[0]}`;
}

const accountsIn = (entries: WalletSummary[]) => new Set(entries.map(accountNumberOf)).size;

/** The entries named on a wallet's line: each name (namedBy), or its first account alone where it has
 *  several, which are then counted. A name each made one wallet read as many. */
function onItsLine(entries: WalletSummary[]): WalletSummary[] {
  if (accountsIn(entries) < 2) return namedBy(entries);
  return [entries.reduce((first, w) => (accountNumberOf(w) < accountNumberOf(first) ? w : first))];
}

/** One wallet as the preview says it, among the file's and among those a Replace removes. */
function walletLine(entries: WalletSummary[], shown: WalletSummary[]): string {
  const accounts = accountsIn(entries);
  return namesOf(onItsLine(entries), shown) + (accounts > 1 ? `, ${accounts} accounts` : '');
}

type Panel = 'none' | 'code' | 'backup' | 'restore';

export function RecoverySettings() {
  const recoveryCodeSet = useLiveStore((s) => s.recoveryCodeSet);
  const appPasswordSet = useLiveStore((s) => s.appPasswordSet);
  const [panel, setPanel] = useState<Panel>('none');
  const oldVersionKept = useOldVersionKept({ sure: true });

  // Not while a panel holds the screen (a restore being written, a code made or removed): another panel would
  // take it away, and its hold with it.
  const open = (next: Panel) => {
    if (!backHeld(document)) setPanel((p) => (p === next ? 'none' : next));
  };

  return (
    // `.stack`: the one gap between the screen's cards, in every state.
    <div className="stack">
      {/* No heading of its own: this is the whole of the Recovery screen now,
          and the Shell above it already says so. */}
      {/* WITHOUT AN APP PASSWORD THERE IS NOTHING TO RECOVER *TO*. The code is a
          second way to the app's master key and the backup carries the record
          that key lives in, so both are offered only once one exists. Saying
          why beats hiding the section and leaving the user to wonder. */}
      {/* ANDROID is the exception: a person who said "Not now" to the app password has their wallets
          behind the phone's lock, and the backup file is how those reach another phone. */}
      {!appPasswordSet && !opensByPhoneLock ? (
        <div className="card" data-testid="live-rec-needs-app-password">
          <p className="text-dim" style={{ fontSize: 11.5, margin: 0, lineHeight: 1.55 }}>
            Set an app password first. A recovery code and a backup file are both ways back to it.
          </p>
        </div>
      ) : (
        <>
          {opensByPhoneLock && !appPasswordSet ? (
            <div className="card">
              <p className="text-dim" style={{ fontSize: 11.5, margin: 0, lineHeight: 1.55 }} data-testid="live-rec-code-needs-password">
                A recovery code needs an app password: one password for all the wallets on this phone, not the
                password of one wallet. You can set one in Settings, Security.
              </p>
            </div>
          ) : (
          <div className="card" data-testid="live-rec-code-card">
            <div className="list-row" style={{ padding: 0, border: 'none' }}>
              <span className="row-main">
                <span className="row-title">Recovery code</span>
              </span>
              <span
                className={`chip ${recoveryCodeSet ? 'success' : 'neutral'}`}
                data-testid="live-rec-code-chip"
              >
                {recoveryCodeSet ? 'On' : 'Off'}
              </span>
            </div>
            <p className="text-dim" style={{ fontSize: 11.5, margin: '3px 0 0', lineHeight: 1.55 }}>
              {recoveryCodeSet
                ? 'If you forget your password, this code opens the wallet and lets you set a new one. It is not shown again.'
                : 'One code that opens the wallet if you forget your password. Shown once, then never again.'}
            </p>
            <Button
              variant="secondary"
              size="sm"
              block
              style={{ marginTop: 9 }}
              icon={<KeyRound size={14} />}
              onClick={() => open('code')}
              data-testid="live-rec-code-open"
            >
              {recoveryCodeSet ? 'Replace or remove the code' : 'Create a recovery code'}
            </Button>
            {panel === 'code' && <RecoveryCodePanel onDone={() => setPanel('none')} />}
          </div>
          )}

          <div className="card" data-testid="live-rec-backup-card">
            <div className="list-row" style={{ padding: 0, border: 'none' }}>
              <span className="row-main">
                <span className="row-title">Backup file</span>
              </span>
            </div>
            <p className="text-dim" style={{ fontSize: 11.5, margin: '3px 0 0', lineHeight: 1.55 }}>
              One encrypted file with every wallet on this device. Kept somewhere else, it survives
              losing {inApp('this device', 'this computer')}. A recovery phrase brings back one wallet.
            </p>
            <div style={{ display: 'flex', gap: 9, marginTop: 9 }}>
              <Button
                variant="secondary"
                size="sm"
                block
                icon={<Download size={14} />}
                onClick={() => open('backup')}
                data-testid="live-rec-backup-open"
              >
                Save a backup
              </Button>
              <Button
                variant="secondary"
                size="sm"
                block
                icon={<Upload size={14} />}
                onClick={() => open('restore')}
                data-testid="live-rec-restore-open"
              >
                Restore
              </Button>
            </div>
            {panel === 'backup' && <BackupPanel onDone={() => setPanel('none')} />}
            {panel === 'restore' && (
              <RestorePanel
                onDone={(wallets = 0) => {
                  setPanel('none');
                  // Also after a Replace has taken this screen away: RestoredLine says it where that ends.
                  useLiveStore.setState({ restoredUntold: wallets });
                }}
              />
            )}
            {panel === 'none' && <RestoredLine style={{ margin: '9px 0 0' }} />}
          </div>
        </>
      )}

      {/* The one route this release does not build, said out loud rather than
          left for someone to discover at the worst moment (§13.10). */}
      {(!opensByPhoneLock || appPasswordSet) && (
        <p
          className="text-faint"
          style={{ fontSize: 11, margin: '8px 2px 0', lineHeight: 1.5 }}
          data-testid="live-rec-phrase-note"
        >
          With no code and no backup file, a forgotten password{' '}
          {oldVersionKept
            ? "still lets you bring in the old version's wallets again on this phone. Any other wallet needs its recovery phrase."
            : "leaves only each wallet's recovery phrase."}{' '}
          Nothing about your password is stored anywhere but this device, so there is no reset we could send you.
        </p>
      )}
    </div>
  );
}

/** What a restore just done says, where it ends: where its form was, or on Settings' list after a Replace
 *  that locked the app on its way. Once: it takes the count from the store, so it goes with its screen. */
export function RestoredLine({ style }: { style: CSSProperties }) {
  const untold = useLiveStore((s) => s.restoredUntold);
  const [restored, setRestored] = useState(0);
  useEffect(() => {
    if (!untold) return;
    setRestored(untold);
    useLiveStore.setState({ restoredUntold: 0 });
  }, [untold]);
  if (!restored) return null;
  return (
    <p role="status" style={{ color: 'var(--success)', fontSize: 11.5, lineHeight: 1.55, ...style }} data-testid="live-rec-restored">
      Restored: {restored === 1 ? '1 wallet from the file is' : `${restored} wallets from the file are`} now on this device.
    </p>
  );
}

// ---------------------------------------------------------------------------
// The recovery code
// ---------------------------------------------------------------------------

function RecoveryCodePanel({ onDone }: { onDone: () => void }) {
  const recoveryCodeSet = useLiveStore((s) => s.recoveryCodeSet);
  const createRecoveryCode = useLiveStore((s) => s.createRecoveryCode);
  const removeRecoveryCode = useLiveStore((s) => s.removeRecoveryCode);

  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [saved, setSaved] = useState(false);
  // No screenshot or recording takes the code, which is drawn only once that holds.
  const secure = useSecureWindow(!!code);

  const make = async () => {
    setError('');
    setBusy(true);
    const result = await createRecoveryCode(password);
    setBusy(false);
    setPassword('');
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setCode(result.code);
  };

  const drop = async () => {
    setError('');
    setBusy(true);
    const result = await removeRecoveryCode(password);
    setBusy(false);
    setPassword('');
    if (!result.ok) {
      setError(result.error ?? 'Could not remove the code.');
      return;
    }
    onDone();
  };

  // THE CODE IS ON SCREEN. This is the only moment it exists outside the wrap
  // it opens, so the panel stops being a form and becomes one instruction.
  // Saved and not yet drawn, while the window is made secure: held still.
  if (code && !secure) return <div data-back-held="true" />;
  if (code) {
    return (
      <div style={{ marginTop: 11 }} data-testid="live-rec-code-shown">
        <p className="text-dim" style={{ fontSize: 11.5, margin: '0 0 8px', lineHeight: 1.55 }}>
          Write this down and keep it somewhere safe. It will not be shown again.
        </p>
        <div
          className="card"
          style={{
            fontFamily: 'var(--font-mono, ui-monospace, monospace)',
            fontSize: 13,
            letterSpacing: 0.6,
            lineHeight: 1.8,
            overflowWrap: 'anywhere',
            textAlign: 'center',
          }}
          data-testid="live-rec-code-value"
        >
          {code}
        </div>
        <div style={{ marginTop: 9 }}>
          {/* `secret`, like the seed-phrase and private-key reveals: this code
              opens the wallet on its own, so the clipboard must auto-clear and
              the toast must say so, whatever the user's clipboard setting is. */}
          <CopyButton
            value={code}
            label="Copy the recovery code"
            text="Copy it (the clipboard clears itself)"
            testId="live-rec-code-copy"
            secret
          />
        </div>
        {/* Not decoration. Anyone with this code does not need the password, so
            the screen that hands it over is the screen that has to say so. */}
        <p
          className="text-faint"
          style={{ fontSize: 11, margin: '9px 0 0', lineHeight: 1.5, display: 'flex', gap: 6 }}
        >
          <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>
            Anyone who has this code can open your wallet without your password. Do not store it
            with the password, and do not photograph it.
          </span>
        </p>
        <label
          style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '11px 0 0', fontSize: 12 }}
        >
          <input
            type="checkbox"
            checked={saved}
            onChange={(e) => setSaved(e.target.checked)}
            data-testid="live-rec-code-saved"
          />
          <span>I have written it down</span>
        </label>
        <Button
          block
          size="sm"
          style={{ marginTop: 9 }}
          disabled={!saved}
          onClick={onDone}
          data-testid="live-rec-code-done"
        >
          Done
        </Button>
      </div>
    );
  }

  return (
    // Held while the code is made or removed: left then, a new code is saved that was never shown.
    <div style={{ marginTop: 11 }} data-testid="live-rec-code-form" data-back-held={busy}>
      {recoveryCodeSet && (
        <p className="text-faint" style={{ fontSize: 11, margin: '0 0 8px', lineHeight: 1.5 }}>
          Making a new code stops the old one from working.
        </p>
      )}
      <PasswordField
        label="App password"
        showLabel="Show password"
        hideLabel="Hide password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        placeholder="Your app password"
        testId="live-rec-code-pw"
        error={error || undefined}
      />
      <div style={{ display: 'flex', gap: 9, marginTop: 9 }}>
        <Button
          block
          size="sm"
          loading={busy}
          disabled={!password}
          onClick={() => void make()}
          data-testid="live-rec-code-create"
        >
          {recoveryCodeSet ? 'Make a new code' : 'Create the code'}
        </Button>
        {recoveryCodeSet && (
          <Button
            block
            size="sm"
            variant="danger"
            loading={busy}
            disabled={!password}
            onClick={() => void drop()}
            data-testid="live-rec-code-remove"
          >
            Remove
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Saving a backup file
// ---------------------------------------------------------------------------

function BackupPanel({ onDone }: { onDone: () => void }) {
  const exportBackup = useLiveStore((s) => s.exportBackup);
  const appPasswordSet = useLiveStore((s) => s.appPasswordSet);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  // `error` is what the "Repeat it" field has wrong. What an attempt ends in is the form's own line: both
  // fields are emptied by then, and neither is at fault.
  const [error, setError] = useState('');
  const [failed, setFailed] = useState('');
  const [saved, setSaved] = useState<SavedFile>(false);
  // The file was saved without all the old version kept on this phone.
  const [oldMissed, setOldMissed] = useState(false);
  // False once the form is gone (a lock, another panel): what it would say then is Home's to say.
  const up = useRef(true);
  useEffect(() => {
    up.current = true;
    return () => {
      up.current = false;
    };
  }, []);

  const whileTyping = useTypedInView();

  const save = async () => {
    setError('');
    setFailed('');
    if (password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    const result = await exportBackup(password);
    setBusy(false);
    setPassword('');
    setConfirm('');
    if (!result.ok) {
      setFailed(result.error);
      return;
    }
    let file: SavedFile = false;
    await backupAsked();
    try {
      file = await saveTextFile(result.fileName, result.text, 'application/json');
    } catch {
      file = false;
    }
    await backupAnswered(!!file || up.current);
    if (!file) {
      // Closed without saving, or it could not be written.
      setFailed(BACKUP_NOT_SAVED);
      return;
    }
    setOldMissed(!!result.oldVersionMissed);
    setSaved(file);
  };

  if (saved) {
    return (
      <div style={{ marginTop: 11 }} data-testid="live-rec-backup-saved">
        <p className="text-dim" style={{ fontSize: 11.5, margin: 0, lineHeight: 1.55 }}>
          Saved
          {saved.name && (
            <>
              {' '}
              as <strong>{saved.name}</strong>
            </>
          )}
          {/* The iPhone's sheet lets the name be changed, and does not say to what. */}
          {__NATIVE__ && !isAndroid && ', or the name you gave it'}. Keep it somewhere other than this{' '}
          {__NATIVE__ ? 'phone' : 'computer'}, and remember the password you just chose: without it the file cannot be
          opened by anyone, including us.
        </p>
        {oldMissed && (
          <p style={{ color: 'var(--warning)', fontSize: 11.5, margin: '9px 0 0', lineHeight: 1.55 }} data-testid="live-rec-backup-old-missed">
            The old version&apos;s shared wallets and payment channels may not all be in this file: the phone could not
            bring over all it kept.
          </p>
        )}
        <Button block size="sm" style={{ marginTop: 9 }} onClick={onDone} data-testid="live-rec-backup-done">
          Done
        </Button>
      </div>
    );
  }

  return (
    <div style={{ marginTop: 11 }} data-testid="live-rec-backup-form">
      {/* NOT the app password, and the reason is the whole point of the file. */}
      <p className="text-dim" style={{ fontSize: 11.5, margin: '0 0 9px', lineHeight: 1.55 }}>
        Choose a password for the file itself.{' '}
        {opensByPhoneLock && !appPasswordSet
          ? 'Anyone who has the file and this password has your wallets.'
          : 'It is deliberately not your app password: the file exists so a forgotten app password is survivable.'}
      </p>
      <div {...whileTyping}>
        <PasswordField
          label="File password"
          showLabel="Show password"
          hideLabel="Hide password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={`At least ${MIN_PASSWORD} characters`}
          testId="live-rec-backup-pw"
          enterClicks="live-rec-backup-save"
        />
      </div>
      <div style={{ height: 9 }} />
      <div {...whileTyping}>
        <PasswordField
          label="Repeat it"
          showLabel="Show password"
          hideLabel="Hide password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="The same password"
          testId="live-rec-backup-pw2"
          enterClicks="live-rec-backup-save"
          error={error || undefined}
        />
      </div>
      {failed && (
        <p className="text-danger" role="alert" style={{ fontSize: 11.5, margin: '9px 0 0', lineHeight: 1.55 }}>
          {failed}
        </p>
      )}
      <Button
        block
        size="sm"
        style={{ marginTop: 9 }}
        loading={busy}
        disabled={!password || !confirm}
        onClick={() => void save()}
        data-testid="live-rec-backup-save"
      >
        Save the file
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Restoring one
// ---------------------------------------------------------------------------

/** The files the picker offers. The phone app offers every one: a backup that
 *  came by mail, a chat or a cable has another type there and would be greyed
 *  out with nothing said. A file that is no backup is told so once chosen. */
export function backupFileAccept(native: boolean): string | undefined {
  return native ? undefined : 'application/json,.json';
}

/** `cancel` false: the screen around it has its own way back, which drops the
 *  opened file too, so the panel shows none of its own. `onDone` is told how many
 *  wallets of the file a restore put here; a restore left tells it nothing. */
export function RestorePanel({ onDone, cancel = true, onWriting }: {
  onDone: (wallets?: number) => void;
  cancel?: boolean;
  /** Told while the restore is being written, for a screen with a Back button of its own to turn it off.
   *  Back and the tabs are held by the panel itself. */
  onWriting?: (writing: boolean) => void;
}) {
  const readBackupFile = useLiveStore((s) => s.readBackupFile);
  const applyRestore = useLiveStore((s) => s.applyRestore);
  const cancelRestore = useLiveStore((s) => s.cancelRestore);
  const appPasswordSet = useLiveStore((s) => s.appPasswordSet);

  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState('');
  const [text, setText] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<BackupPreview | null>(null);
  // A restore that replaces writes the file's app password over the one here.
  // So what the file's wallets open with is asked here, proved before anything
  // is written, and the restore ends in the open wallet: the app password they
  // were saved under, or its recovery code with a new password, as on the lock
  // screen.
  const [appPassword, setAppPassword] = useState('');
  const [useCode, setUseCode] = useState(false);
  const [code, setCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const asksKey = !!preview && preview.hasAppPassword;
  // Whether what the file has and this phone lacks, a wallet or more of one here, can be added to those here.
  const adds = !!preview && preview.canMerge && (preview.gaining.length > 0 || preview.bringsMore) && !preview.deviceEmpty;
  // With no app password on the file nothing shows whose it is, and Add takes less of it (backupRecords.ts).
  const addsLess = adds && !preview.hasAppPassword;
  useSecureWindow(asksKey && useCode); // the recovery code is typed here

  // The picker closed with nothing chosen. Listened for on the element: React
  // 18 hands `cancel` to a dialog only. A file chosen before stays chosen.
  const hasFile = !!text;
  useEffect(() => {
    const input = fileRef.current;
    if (!input || hasFile) return;
    const closed = () => setError('No file was chosen.');
    input.addEventListener('cancel', closed);
    return () => input.removeEventListener('cancel', closed);
  }, [hasFile, preview]);

  const pick = useCallback(async (file: File | undefined) => {
    setError('');
    setPreview(null);
    if (!file) return;
    setFileName(file.name);
    try {
      setText(await file.text());
    } catch {
      setError('Could not read that file.');
    }
  }, []);

  const openFile = async () => {
    setError('');
    setBusy(true);
    const result = await readBackupFile(text, password);
    setBusy(false);
    setPassword('');
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setPreview(result.preview);
  };

  const apply = async (mode: 'replace' | 'merge') => {
    setError('');
    let key: RestoreKey | null = null;
    // Add is offered only under this phone's own app password, so only a replace takes the file's.
    const needsKey = asksKey && mode === 'replace';
    if (needsKey && useCode) {
      if (newPassword.length < MIN_PASSWORD) {
        setError(`Use at least ${MIN_PASSWORD} characters for the new password.`);
        return;
      }
      if (newPassword !== confirm) {
        setError('The two passwords do not match.');
        return;
      }
      key = { code, newPassword };
    } else if (needsKey) {
      key = { password: appPassword };
    }
    setBusy(true);
    onWriting?.(true);
    const result = key ? await applyRestore(mode, key) : await applyRestore(mode);
    onWriting?.(false);
    setBusy(false);
    setAppPassword('');
    setNewPassword('');
    setConfirm('');
    if (!result.ok) {
      setError(result.error ?? 'Could not restore.');
      return;
    }
    // Counted as the list above the button counted them.
    onDone(preview ? walletsBySecret(preview.wallets).length : 0);
  };

  // Step 2: the file is open. Say what is in it and what it costs BEFORE
  // offering the button that does it (§13.8).
  if (preview) {
    // Counted and listed by wallet, not by entry: one phrase or key with its copy is one wallet.
    const held = walletsBySecret(preview.wallets);
    const lost = walletsBySecret(preview.losing);
    // Both lists are on the screen at once: a wallet of the file and one that goes can share a name.
    const shown = [...held, ...lost].flatMap(onItsLine);
    const ownKept = preview.wallets.some(hasOwnPassword);
    const allUnderApp = preview.wallets.every((w) => w.appProtected);
    // Missing: a wallet of the file with nothing of its words or key on this phone.
    const missing = held.filter((entries) => !entries.some((w) => preview.alreadyHere.includes(w.id))).length;
    // Which of several files this is: Replace takes its names over any given since. It may not say.
    const saved = new Date(preview.createdAt || NaN);
    return (
      // Held while it is written (`busy` is nothing else on this step): left then, the person is not told how it ended.
      <div style={{ marginTop: 11 }} data-testid="live-rec-restore-preview" data-back-held={busy}>
        {!Number.isNaN(saved.getTime()) && (
          <p className="text-dim" style={{ fontSize: 11.5, margin: '0 0 8px', lineHeight: 1.55 }} data-testid="live-rec-restore-saved">
            This file was saved on {saved.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.
          </p>
        )}
        <p className="text-dim" style={{ fontSize: 11.5, margin: '0 0 8px', lineHeight: 1.55 }}>
          {held.length === 1 ? 'This backup holds 1 wallet:' : `This backup holds ${held.length} wallets:`}
        </p>
        <div className="card" style={{ padding: '8px 10px' }}>
          {held.map((entries, i) => (
            <div key={entries[0].id} style={{ marginTop: i ? 6 : 0 }}>
              <div style={{ fontSize: 12, lineHeight: 1.7, overflowWrap: 'anywhere' }} data-testid="live-rec-restore-wallet">
                {walletLine(entries, shown)}
                <span className="text-faint" style={{ marginLeft: 6, fontSize: 11 }} data-testid={`live-rec-restore-net-${entries[0].id}`}>
                  {[...new Set(entries.map((w) => backupNetworkLabel(w.network)))].join(', ')}
                </span>
              </div>
              <div className="text-faint" style={{ fontSize: 11, lineHeight: 1.5 }} data-testid="live-rec-restore-opens">
                {opensWith(entries)}
              </div>
            </div>
          ))}
        </div>
        {/* Typed at the lock that follows, the file password is refused: said before the button. */}
        {ownKept && (
          <p className="text-dim" style={{ fontSize: 11.5, margin: '8px 0 0', lineHeight: 1.55 }} data-testid="live-rec-restore-own-pw">
            A wallet with its own password keeps it. It is the password the wallet had when you saved this backup, not the file
            password.
          </p>
        )}
        {/* A new phone has only what the file brings, so what it does not
            bring is said before the button. Added to wallets that are here,
            what else it brings is said the same way. */}
        {(preview.deviceEmpty || (adds && preview.records === 'some')) && (
          <p
            className="text-faint"
            style={{ fontSize: 11, margin: '8px 0 0', lineHeight: 1.5 }}
            data-testid="live-rec-restore-not-carried"
          >
            {preview.records === 'some'
              ? `The file holds your wallets, with their shared wallets and payment channels. Contacts, settings and anything else you added by hand, like a token, are not in it.${
                  addsLess ? ' Add does not put shared wallets on your list: you keep each one yourself. Their names, and payments under way, do not come.' : ''
                }${addsLess && preview.oldVersion ? ' Nor do shared wallets of the old version that this app never listed.' : ''}`
              : preview.records === 'none'
                ? 'The file holds your wallets only. Contacts, settings and anything else you added by hand, like a token, are not in it.'
                : 'The file holds your wallets only. Shared wallets and payment channels are not in it. Nor are contacts, settings or anything else you added by hand, like a token.'}
          </p>
        )}

        {/* WHAT A REPLACE DESTROYS, BY NAME. The word "replace" is not a
            warning; a list of the wallets that will be gone is. */}
        {preview.losing.length > 0 && (
          <p
            style={{
              // `--warning`, not a class: there is no `.text-warn` in the sheet
              // and inventing one for a single paragraph is not worth a global.
              color: 'var(--warning)',
              fontSize: 11.5,
              margin: '10px 0 0',
              lineHeight: 1.55,
              display: 'flex',
              gap: 6,
              overflowWrap: 'anywhere',
            }}
            data-testid="live-rec-restore-losing"
          >
            <AlertTriangle size={13} style={{ flexShrink: 0, marginTop: 2 }} />
            <span>
              Replacing removes {lost.length === 1 ? 'this wallet' : 'these wallets'} from
              this device: <strong>{lost.map((entries) => walletLine(entries, shown)).join('; ')}</strong>. Save a
              backup first if you cannot re-import {lost.length === 1 ? 'it' : 'them'}{' '}
              from {lost.length === 1 ? `its ${backupNoun(preview.losing)}` : `their ${restoredFrom(preview.losing)}`}.
            </span>
          </p>
        )}

        {/* A file with no app password leaves none: said before the button, where there is one to lose. */}
        {!preview.deviceEmpty && !preview.hasAppPassword && appPasswordSet && (
          <p style={{ color: 'var(--warning)', fontSize: 11.5, margin: '10px 0 0', lineHeight: 1.55 }}>
            This backup has no app password, so replacing takes yours away: after it, the app opens without one.
          </p>
        )}

        {/* A restore removes no shared wallet or channel and writes no contact or setting (putBackRecords). */}
        {!preview.deviceEmpty && (
          <p className="text-dim" style={{ fontSize: 11.5, margin: '10px 0 0', lineHeight: 1.55 }} data-testid="live-rec-restore-replaces">
            Replace everything puts the file's wallets and their passwords in place of the ones on this device. Shared wallets and
            payment channels of wallets that stay are kept, and any in the file are added. Contacts and settings stay as they are.
            {preview.losing.length === 0 && ' Every wallet on this device is in the file, so none is lost.'}
          </p>
        )}

        {asksKey && (
          <div style={{ marginTop: 11 }} data-testid="live-rec-restore-key">
            <p className="text-dim" style={{ fontSize: 11.5, margin: '0 0 9px', lineHeight: 1.55 }}>
              {preview.deviceEmpty
                ? useCode
                  ? 'Type the recovery code of these wallets, and choose a new app password for them.'
                  : allUnderApp
                    ? 'These wallets open with the app password you had when you saved this backup. It is not the file password.'
                    : 'Type the app password you had when you saved this backup. It is not the file password.'
                : useCode
                  ? 'To replace, type the recovery code of these wallets, and choose a new app password. After replacing, the app opens with the new password.'
                  : `To replace, type the app password you had when you saved this backup. It is not the file password. After replacing, the app opens with it${
                      appPasswordSet && !preview.canMerge ? ', not with the one you use now' : ''
                    }.`}
            </p>
            {useCode ? (
              <>
                <TextField
                  label="Recovery code"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
                  spellCheck={false}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  testId="live-rec-restore-code"
                />
                <div style={{ height: 9 }} />
                <PasswordField
                  label="New password"
                  showLabel="Show password"
                  hideLabel="Hide password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={`At least ${MIN_PASSWORD} characters`}
                  testId="live-rec-restore-new-pw"
                  enterClicks="live-rec-restore-replace"
                />
                <div style={{ height: 9 }} />
                <PasswordField
                  label="Repeat it"
                  showLabel="Show password"
                  hideLabel="Hide password"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  placeholder="The same password"
                  testId="live-rec-restore-new-pw2"
                  enterClicks="live-rec-restore-replace"
                />
              </>
            ) : (
              <PasswordField
                label="App password"
                showLabel="Show password"
                hideLabel="Hide password"
                value={appPassword}
                onChange={(e) => setAppPassword(e.target.value)}
                placeholder="The one these wallets had"
                testId="live-rec-restore-app-pw"
                enterClicks="live-rec-restore-replace"
              />
            )}
            {preview.hasRecoveryCode ? (
              <Button
                block
                size="sm"
                variant="ghost"
                style={{ marginTop: 5 }}
                onClick={() => {
                  setError('');
                  setUseCode((on) => !on);
                }}
                data-testid="live-rec-restore-use-code"
              >
                {useCode ? 'Use the app password instead' : 'Forgot it? Use your recovery code'}
              </Button>
            ) : (
              <p className="text-faint" style={{ fontSize: 11, margin: '7px 0 0', lineHeight: 1.5 }}>
                This backup has no recovery code. Without its app password, bring each wallet back
                with its recovery phrase instead.
              </p>
            )}
          </div>
        )}

        <div style={{ display: 'flex', gap: 9, marginTop: 11 }}>
          {/* Offered first when it is available, because it is the one that
              cannot lose anything. */}
          {adds && (
            <Button
              block
              size="sm"
              loading={busy}
              onClick={() => void apply('merge')}
              data-testid="live-rec-restore-merge"
            >
              {missing > 0 ? `Add ${missing} missing` : 'Add what is missing'}
            </Button>
          )}
          <Button
            block
            size="sm"
            variant={preview.losing.length > 0 ? 'danger' : 'primary'}
            loading={busy}
            disabled={asksKey && (useCode ? !code || !newPassword || !confirm : !appPassword)}
            onClick={() => void apply('replace')}
            data-testid="live-rec-restore-replace"
          >
            {preview.deviceEmpty ? 'Restore' : 'Replace everything'}
          </Button>
        </div>
        {!preview.canMerge && !preview.deviceEmpty && (
          <p className="text-faint" style={{ fontSize: 11, margin: '9px 0 0', lineHeight: 1.5 }}>
            {preview.hasAppPassword
              ? 'These wallets were protected by a different app password, so they cannot be added alongside the ones already here.'
              : 'With no app password on the backup, its wallets cannot be added alongside the ones already here.'}
          </p>
        )}
        {error && (
          <p className="text-danger" style={{ fontSize: 11.5, margin: '9px 0 0' }}>
            {error}
          </p>
        )}
        {cancel && (
          <Button
            block
            size="sm"
            variant="secondary"
            style={{ marginTop: 9 }}
            disabled={busy}
            onClick={() => {
              cancelRestore();
              onDone();
            }}
            data-testid="live-rec-restore-cancel"
          >
            Cancel
          </Button>
        )}
      </div>
    );
  }

  // Step 1: pick the file, then its password.
  return (
    <div style={{ marginTop: 11 }} data-testid="live-rec-restore-form">
      <input
        ref={fileRef}
        type="file"
        accept={backupFileAccept(__NATIVE__)}
        style={{ display: 'none' }}
        onChange={(e) => void pick(e.target.files?.[0])}
        data-testid="live-rec-restore-file"
      />
      <Button
        block
        size="sm"
        variant="secondary"
        icon={<Upload size={14} />}
        onClick={() => fileRef.current?.click()}
        data-testid="live-rec-restore-pick"
      >
        {fileName || 'Choose a backup file'}
      </Button>
      {text && (
        <>
          <div style={{ height: 9 }} />
          <PasswordField
            label="File password"
            showLabel="Show password"
            hideLabel="Hide password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="The password you chose"
            testId="live-rec-restore-pw"
            enterClicks="live-rec-restore-read"
            error={error || undefined}
          />
          <Button
            block
            size="sm"
            style={{ marginTop: 9 }}
            loading={busy}
            disabled={!password}
            onClick={() => void openFile()}
            data-testid="live-rec-restore-read"
          >
            Open the file
          </Button>
        </>
      )}
      {!text && error && (
        <p className="text-danger" style={{ fontSize: 11.5, margin: '9px 0 0' }}>
          {error}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The way in from the LOCK screen
// ---------------------------------------------------------------------------

/**
 * "Forgot password?": the code, a backup file, or the old version's wallets again.
 *
 * Reachable with nothing unlocked, which is the whole point, and therefore
 * deliberately offers only routes that do not need the password. There
 * is no destructive "reset the wallet" here: a one-click irreversible wipe on a
 * screen anyone can reach needs its own design pass, not an afterthought
 * (§13.10).
 */
export function AppRecoverPanel({ onBack }: { onBack: () => void }) {
  const recoveryCodeSet = useLiveStore((s) => s.recoveryCodeSet);
  const unlockWithRecoveryCode = useLiveStore((s) => s.unlockWithRecoveryCode);
  const cancelRestore = useLiveStore((s) => s.cancelRestore);
  const wallets = useLiveStore((s) => s.wallets);

  const [mode, setMode] = useState<'menu' | 'code' | 'file'>('menu');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useSecureWindow(mode === 'code'); // the recovery code is typed here
  /** A restore is being written: left then, the locked screen offers the old version's wallets under it. */
  const [restoring, setRestoring] = useState(false);
  // Said until the phone answers that it never had it.
  const oldVersionKept = useOldVersionKept() !== false;
  // Is the third way below there? It is drawn only where this says yes.
  const threeWays = useOldVersionKept({ sure: true });

  const submit = async () => {
    setError('');
    if (password.length < MIN_PASSWORD) {
      setError(`Use at least ${MIN_PASSWORD} characters for the new password.`);
      return;
    }
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setBusy(true);
    const result = await unlockWithRecoveryCode(code, password);
    setBusy(false);
    if (!result.ok) {
      setError(result.error ?? 'That did not work.');
      setPassword('');
      setConfirm('');
      return;
    }
    // On success the store has already opened the wallet.
  };

  if (mode === 'code') {
    return (
      <div data-testid="live-recover-code">
        <TextField
          label="Recovery code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
          autoFocus
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          testId="live-recover-code-input"
        />
        <div style={{ height: 9 }} />
        <PasswordField
          label="New password"
          showLabel="Show password"
          hideLabel="Hide password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={`At least ${MIN_PASSWORD} characters`}
          testId="live-recover-new-pw"
          enterClicks="live-recover-submit"
        />
        <div style={{ height: 9 }} />
        <PasswordField
          label="Repeat it"
          showLabel="Show password"
          hideLabel="Hide password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          placeholder="The same password"
          testId="live-recover-new-pw2"
          enterClicks="live-recover-submit"
          error={error || undefined}
        />
        <Button
          block
          style={{ marginTop: 12 }}
          loading={busy}
          disabled={!code || !password || !confirm}
          onClick={() => void submit()}
          data-testid="live-recover-submit"
        >
          Open the wallet
        </Button>
        <Button
          block
          variant="secondary"
          style={{ marginTop: 9 }}
          onClick={() => setMode('menu')}
          data-testid="live-recover-code-back"
        >
          Back
        </Button>
      </div>
    );
  }

  if (mode === 'file') {
    return (
      <div data-testid="live-recover-file">
        <RestorePanel onDone={() => setMode('menu')} cancel={false} onWriting={setRestoring} />
        <Button
          block
          variant="secondary"
          style={{ marginTop: 9 }}
          disabled={restoring}
          onClick={() => {
            // A file opened and then left is not kept.
            cancelRestore();
            setMode('menu');
          }}
          data-testid="live-recover-file-back"
        >
          Back
        </Button>
      </div>
    );
  }

  return (
    <div data-testid="live-recover-menu">
      {oldVersionKept && (
        <div className="banner warning" style={{ marginBottom: 12, textAlign: 'left' }} data-testid="live-recover-keep">
          Do not uninstall this app or clear its data: that would delete what the old version kept on this phone.
        </div>
      )}
      <Button
        block
        variant="secondary"
        icon={<KeyRound size={14} />}
        disabled={!recoveryCodeSet}
        onClick={() => setMode('code')}
        data-testid="live-recover-use-code"
      >
        I have my recovery code
      </Button>
      {!recoveryCodeSet && (
        <p className="text-faint" style={{ fontSize: 11, margin: '6px 2px 0', lineHeight: 1.5 }}>
          No recovery code is set on this device.
        </p>
      )}
      <Button
        block
        variant="secondary"
        icon={<Upload size={14} />}
        style={{ marginTop: 9 }}
        onClick={() => setMode('file')}
        data-testid="live-recover-use-file"
      >
        I have a backup file
      </Button>
      {nativeMagicKeys && threeWays && <BringAgainPastPassword />}
      {/* The honest floor: what is left when nothing above can be used. Not said before the phone has
          answered whether the third way is there. */}
      {threeWays !== null && (
        <p className="text-faint" style={{ fontSize: 11, margin: '11px 2px 0', lineHeight: 1.5 }} data-testid="live-recover-floor">
          With {threeWays ? 'none of these' : 'neither'}, your wallets can only be brought back from their {restoredFrom(wallets)}, on{' '}
          {oldVersionKept ? 'another phone' : 'a fresh install'}. Your password is not stored anywhere but this
          device, so there is nothing we can reset for you.
        </p>
      )}
      <Button
        block
        variant="secondary"
        style={{ marginTop: 12 }}
        onClick={onBack}
        data-testid="live-recover-back"
      >
        Back to the password
      </Button>
    </div>
  );
}
