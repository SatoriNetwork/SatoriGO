import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { KeyRound, Download, AlertTriangle, ChevronRight, Fingerprint, Info, ShieldCheck } from 'lucide-react';
import { Button } from '../../components/Button';
import { PasswordField, TextField } from '../../components/TextField';
import { CopyButton } from '../../components/CopyButton';
import { clearSecretClipboardNow } from '../../services/clipboard';
import { useSecureWindow } from '../../services/secureWindow';
import { BrandLogo } from '../../components/BrandLogo';
import { ConstellationField } from '../../components/ConstellationField';
import { PasswordStrengthBar } from '../../components/PasswordStrengthBar';
import { useLiveStore, chainDisplayName } from '../../store/liveStore';
import { MIN_PASSWORD_LENGTH } from '../../services/constants';
import { appName, inApp, isNativeShell } from '../../platform/shell';
import {
  buildQuiz,
  checkQuiz,
  pickQuizPositions,
  type Quiz,
  type QuizChoice,
} from '../../services/mnemonicQuiz';
import { networkFor, type EvrmoreNetwork } from '../../services/chain/chainParams';
import { classifyPrivateKeyOrigin, parsePrivateKey, readPhrase, unknownWord, validateMnemonic, wifVersionByte } from '../../services/chain/keys';
import { parseNebSecretHex } from '../../services/chain/neb/keys';
import { isStoreWriteFailed } from '../../services/chain/storeWrite';
import { evmChainTarget, isEvmChainTarget } from '../../store/evmChains';
import { ChainPicker, CHAIN_OPTIONS, type ChainChoice, type PickerChainId } from './ChainPicker';
import { NEB_TARGET } from '../../store/nebChain';
import { RestorePanel } from './LiveRecovery';
import { nativeMagicKeys } from '#platform-native';
import { BRING_AGAIN, useOldVersionKept } from './useOldVersionKept';
import { askOldVersionAgain } from '../../store/oldVersionAgain';

type Step = 'choose' | 'create-form' | 'mnemonic' | 'import-form' | 'pk-form' | 'xmr-import-form' | 'restore-form';

// "Import Monero wallet" (25 words plus a restore height) is lazy and only
// behind the flag: the screen imports VALUES from src/services/chain/monero/,
// which a package built without --monero must not contain (vite.config.ts
// fails such a build). In a flagless build this is the constant null, so the
// entry below is never offered; see LiveApp.tsx for the same pattern.
const LiveImportMonero = __MONERO_ENABLED__
  ? lazy(() => import('./LiveImportMonero').then((m) => ({ default: m.LiveImportMonero })))
  : null;

const passwordlessAckWarning = () =>
  `No password: anyone with access to ${inApp('this device', 'this computer or your Chrome profile')} can take these funds.`;

const PASSWORDLESS_ACK_REQUIRED = 'Check the box to confirm you understand the risk.';

/** The five phrase lengths BIP39 defines (128, 160, 192, 224 and 256 bits of
 *  entropy). validateMnemonic accepts every one of them, so the form must too. */
const BIP39_WORD_COUNTS = [12, 15, 18, 21, 24];

const NUMBERS_UNREAD =
  'The numbers here cannot be read as 1, 2, 3 and so on, one for each word. Type the words in order, without numbers.';

/** A copied list's words without its commas and numbers, in the order of the numbers, whatever order they were
 *  copied in: two columns copied row by row (1, 7, 2, 8) are read 1, 2, 7, 8. That takes a number before every
 *  word ("1." "1)" "1:" "1"), from 1 to the count of words, each once. Any other paste with a digit in it is
 *  null: nothing is guessed, and no number is called a misspelt word. One with no digit comes back as typed. */
function withoutListMarks(typed: string): string | null {
  if (!/\d/.test(typed)) return typed;
  // Commas may stand between the items. The split leaves each number, then what follows it.
  const [before, ...parts] = typed.replace(/[,;]/g, ' ').split(/(?<=^|\s)(\d{1,2})[.):]?(?=\s|\p{L})/u);
  const count = parts.length / 2;
  const words: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const at = Number(parts[i]) - 1;
    const word = parts[i + 1].trim();
    if (at < 0 || at >= count || words[at] !== undefined || !/^[^\s\d]+$/.test(word)) return null;
    words[at] = word;
  }
  return before.trim() ? null : words.join(' ');
}

/** Why validateMnemonic refused these words. It may name one: for the screen only, never a log. */
function phraseMistake(words: string): string {
  if (!words) return 'Recovery phrase must be 12, 15, 18, 21 or 24 words.';
  const wrong = unknownWord(words);
  if (wrong !== undefined) return `"${wrong}" is not a recovery word. Check its spelling.`;
  const count = words.split(' ').length;
  if (!BIP39_WORD_COUNTS.includes(count)) {
    return `That is ${count} ${count === 1 ? 'word' : 'words'}. A recovery phrase has 12, 15, 18, 21 or 24.`;
  }
  return 'These words do not make a phrase together. Check each word against what you wrote down, and their order.';
}

/** The private-key form's sentence for a key that does not read. */
const PK_UNREADABLE = "That doesn't look like a valid private key. Paste a WIF or a 64-character hex key.";

function pkReads(input: string): boolean {
  try {
    parsePrivateKey(input);
    return true;
  } catch {
    return false;
  }
}

/** The private-key form's sentence for a NEB key that does not read. */
const NEB_UNREADABLE = 'That is not a valid NEB secret key. Paste the 64 hexadecimal characters.';

function nebReads(input: string): boolean {
  try {
    parseNebSecretHex(input).fill(0);
    return true;
  } catch {
    return false;
  }
}

/** What an import form says when the import of a key or a phrase that reads fails. The messages that are
 *  true of what happened and written for a person keep their words, each by name: a key this chain cannot
 *  use, a NEB wallet that is here already, a write that lost to another, stored data that did not read.
 *  Anything else is a library's or a developer's. */
function mapImportError(err: unknown, what: 'key' | 'wallet'): string {
  const msg = err instanceof Error ? err.message : '';
  const forAPerson = /uncompressed private key|^You already have a NEB wallet |^The stored wallet data /;
  if (isStoreWriteFailed(err) || forAPerson.test(msg)) return msg;
  return `The ${what} was not imported and nothing was changed. Try again.`;
}

/** The chains a user can actually PICK, as network params, read from the picker's
 *  own option list so a chain added there is covered here without a second edit.
 *  This is what the WIF version byte gets compared against below: a byte outside
 *  this set belongs to nothing the user could have selected. */
const PICKABLE_NETWORKS: EvrmoreNetwork[] = CHAIN_OPTIONS.map((o) => networkFor(o.value));

/** "Litecoin", "Litecoin or BitcoinGold", "A, B or C" — names from the chain
 *  params, never hardcoded. */
function joinChainNames(nets: readonly EvrmoreNetwork[]): string {
  const names = nets.map((n) => n.displayName);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}

/**
 * What (if anything) to tell the user about the WIF version byte of the key they
 * pasted, given the chain they selected. Returns a hard `error` that blocks the
 * import, a soft `warning` that does not, an informational `notice` that also
 * does not, or neither.
 *
 * REJECT vs WARN vs NOTICE, and why the line is drawn here:
 *
 *   - A byte belonging to NO pickable chain is REJECTED. There is no reading of
 *     that paste under which this wallet is the right home for the key: the most
 *     likely case is a testnet key (Bitcoin testnet is 0xEF), which today
 *     imports happily and hands the user a real, fundable MAINNET address that
 *     none of their coins are on. Nothing is lost by refusing, because the key
 *     cannot belong to a chain the picker offers.
 *
 *   - A byte belonging to a DIFFERENT pickable chain only WARNS. Re-using one
 *     key across chains is a thing this wallet supports on purpose (enabling a
 *     chain on a single-key wallet does exactly that), so the user may know
 *     precisely what they are doing, and blocking would break a legitimate flow
 *     to protect against a guess.
 *
 *   - A byte matching the SELECTED chain, but ALSO matching other pickable
 *     chains, gets a NOTICE, not silence. 128 is Evrmore, Ravencoin AND
 *     Bitcoin, so "the prefix matches" is not proof the key was made for this
 *     one; the honest thing is to say the check cannot see past the shared
 *     byte, before the import rather than never. This is item 10 of
 *     KNOWN_LIMITATIONS.md made visible at the one screen it affects. It must
 *     never read as a warning: nothing here suggests the key is wrong, and the
 *     import proceeds exactly as it would without this notice.
 *
 *   - A byte matching the SELECTED chain and NO other pickable chain says
 *     nothing worth saying, so nothing is said.
 *
 *   - A raw 64-character hex key carries no version byte at all and is always
 *     accepted in silence. There is nothing to compare.
 */
function pkChainNotice(
  input: string,
  network: ChainChoice,
): { error?: string; warning?: string; notice?: string } {
  // An EVM account has no chain-tagged key format, so there is no prefix to
  // compare: any WIF is the same secp256k1 key, and the import takes it as such.
  // Saying so matters, the address will look nothing like the one they know. Also
  // guards the networkFor() call below, which does not know an `evm:<key>` target.
  if (isEvmChainTarget(network)) {
    return wifVersionByte(input) === null
      ? {}
      : {
          notice:
            'This key will be converted for the network you picked. It stays the same private key, but its address there starts with 0x and looks different.',
        };
  }
  const target = networkFor(network);
  const origin = classifyPrivateKeyOrigin(input, target, PICKABLE_NETWORKS);
  if (origin.kind === 'unknown-chain') {
    return {
      // "a new <name>" rather than "a <name>": chain names come from the params
      // and some of them start with a vowel, so no bare article can be correct
      // for all of them.
      error:
        `This private key is for another network: its WIF prefix (version byte ${origin.version}) ` +
        `is not used by any chain in this wallet. Importing it here would create a new ` +
        `${target.displayName} address that none of its coins are on.`,
    };
  }
  if (origin.kind === 'other-chain') {
    return {
      warning:
        `This key's WIF prefix belongs to ${joinChainNames(origin.chains)}, not ${target.displayName}. ` +
        `Importing it here derives a new ${target.displayName} address, which is not the address its ` +
        `coins are on. Chains share WIF prefixes, so this cannot always tell them apart.`,
    };
  }
  if (origin.kind === 'selected-chain' && origin.chains.length > 1) {
    // `chains` includes the selected chain itself (that is what made it
    // 'selected-chain'); compare on chainId, not object identity or the legacy
    // `id` field, since Ravencoin mainnet also carries id:'mainnet'.
    const others = origin.chains.filter((n) => n.chainId !== target.chainId);
    return {
      notice:
        `This key will be imported as ${target.displayName}. Its WIF prefix is also used by ` +
        `${joinChainNames(others)}, so the wallet cannot tell which of these chains it was actually ` +
        `created for. If it did not come from ${target.displayName}, this import will still succeed ` +
        `and will not find the coins.`,
    };
  }
  return {};
}

/** The shared "without a password" opt-in + the password fields it hides.
 *  Used identically by every create/import form so the passwordless behaviour is
 *  consistent. When checked the password fields are replaced by a warning banner
 *  and the caller submits with an empty password (''). */
function PasswordSection({
  noPassword,
  onToggleNoPassword,
  password,
  setPassword,
  confirm,
  setConfirm,
  error,
  passwordLabel,
  ack,
  onToggleAck,
  importing,
}: {
  noPassword: boolean;
  onToggleNoPassword(v: boolean): void;
  password: string;
  setPassword(v: string): void;
  confirm: string;
  setConfirm(v: string): void;
  error?: string;
  passwordLabel: string;
  /** Required confirmation ("I understand the risk") once noPassword is on. */
  ack: boolean;
  onToggleAck(v: boolean): void;
  /** The wallet is being imported, not made. */
  importing?: boolean;
}) {
  return (
    <>
      {/* Same custom check-tile design as the ack tile below (one checkbox
          design per screen). role="checkbox" + aria-checked kept: the smoke
          drives this via Playwright .check(), which needs the checkbox role. */}
      <div
        role="checkbox"
        aria-checked={noPassword}
        tabIndex={0}
        data-testid="live-no-password"
        onClick={() => onToggleNoPassword(!noPassword)}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            onToggleNoPassword(!noPassword);
          }
        }}
        style={{
          display: 'flex',
          gap: 10,
          alignItems: 'flex-start',
          cursor: 'pointer',
          background: 'var(--card)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--r-md)',
          padding: '10px 12px',
          margin: '4px 0 12px',
        }}
      >
        <div
          style={{
            width: 18,
            height: 18,
            borderRadius: 5,
            border: `2px solid ${noPassword ? 'var(--danger)' : 'var(--border-strong)'}`,
            background: noPassword ? 'var(--danger-bg)' : 'transparent',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            marginTop: 1,
            transition: 'all 0.15s',
          }}
        >
          {noPassword && <span style={{ color: 'var(--danger)', fontSize: 11, fontWeight: 700 }}>✓</span>}
        </div>
        <span style={{ fontSize: 12, lineHeight: 1.5 }}>
          <strong>{importing ? 'Import' : 'Create'} without a password (less secure)</strong>
          <span className="text-dim" style={{ display: 'block', fontWeight: 400, marginTop: 1 }}>
            No password to unlock or send. Convenient, but anyone using {inApp('this device', 'this browser')} can drain it.
          </span>
        </span>
      </div>

      {noPassword ? (
        <>
          <div
            className="banner danger"
            data-testid="live-no-password-warning"
            style={{ marginBottom: 10, alignItems: 'flex-start' }}
          >
            <AlertTriangle size={14} />
            <span>{passwordlessAckWarning()}</span>
          </div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              background: 'var(--card)',
              borderRadius: 'var(--r-md)',
              border: '1px solid var(--border)',
              padding: '10px 12px',
              marginBottom: 4,
              cursor: 'pointer',
            }}
            onClick={() => onToggleAck(!ack)}
            role="checkbox"
            aria-checked={ack}
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); onToggleAck(!ack); } }}
            data-testid="passwordless-ack"
          >
            <div
              style={{
                width: 18,
                height: 18,
                borderRadius: 5,
                border: `2px solid ${ack ? 'var(--success)' : 'var(--border-strong)'}`,
                background: ack ? 'var(--success-bg)' : 'transparent',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
                transition: 'all 0.15s',
              }}
            >
              {ack && <span style={{ color: 'var(--success)', fontSize: 11, fontWeight: 700 }}>✓</span>}
            </div>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>I understand the risk</span>
          </div>
        </>
      ) : (
        <>
          <PasswordField
            label={passwordLabel}
            showLabel="Show"
            hideLabel="Hide"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter password"
            testId="live-password"
          />
          <PasswordStrengthBar password={password} />
          <PasswordField
            label="Confirm password"
            showLabel="Show"
            hideLabel="Hide"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Repeat password"
            testId="live-password-confirm"
            error={error}
          />
        </>
      )}
    </>
  );
}

/**
 * The optional BIP39 passphrase ("25th word") on a NEWLY CREATED wallet.
 *
 * Built as the same explicit check-tile as "Create without a password" above,
 * deliberately NOT as the <details> disclosure the import form uses. A <details>
 * keeps whatever was typed inside it when it is collapsed again, so a user could
 * type a passphrase, close it believing they had cancelled, and walk away with a
 * wallet their recovery phrase alone will never reopen. Toggling this off clears
 * both fields, so there is no invisible state.
 *
 * Typed TWICE, unlike the import form's single field, because the two cases are
 * not symmetric. On import the passphrase already exists, so a typo shows up
 * immediately as an empty wallet the user can retry. On creation there is
 * nothing to compare against, ever: a typo silently mints a different wallet at
 * a different address, and the mistyped string is never written down anywhere.
 * The confirmation field is the only check that can exist here.
 */
function CreatePassphraseSection({
  enabled,
  onToggle,
  passphrase,
  setPassphrase,
  confirm,
  setConfirm,
  error,
  noPassword,
}: {
  enabled: boolean;
  onToggle(v: boolean): void;
  passphrase: string;
  setPassphrase(v: string): void;
  confirm: string;
  setConfirm(v: string): void;
  error?: string;
  /** The wallet is being created without a password, which changes what can
   *  honestly be said about how the passphrase is stored. */
  noPassword: boolean;
}) {
  // The 25th word is part of the phrase: no screenshot or recording takes it as it is typed.
  useSecureWindow(enabled);
  return (
    <>
      <div
        role="checkbox"
        aria-checked={enabled}
        tabIndex={0}
        data-testid="live-create-passphrase-optin"
        onClick={() => onToggle(!enabled)}
        onKeyDown={(e) => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            onToggle(!enabled);
          }
        }}
        style={{
          display: 'flex',
          gap: 10,
          alignItems: 'flex-start',
          cursor: 'pointer',
          background: 'var(--card)',
          border: '1px solid var(--border)',
          borderRadius: 'var(--r-md)',
          padding: '10px 12px',
          margin: '4px 0 12px',
        }}
      >
        <div
          style={{
            width: 18,
            height: 18,
            borderRadius: 5,
            border: `2px solid ${enabled ? 'var(--danger)' : 'var(--border-strong)'}`,
            background: enabled ? 'var(--danger-bg)' : 'transparent',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            marginTop: 1,
            transition: 'all 0.15s',
          }}
        >
          {enabled && <span style={{ color: 'var(--danger)', fontSize: 11, fontWeight: 700 }}>✓</span>}
        </div>
        <span style={{ fontSize: 12, lineHeight: 1.5 }}>
          <strong>Add a BIP39 passphrase (advanced)</strong>
          <span className="text-dim" style={{ display: 'block', fontWeight: 400, marginTop: 1 }}>
            A 25th word folded into your recovery phrase. Leave this off unless you already know you want one.
          </span>
        </span>
      </div>

      {enabled && (
        <>
          <div
            className="banner danger"
            data-testid="live-create-passphrase-warning"
            style={{ marginBottom: 12, alignItems: 'flex-start', flexDirection: 'column', gap: 4 }}
          >
            <strong>Your recovery phrase alone will no longer restore this wallet.</strong>
            <span style={{ fontWeight: 400 }}>
              Restoring needs the phrase and this passphrase together. Nobody, including us, can
              recover it or reset it. Lose it and these coins are gone for good.
            </span>
          </div>

          <PasswordField
            label="BIP39 passphrase"
            showLabel="Show"
            hideLabel="Hide"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="Enter passphrase"
            testId="live-create-passphrase"
          />
          <PasswordField
            label="Confirm passphrase"
            showLabel="Show"
            hideLabel="Hide"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Repeat passphrase"
            testId="live-create-passphrase-confirm"
            error={error}
          />
          {/* Item 16 of KNOWN_LIMITATIONS.md, said at the one screen where the
              user is choosing to take it on rather than buried in a document. */}
          <span className="text-faint" style={{ fontSize: 10.5, display: 'block', marginTop: 6, marginBottom: 12 }}>
            {noPassword
              ? `It is stored next to your recovery phrase, and with no wallet password anyone using ${inApp('this device', 'this browser')} can read both. It does not give you the deniability a passphrase kept outside the wallet would.`
              : 'It is stored encrypted next to your recovery phrase, under your wallet password, so this wallet can unlock later. That means it does not give you the deniability a passphrase kept outside the wallet would.'}
          </span>
        </>
      )}
    </>
  );
}

function CreateForm({ onBack }: { onBack(): void }) {
  const createWallet = useLiveStore((s) => s.createWallet);
  const addingWallet = useLiveStore((s) => s.addingWallet);
  const error = useLiveStore((s) => s.error);
  const [name, setName] = useState('');
  // Chains switched off in expert Settings are not offered for a new wallet.
  const hiddenChains = useLiveStore((s) => s.hiddenChains);
  // Empty in a build without the EVM engine, which drops the picker back to
  // its UTXO-only rows (see ChainPicker's own doc comment).
  const evmChains = useLiveStore((s) => s.evm.chains);
  // A new wallet starts on Base, where SATORI is; with no Base row, on Evrmore.
  // Worked out on every render until a network is picked, because the store
  // fills its chain list after start.
  const [picked, setPicked] = useState<PickerChainId | null>(null);
  const base = evmChainTarget('base');
  const offersBase = evmChains.some((c) => c.key === 'base') && !hiddenChains.includes(base);
  const network = picked ?? (offersBase ? base : 'mainnet');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [noPassword, setNoPassword] = useState(false);
  const [ack, setAck] = useState(false);
  // Opt-in BIP39 passphrase, off by default. Its own error slot, routed under the
  // Confirm passphrase field: painting it on the wallet-password pair would
  // redden the wrong field, the same trap the import form's phraseError avoids.
  const [usePassphrase, setUsePassphrase] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [passphraseConfirm, setPassphraseConfirm] = useState('');
  const [passphraseError, setPassphraseError] = useState('');
  const [localError, setLocalError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError('');
    setPassphraseError('');
    // Checked BEFORE the password fields. A password complaint is recoverable
    // noise; a mistyped passphrase is the one mistake on this form that cannot
    // be undone afterwards, so it must never be buried under "min 8 characters".
    if (usePassphrase) {
      if (!passphrase) {
        setPassphraseError('Enter a passphrase, or switch this option back off.');
        return;
      }
      if (passphrase !== passphraseConfirm) {
        setPassphraseError('Passphrases do not match.');
        return;
      }
    }
    if (!noPassword) {
      if (password.length < MIN_PASSWORD_LENGTH) {
        setLocalError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        return;
      }
      if (password !== confirm) {
        setLocalError('Passwords do not match.');
        return;
      }
    } else if (!ack) {
      setLocalError(PASSWORDLESS_ACK_REQUIRED);
      return;
    }
    setLoading(true);
    // `usePassphrase &&` is the second guard: the toggle already clears the
    // fields, so a value can only survive here as a bug, and this is a bug that
    // would create a wallet the user cannot restore.
    await createWallet(noPassword ? '' : password, name, network, usePassphrase ? passphrase : '');
    setLoading(false);
  };

  const displayError = localError || error;

  return (
    <form onSubmit={handleSubmit} data-testid="live-create" data-back-held={loading} style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      <h3 style={{ marginBottom: 4 }}>{addingWallet ? 'Add a wallet' : 'Create a wallet'}</h3>
      <p className="text-dim" style={{ fontSize: 12, marginBottom: 18 }}>
        {`A new wallet will be created on the real ${chainDisplayName(network)} mainnet. You will see your recovery phrase next. Write it down.`}
      </p>

      <TextField
        label="Wallet name (optional)"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="e.g. Savings"
        testId="live-wallet-name"
      />

      <ChainPicker
        hidden={hiddenChains}
        evmChains={evmChains}
        value={network}
        onChange={setPicked}
        testIdPrefix="live-create-chain"
        secretKind="phrase"
      />

      <PasswordSection
        noPassword={noPassword}
        onToggleNoPassword={(v) => { setNoPassword(v); setAck(false); setLocalError(''); }}
        password={password}
        setPassword={setPassword}
        confirm={confirm}
        setConfirm={setConfirm}
        error={displayError ?? undefined}
        passwordLabel={`Password (min ${MIN_PASSWORD_LENGTH} chars)`}
        ack={ack}
        onToggleAck={(v) => { setAck(v); setLocalError(''); }}
      />

      {noPassword && displayError && (
        <span role="alert" style={{ fontSize: 11.5, color: 'var(--danger)', display: 'block', marginTop: 2 }}>
          {displayError}
        </span>
      )}

      {/* Below the password choice on purpose: what can honestly be said about
          where the passphrase is stored is a statement ABOUT that choice, so it
          reads correctly only once the choice is already on screen. */}
      <div style={{ marginTop: 14 }}>
        <CreatePassphraseSection
          enabled={usePassphrase}
          onToggle={(v) => {
            setUsePassphrase(v);
            // Switching it off must leave nothing behind: a remembered value
            // would silently derive a different wallet on submit.
            setPassphrase('');
            setPassphraseConfirm('');
            setPassphraseError('');
          }}
          passphrase={passphrase}
          setPassphrase={setPassphrase}
          confirm={passphraseConfirm}
          setConfirm={setPassphraseConfirm}
          error={passphraseError || undefined}
          noPassword={noPassword}
        />
      </div>

      <div style={{ display: 'flex', gap: 9, marginTop: 6 }}>
        <Button type="button" variant="secondary" onClick={onBack} disabled={loading}>Back</Button>
        <Button type="submit" block loading={loading} data-testid="live-create-submit">
          Create wallet
        </Button>
      </div>
    </form>
  );
}

/**
 * "Confirm your recovery phrase": the second half of the backup step, between
 * the words and the wallet, on CREATED wallets only.
 *
 * A checkbox saying "I saved it" is a promise, not evidence, and nothing asks
 * about the phrase again after this screen. Asking for three words back at positions
 * the user could not have predicted is the only moment where a phrase that was
 * never actually written down can still be caught, while the words are one tap
 * away behind "Back to the phrase".
 *
 * A wrong answer clears the blanks and says so, and that is all it does: there
 * is no lockout and no limit, because the user is not an attacker here and the
 * only thing a hard failure mode would achieve is pushing them to screenshot the
 * phrase. Import never sees this screen (the phrase came from the user).
 */
function MnemonicVerify({
  words,
  quiz,
  onBack,
  onConfirmed,
}: {
  words: string[];
  /** Owned by MnemonicView, so stepping back to the words and returning asks
   *  for the SAME positions. Re-rolling them there would look like the wallet
   *  moving the goalposts while the user is trying to comply. */
  quiz: Quiz;
  onBack(): void;
  onConfirmed(): void;
}) {
  const [answers, setAnswers] = useState<(QuizChoice | null)[]>(() => quiz.positions.map(() => null));
  const [wrong, setWrong] = useState(false);

  const usedIds = new Set(answers.filter((a): a is QuizChoice => !!a).map((a) => a.id));
  const complete = answers.every((a) => !!a);

  /** A tapped chip drops into the first empty blank, left to right. */
  const place = (choice: QuizChoice) => {
    setWrong(false);
    setAnswers((prev) => {
      const idx = prev.findIndex((a) => !a);
      if (idx < 0) return prev;
      const next = [...prev];
      next[idx] = choice;
      return next;
    });
  };

  /** A tapped blank empties itself and returns its chip to the bank. */
  const clearSlot = (idx: number) => {
    setWrong(false);
    setAnswers((prev) => {
      if (!prev[idx]) return prev;
      const next = [...prev];
      next[idx] = null;
      return next;
    });
  };

  const submit = () => {
    if (checkQuiz(words, quiz.positions, answers.map((a) => a?.word ?? null))) {
      onConfirmed();
      return;
    }
    // Clearing on a wrong answer is deliberate: leaving three wrong words in
    // place invites re-submitting the same guess.
    setAnswers(quiz.positions.map(() => null));
    setWrong(true);
  };

  return (
    <div data-testid="live-mnemonic-verify">
      <h3 style={{ marginBottom: 6 }}>Confirm your recovery phrase</h3>
      <p className="text-dim" style={{ fontSize: 12, marginBottom: 14 }}>
        Tap the words that belong in these spots, using the phrase you just wrote down.
      </p>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(${quiz.positions.length}, 1fr)`,
          gap: 8,
          marginBottom: 12,
        }}
      >
        {quiz.positions.map((position, idx) => {
          const filled = answers[idx];
          return (
            <div key={position} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span className="text-faint" style={{ fontSize: 10.5, fontWeight: 600 }}>
                Word #{position}
              </span>
              <button
                type="button"
                data-testid={`live-mnemonic-slot-${position}`}
                aria-label={`Word number ${position}${filled ? `: ${filled.word}, tap to clear` : ', empty'}`}
                onClick={() => clearSlot(idx)}
                style={{
                  fontSize: 12,
                  fontWeight: 600,
                  minHeight: 34,
                  padding: '6px 6px',
                  borderRadius: 8,
                  cursor: filled ? 'pointer' : 'default',
                  color: 'var(--text)',
                  background: filled ? 'var(--card)' : 'transparent',
                  border: filled
                    ? '1px solid var(--border-strong)'
                    : '1px dashed var(--border-strong)',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {filled?.word ?? ''}
              </button>
            </div>
          );
        })}
      </div>

      <div
        data-testid="live-mnemonic-choices"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 7,
          justifyContent: 'center',
          background: 'var(--bg-elev)',
          borderRadius: 'var(--r-md)',
          border: '1px solid var(--border-strong)',
          padding: 12,
          marginBottom: 14,
        }}
      >
        {quiz.bank.map((choice) => {
          const used = usedIds.has(choice.id);
          return (
            <button
              key={choice.id}
              type="button"
              disabled={used}
              data-testid={`live-mnemonic-choice-${choice.id}`}
              onClick={() => place(choice)}
              style={{
                fontSize: 12,
                fontWeight: 600,
                padding: '6px 11px',
                borderRadius: 7,
                border: '1px solid var(--border-strong)',
                background: 'var(--card)',
                color: 'var(--text)',
                cursor: used ? 'default' : 'pointer',
                opacity: used ? 0.28 : 1,
                transition: 'opacity 0.15s',
              }}
            >
              {choice.word}
            </button>
          );
        })}
      </div>

      {/* Drawn always, and only unseen when there is nothing to say: it takes the same room either way, so no
          word or button moves under a finger as it comes or goes. The key makes it a new element when it
          speaks, which is when a screen reader reads an alert out. */}
      <div
        key={wrong ? 'said' : 'unsaid'}
        className="banner danger"
        role="alert"
        data-testid={wrong ? 'live-mnemonic-verify-error' : undefined}
        style={{ marginBottom: 14, alignItems: 'flex-start', visibility: wrong ? 'visible' : 'hidden' }}
      >
        <AlertTriangle size={14} />
        <span>Those are not the right words. Check your backup and try again.</span>
      </div>

      <Button
        block
        disabled={!complete}
        onClick={submit}
        data-testid="live-mnemonic-verify-submit"
        icon={<ShieldCheck size={15} />}
      >
        Confirm
      </Button>
      <Button
        block
        variant="ghost"
        onClick={onBack}
        data-testid="live-mnemonic-verify-back"
        style={{ marginTop: 8 }}
      >
        Back to the phrase
      </Button>
    </div>
  );
}

// How many words go in a row is not fixed, the width of a cell is: three tracks
// that shared the width grew to hold their words, and on a 320px phone the
// third ran out of the box to the screen's edge. So the grid takes as many per
// row as fit at no less than this, the width that holds the BIP39 list's widest
// word ("mushroom", 62px at this size) beside a two-figure number: three from
// 372px wide, two below. The screen scrolls.
const WORD_CELL_MIN_PX = 100;

function MnemonicView({ mnemonic, hasPassphrase }: { mnemonic: string; hasPassphrase: boolean }) {
  const clearPendingMnemonic = useLiveStore((s) => s.clearPendingMnemonic);
  const words = mnemonic.trim().split(/\s+/);
  const [saved, setSaved] = useState(false);
  // The words themselves are gone from the screen while the quiz is up: leaving
  // them visible would turn "confirm your backup" into a copying exercise.
  const [verifying, setVerifying] = useState(false);
  // Rolled once for this wallet, and held above the quiz view so it survives
  // "Back to the phrase" (see MnemonicVerify's `quiz` prop).
  const [quiz] = useState<Quiz>(() => buildQuiz(words, pickQuizPositions(words.length)));

  // Leaving this screen wipes the phrase from the clipboard if the user copied
  // it, without waiting out the 30 s timer. It runs here rather than on popup
  // teardown because the Clipboard API needs a focused document, which a
  // closing popup does not have (see services/clipboard.ts). A no-op unless a
  // SECRET is what we last put there, so an address copied afterwards survives.
  useEffect(() => () => { void clearSecretClipboardNow(); }, []);

  // No screenshot or recording takes the words, here or in the check of them; nothing of them is
  // drawn before that holds.
  const secure = useSecureWindow();
  if (!secure) return <div data-testid="live-onboarding" />;

  if (verifying) {
    return (
      <div data-testid="live-onboarding">
        <MnemonicVerify
          words={words}
          quiz={quiz}
          onBack={() => setVerifying(false)}
          onConfirmed={clearPendingMnemonic}
        />
      </div>
    );
  }

  return (
    <div data-testid="live-onboarding">
      <h3 style={{ marginBottom: 6 }}>Your recovery phrase</h3>
      {/* "the ONLY backup" is true for the overwhelming majority of wallets and
          FALSE for a passphrase one, where these words restore nothing on their
          own. Getting that wrong here is not a wording nit: it is the sentence
          the user acts on when deciding what to write down. */}
      <div
        className="banner danger"
        data-testid="live-mnemonic-warning"
        style={{ marginBottom: 14, alignItems: 'flex-start', flexDirection: 'column', gap: 4 }}
      >
        {hasPassphrase ? (
          <>
            <strong>This phrase alone will NOT restore this wallet.</strong>
            <span style={{ fontWeight: 400 }}>
              You set a BIP39 passphrase, so restoring needs the phrase and that passphrase
              together. Write both down now. Settings, under Security, can show the phrase again,
              but never the passphrase. Nobody, including us, can recover either one for you.
              Anyone with both controls your funds.
            </span>
          </>
        ) : (
          <>
            <strong>Write this down now. It is the ONLY backup.</strong>
            <span style={{ fontWeight: 400 }}>
              Settings, under Security, can show it again only while you can still open this wallet here.
              Anyone with this phrase controls your funds.
            </span>
          </>
        )}
      </div>

      <div
        data-testid="live-mnemonic"
        style={{
          display: 'grid',
          gridTemplateColumns: `repeat(auto-fill, minmax(${WORD_CELL_MIN_PX}px, 1fr))`,
          gap: 7,
          background: 'var(--bg-elev)',
          borderRadius: 'var(--r-md)',
          border: '1px solid var(--border-strong)',
          padding: 12,
          marginBottom: 12,
        }}
      >
        {words.map((word, i) => (
          <div
            key={i}
            style={{
              fontSize: 12,
              fontWeight: 600,
              padding: '5px 8px',
              background: 'var(--card)',
              borderRadius: 7,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <span style={{ fontSize: 10, color: 'var(--text-faint)', minWidth: 14, textAlign: 'right' }}>{i + 1}.</span>
            {/* Per-word testid (1-based, matching the number shown): the quiz
                below asks for words by POSITION, so the tests and the smokes
                need to read the phrase position by position, not as one blob. */}
            <span data-testid={`live-mnemonic-word-${i + 1}`}>{word}</span>
          </div>
        ))}
      </div>

      <div style={{ marginBottom: 16 }}>
        <CopyButton value={mnemonic} label="Copy recovery phrase" text="Copy all words" size={14} secret />
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          background: 'var(--card)',
          borderRadius: 'var(--r-md)',
          border: '1px solid var(--border)',
          padding: '10px 12px',
          marginBottom: 14,
          cursor: 'pointer',
        }}
        onClick={() => setSaved((v) => !v)}
        role="checkbox"
        aria-checked={saved}
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') setSaved((v) => !v); }}
        data-testid="live-mnemonic-saved"
      >
        <div
          style={{
            width: 18,
            height: 18,
            borderRadius: 5,
            border: `2px solid ${saved ? 'var(--success)' : 'var(--border-strong)'}`,
            background: saved ? 'var(--success-bg)' : 'transparent',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            transition: 'all 0.15s',
          }}
        >
          {saved && <span style={{ color: 'var(--success)', fontSize: 11, fontWeight: 700 }}>✓</span>}
        </div>
        <span style={{ fontSize: 12.5, fontWeight: 600 }}>
          {hasPassphrase
            ? 'I have written down my recovery phrase and my passphrase, and stored them safely.'
            : 'I have written down my recovery phrase and stored it safely.'}
        </span>
      </div>

      {/* Goes to the confirmation quiz, not to the wallet. The label is unchanged
          because what it promises is unchanged: this is still the way out of the
          phrase screen, and the step behind it takes seconds. */}
      <Button block disabled={!saved} onClick={() => setVerifying(true)} icon={<Download size={15} />}>
        I saved it, continue to wallet
      </Button>
    </div>
  );
}

function ImportForm({ onBack }: { onBack(): void }) {
  const importWallet = useLiveStore((s) => s.importWallet);
  const addingWallet = useLiveStore((s) => s.addingWallet);
  const [name, setName] = useState('');
  const [network, setNetwork] = useState<PickerChainId>('mainnet');
  // Chains switched off in expert Settings are not offered for a new wallet.
  const hiddenChains = useLiveStore((s) => s.hiddenChains);
  // Empty in a build without the EVM engine, which drops the picker back to
  // its UTXO-only rows (see ChainPicker's own doc comment).
  const evmChains = useLiveStore((s) => s.evm.chains);
  const [phrase, setPhrase] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [noPassword, setNoPassword] = useState(false);
  const [ack, setAck] = useState(false);
  // Error slots, routed to what each is ABOUT: errors in the phrase itself
  // under the Recovery phrase textarea, password errors on the password pair,
  // and a failed import above the buttons, where it blames neither. One shared
  // slot used to paint "Recovery phrase must be 12 or 24
  // words." under Confirm password and redden the wrong field.
  const [passphrase, setPassphrase] = useState('');
  const [phraseError, setPhraseError] = useState('');
  const [localError, setLocalError] = useState('');
  const [importError, setImportError] = useState('');
  const [loading, setLoading] = useState(false);
  useSecureWindow(); // a phrase is typed here

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError('');
    setPhraseError('');
    setImportError('');
    const listed = withoutListMarks(phrase);
    if (listed === null) {
      setPhraseError(NUMBERS_UNREAD);
      return;
    }
    const trimmed = readPhrase(listed.replace(/[,;]/g, ' '));
    if (!validateMnemonic(trimmed)) {
      setPhraseError(phraseMistake(trimmed));
      return;
    }
    if (!noPassword) {
      if (password.length < MIN_PASSWORD_LENGTH) {
        setLocalError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        return;
      }
      if (password !== confirm) {
        setLocalError('Passwords do not match.');
        return;
      }
    } else if (!ack) {
      setLocalError(PASSWORDLESS_ACK_REQUIRED);
      return;
    }
    setLoading(true);
    try {
      await importWallet(trimmed, noPassword ? '' : password, name, network, passphrase);
    } catch (err) {
      setImportError(mapImportError(err, 'wallet'));
      // The action keeps the raw message too, and the New wallet form draws whatever stands there.
      useLiveStore.setState({ error: null });
    }
    setLoading(false);
  };

  return (
    <form onSubmit={handleSubmit} data-testid="live-import" data-back-held={loading} style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      <h3 style={{ marginBottom: 4 }}>{addingWallet ? 'Add a wallet' : 'Import wallet'}</h3>
      <p className="text-dim" style={{ fontSize: 12, marginBottom: 16 }}>
        {`Enter your BIP39 recovery phrase (12, 15, 18, 21 or 24 words) to restore an existing ${chainDisplayName(network)} wallet.`}
      </p>

      <TextField
        label="Wallet name (optional)"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="e.g. Imported"
        testId="live-wallet-name"
      />

      <ChainPicker
        hidden={hiddenChains}
        evmChains={evmChains}
        value={network}
        onChange={setNetwork}
        testIdPrefix="live-import-chain"
        secretKind="phrase"
      />

      <div className="field" style={{ marginBottom: 13 }}>
        <label>Recovery phrase</label>
        <div className={`control${phraseError ? ' invalid' : ''}`} style={{ alignItems: 'flex-start', padding: '10px 12px' }}>
          <textarea
            rows={4}
            placeholder="word1 word2 word3 ..."
            value={phrase}
            onChange={(e) => { setPhrase(e.target.value); setPhraseError(''); setImportError(''); }}
            data-testid="live-import-input"
            aria-invalid={!!phraseError}
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            style={{ flex: 1, background: 'none', border: 'none', outline: 'none', resize: 'none', fontSize: 13, fontFamily: 'inherit', lineHeight: 1.5 }}
          />
        </div>
        {phraseError && <span className="error" role="alert" style={{ overflowWrap: 'anywhere' }}>{phraseError}</span>}
      </div>

      {/* BIP39 passphrase. Optional, and NOT the wallet password: it feeds the
          seed derivation, so leaving it empty when the phrase actually has one
          silently restores a DIFFERENT, empty wallet. That failure is why this
          field exists, so the copy names the consequence rather than the
          feature. Hidden behind a disclosure so it cannot be mistaken for a
          required step by the overwhelming majority who do not have one. */}
      <details className="disclosure" style={{ marginBottom: 13 }}>
        <summary
          className="text-dim"
          style={{ fontSize: 11.5, cursor: 'pointer', padding: '2px 0' }}
          data-testid="live-import-passphrase-toggle"
        >
          <ChevronRight size={13} className="disclosure-chev" aria-hidden />
          My phrase has a passphrase (25th word)
        </summary>
        <div style={{ marginTop: 8 }}>
          <TextField
            label="BIP39 passphrase"
            type="password"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            placeholder="Leave empty if you did not set one"
            testId="live-import-passphrase"
            autoComplete="off"
          />
          <span className="text-faint" style={{ fontSize: 10.5, display: 'block', marginTop: 6 }}>
            Part of your recovery phrase, not a password for this app. A different
            passphrase restores a different wallet. It is stored encrypted with your
            wallet password so this wallet can unlock later.
          </span>
        </div>
      </details>

      <PasswordSection
        noPassword={noPassword}
        onToggleNoPassword={(v) => { setNoPassword(v); setAck(false); setLocalError(''); }}
        password={password}
        setPassword={setPassword}
        confirm={confirm}
        setConfirm={setConfirm}
        error={localError || undefined}
        passwordLabel={`New password (min ${MIN_PASSWORD_LENGTH} chars)`}
        ack={ack}
        onToggleAck={(v) => { setAck(v); setLocalError(''); }}
        importing
      />

      {noPassword && localError && (
        <span role="alert" style={{ fontSize: 11.5, color: 'var(--danger)', display: 'block', marginTop: 2 }}>
          {localError}
        </span>
      )}

      {importError && (
        <span role="alert" style={{ fontSize: 11.5, color: 'var(--danger)', display: 'block', marginTop: 2 }}>
          {importError}
        </span>
      )}

      <div style={{ display: 'flex', gap: 9, marginTop: 20 }}>
        <Button type="button" variant="secondary" onClick={onBack} disabled={loading}>Back</Button>
        <Button type="submit" block loading={loading} data-testid="live-import-submit">
          Import wallet
        </Button>
      </div>
    </form>
  );
}

function PkImportForm({ onBack }: { onBack(): void }) {
  const importPrivateKeyWallet = useLiveStore((s) => s.importPrivateKeyWallet);
  const importNebKeyWallet = useLiveStore((s) => s.importNebKeyWallet);
  const [name, setName] = useState('');
  const [network, setNetwork] = useState<PickerChainId>('mainnet');
  // NEB is the one row of this form whose key is not a secp256k1 key (64 hex,
  // Ed25519): every UTXO/EVM path below is behind `!nebPicked`.
  const nebPicked = network === NEB_TARGET;
  // Chains switched off in expert Settings are not offered for a new wallet.
  const hiddenChains = useLiveStore((s) => s.hiddenChains);
  // Empty in a build without the EVM engine, which drops the picker back to
  // its UTXO-only rows (see ChainPicker's own doc comment).
  const evmChains = useLiveStore((s) => s.evm.chains);
  const [pk, setPk] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [noPassword, setNoPassword] = useState(false);
  const [ack, setAck] = useState(false);
  const [localError, setLocalError] = useState('');
  const [loading, setLoading] = useState(false);
  useSecureWindow(); // a key is typed here

  // Recomputed as the user types or switches chain, so the warning is on screen
  // BEFORE they submit rather than arriving as a surprise at the last click.
  const notice = useMemo(
    () =>
      nebPicked
        ? pk.trim() && !nebReads(pk)
          ? { error: NEB_UNREADABLE }
          : {}
        : pkChainNotice(pk, network as ChainChoice),
    [pk, network, nebPicked],
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError('');
    if (!pk.trim()) {
      setLocalError(nebPicked ? 'Enter a NEB secret key (64 hexadecimal characters).' : 'Enter a private key (WIF or hex).');
      return;
    }
    // Checked before the password fields: this is about the key they pasted, and
    // nagging about password length first would bury it.
    if (notice.error) {
      setLocalError(notice.error);
      return;
    }
    if (!nebPicked && !pkReads(pk)) {
      setLocalError(PK_UNREADABLE);
      return;
    }
    if (!noPassword) {
      if (password.length < MIN_PASSWORD_LENGTH) {
        setLocalError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
        return;
      }
      if (password !== confirm) {
        setLocalError('Passwords do not match.');
        return;
      }
    } else if (!ack) {
      setLocalError(PASSWORDLESS_ACK_REQUIRED);
      return;
    }
    setLoading(true);
    try {
      if (nebPicked) await importNebKeyWallet(pk.trim(), noPassword ? '' : password, name);
      else await importPrivateKeyWallet(pk.trim(), noPassword ? '' : password, name, network as ChainChoice);
    } catch (err) {
      setLocalError(
        nebPicked && err instanceof Error && err.message === 'already-added'
          ? 'This NEB key is already in the wallet.'
          : mapImportError(err, 'key'),
      );
      // The action keeps the raw message too, and the New wallet form draws whatever stands there.
      useLiveStore.setState({ error: null });
    }
    setLoading(false);
  };

  return (
    <form onSubmit={handleSubmit} data-testid="live-pk-import" data-back-held={loading} style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
      <h3 style={{ marginBottom: 4 }}>Import private key</h3>
      <p className="text-dim" style={{ fontSize: 12, marginBottom: 12 }}>
        Paste a single private key (WIF or 64-char hex). This creates a{' '}
        <strong>single-address wallet</strong>: one key, one address, no recovery phrase.
      </p>

      <div className="banner info" style={{ marginBottom: 14, alignItems: 'flex-start' }}>
        <Fingerprint size={14} />
        <span>Satori Network wallets are single private keys. You can reveal the key later, but there is no seed phrase to back up.</span>
      </div>

      <TextField
        label="Wallet name (optional)"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="e.g. Imported key"
        testId="live-wallet-name"
      />

      <ChainPicker
        hidden={hiddenChains}
        evmChains={evmChains}
        value={network}
        onChange={setNetwork}
        testIdPrefix="live-pk-chain"
        secretKind="key"
      />

      <div className="field" style={{ marginBottom: 13 }}>
        <label>{nebPicked ? 'NEB secret key (64 hexadecimal characters)' : 'Private key (WIF or hex)'}</label>
        <div className="control" style={{ alignItems: 'flex-start', padding: '10px 12px' }}>
          <textarea
            rows={3}
            placeholder={nebPicked ? '64-char hex' : 'Kx... / L... / 5... or 64-char hex'}
            value={pk}
            onChange={(e) => { setPk(e.target.value); setLocalError(''); }}
            data-testid="live-pk-input"
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            style={{ flex: 1, background: 'none', border: 'none', outline: 'none', resize: 'none', fontSize: 12.5, fontFamily: 'var(--mono, monospace)', lineHeight: 1.5, wordBreak: 'break-all' }}
          />
        </div>
      </div>

      {/* Soft warning only: the import still goes through. See pkChainNotice()
          for why a cross-chain key warns instead of being blocked. */}
      {notice.warning && (
        <div
          className="banner warning"
          data-testid="live-pk-chain-warning"
          style={{ marginBottom: 14, alignItems: 'flex-start' }}
        >
          <AlertTriangle size={14} />
          <span>{notice.warning}</span>
        </div>
      )}

      {/* .banner.info, not .banner.warning: the byte matches the selected chain,
          this is not a mismatch. Purely informational, so it must look nothing
          like the warning above or the refusal below (KNOWN_LIMITATIONS.md #10). */}
      {notice.notice && (
        <div
          className="banner info"
          data-testid="live-pk-chain-notice"
          style={{ marginBottom: 14, alignItems: 'flex-start' }}
        >
          <Info size={14} />
          <span>{notice.notice}</span>
        </div>
      )}

      <PasswordSection
        noPassword={noPassword}
        onToggleNoPassword={(v) => { setNoPassword(v); setAck(false); setLocalError(''); }}
        password={password}
        setPassword={setPassword}
        confirm={confirm}
        setConfirm={setConfirm}
        error={undefined}
        passwordLabel={`New password (min ${MIN_PASSWORD_LENGTH} chars)`}
        ack={ack}
        onToggleAck={(v) => { setAck(v); setLocalError(''); }}
        importing
      />

      {localError && (
        <span
          role="alert"
          data-testid="live-pk-error"
          style={{ fontSize: 11.5, color: 'var(--danger)', display: 'block', marginTop: 2 }}
        >
          {localError}
        </span>
      )}

      <div style={{ display: 'flex', gap: 9, marginTop: 20 }}>
        <Button type="button" variant="secondary" onClick={onBack} disabled={loading}>Back</Button>
        <Button type="submit" block loading={loading} data-testid="live-pk-submit">
          Import private key
        </Button>
      </div>
    </form>
  );
}

/** Small "Satori Network" identity strip. */
function BrandStrip() {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        marginTop: 18,
        paddingTop: 14,
        borderTop: '1px solid var(--border)',
      }}
    >
      <BrandLogo slot="satori" size={22} alt="Satori Network" />
      <span style={{ fontSize: 11, color: 'var(--text-dim)', lineHeight: 1.3 }}>
        <a
          href="https://satorinet.io"
          target="_blank"
          rel="noopener noreferrer"
          style={{ color: 'var(--text)', fontWeight: 700, textDecoration: 'none' }}
          data-testid="brand-strip-link"
        >
          Satori Network
        </a>
      </span>
    </div>
  );
}

export function LiveOnboarding() {
  const pendingMnemonic = useLiveStore((s) => s.pendingMnemonic);
  // The arrival class is dropped the moment its animation finishes: keeping it
  // would keep the mark composited as a GPU texture rasterised at CSS size,
  // which Windows display scaling then stretches into standing pixelation
  // (lock screen, 2026-08-25). Plain DOM after arrival = native-DPI crisp.
  const [markArrived, setMarkArrived] = useState(false);
  const markProps = {
    className: markArrived ? 'welcome-mark' : 'welcome-mark welcome-mark-arrive',
    // Any animationend from this element will do: the arrival (780ms) ends
    // before the glow swell (1100ms, and that one lives on ::before, which the
    // class removal does not touch), and jsdom's event carries no animationName.
    onAnimationEnd: () => setMarkArrived(true),
  };

  const pendingMnemonicHasPassphrase = useLiveStore((s) => s.pendingMnemonicHasPassphrase);
  const addingWallet = useLiveStore((s) => s.addingWallet);
  const cancelAddWallet = useLiveStore((s) => s.cancelAddWallet);
  // The Monero row exists only in a build with the engine, and "Import Monero
  // wallet" is offered only when ADDING a wallet to an existing install: a
  // first-run user starts from a recovery phrase, and adds Monero from the
  // chain switcher (the Monero engine design notes §10). An import of 25
  // words needs an app password or a wallet password to protect them
  // (LiveImportMonero asks when no app password is set).
  const moneroChain = useLiveStore((s) => s.monero?.chain ?? null);
  const openAddedMoneroWallet = useLiveStore((s) => s.openAddedMoneroWallet);
  const cancelRestore = useLiveStore((s) => s.cancelRestore);
  const [step, setStep] = useState<Step>('choose');
  const [restoring, setRestoring] = useState(false);
  const oldVersionKept = useOldVersionKept();

  // If wallet was just created and mnemonic is pending, show it.
  if (pendingMnemonic) {
    return (
      <div className="app-frame screen-enter" data-testid="live-onboarding">
        <div className="app-content">
          <MnemonicView mnemonic={pendingMnemonic} hasPassphrase={pendingMnemonicHasPassphrase} />
        </div>
      </div>
    );
  }

  const welcome = step === 'choose';

  return (
    <div className="app-frame screen-enter" data-testid="live-onboarding">
      {/* The animated Satori network, behind everything. Welcome step only: the
          create/import forms are work surfaces and the mnemonic screen above is
          the most serious screen in the wallet. */}
      {welcome && <ConstellationField />}
      <div className={welcome ? 'app-content welcome-centered' : 'app-content'}>
        {welcome && (
          <div className="welcome-wow">
            {/* Each element carries its own delay, so the block arrives as one
                movement rather than as one flash. See .wow-in in global.css. */}
            <div {...markProps}>
              <BrandLogo slot="satori" size={88} alt="Satori Network" />
            </div>
            <h2 className="welcome-wow-title wow-in" style={{ animationDelay: '90ms' }}>
              {addingWallet ? 'Add another wallet' : appName()}
            </h2>
            {/* The brand line, not a feature list: no chain is named here, and
                no chain ever should be (house rule: identity is multi-chain). */}
            <p className="welcome-wow-sub wow-in" style={{ animationDelay: '180ms' }}>
              {addingWallet
                ? 'Create a new wallet, restore a recovery phrase, or import a private key.'
                : isNativeShell()
                  ? 'Satori GO is the wallet in this app, made by Satori Network. It holds coins of several networks. Nobody but you holds the keys: they are created on this device and never leave it.'
                  : 'A non-custodial multi-chain wallet made by Satori Network. Your keys are created on this device and never leave it.'}
            </p>

            <div className="welcome-wow-actions">
              <Button
                block
                icon={<KeyRound size={15} />}
                onClick={() => setStep('create-form')}
                className="wow-in"
                style={{ animationDelay: '270ms' }}
              >
                Create new wallet
              </Button>
              <Button
                block
                variant="secondary"
                icon={<Download size={15} />}
                onClick={() => setStep('import-form')}
                className="wow-in"
                style={{ animationDelay: '350ms' }}
              >
                Import recovery phrase
              </Button>
              <Button
                block
                variant="secondary"
                icon={<Fingerprint size={15} />}
                onClick={() => setStep('pk-form')}
                data-testid="live-choose-pk"
                className="wow-in"
                style={{ animationDelay: '430ms' }}
              >
                Import private key
              </Button>
              {addingWallet && moneroChain && LiveImportMonero && (
                <Button
                  block
                  variant="secondary"
                  icon={<Download size={15} />}
                  onClick={() => setStep('xmr-import-form')}
                  data-testid="live-choose-xmr-import"
                  className="wow-in"
                  style={{ animationDelay: '470ms' }}
                >
                  Import Monero wallet (25 words)
                </Button>
              )}

              {/* The way back to a wallet the move made and the person has no more. */}
              {nativeMagicKeys && oldVersionKept && (
                <Button
                  block
                  variant="ghost"
                  onClick={() => askOldVersionAgain()}
                  data-testid="live-choose-old-version"
                  className="wow-in"
                  style={{ animationDelay: '490ms' }}
                >
                  {BRING_AGAIN}
                </Button>
              )}

              {/* The quiet way in: a new phone and the backup file saved from the
                  old one. An app that has wallets restores from Settings. */}
              {!addingWallet && (
                <Button
                  block
                  variant="ghost"
                  onClick={() => setStep('restore-form')}
                  data-testid="live-choose-restore"
                  className="wow-in"
                  style={{ animationDelay: '510ms' }}
                >
                  Restore from a backup file
                </Button>
              )}

              {addingWallet && (
                <Button
                  block
                  variant="ghost"
                  onClick={cancelAddWallet}
                  data-testid="live-add-wallet-cancel"
                  className="wow-in"
                  style={{ animationDelay: '510ms' }}
                >
                  Cancel
                </Button>
              )}
            </div>

            <BrandStrip />
          </div>
        )}

        {step === 'create-form' && <CreateForm onBack={() => setStep('choose')} />}
        {step === 'import-form' && <ImportForm onBack={() => setStep('choose')} />}
        {step === 'pk-form' && <PkImportForm onBack={() => setStep('choose')} />}
        {step === 'restore-form' && (
          // The panel Settings and the lock screen restore with, under a heading.
          <div data-testid="live-restore-file">
            <h3 style={{ marginBottom: 4 }}>Restore from a backup file</h3>
            <p className="text-dim" style={{ fontSize: 12, marginBottom: 5 }}>
              Choose the backup file you saved. You will need the password you gave it.
            </p>
            <RestorePanel onDone={() => setStep('choose')} cancel={false} onWriting={setRestoring} />
            <Button
              type="button"
              variant="secondary"
              block
              style={{ marginTop: 9 }}
              disabled={restoring}
              onClick={() => {
                // A file opened and then left is not kept.
                cancelRestore();
                setStep('choose');
              }}
              data-testid="live-restore-file-back"
            >
              Back
            </Button>
          </div>
        )}
        {step === 'xmr-import-form' && LiveImportMonero && (
          <Suspense fallback={<span className="spinner lg" style={{ color: 'var(--accent)' }} />}>
            <LiveImportMonero
              onBack={() => setStep('choose')}
              // The service has already made the imported wallet active and
              // unlocked; the store lands on it (phase ready, first scan).
              onImported={() => void openAddedMoneroWallet()}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
}
