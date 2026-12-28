// Making a new shared wallet (Safe): who owns it, how many must sign, what it costs, then the tick and the password.
// store/safeList.ts prices and sends it; the list (LiveSharedWallets.tsx) shows how it ends, and its address once it is
// there. Nothing is imported at run time from services/chain/evm (the build flag).

import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Button } from '../../../components/Button';
import { TextField } from '../../../components/TextField';
import { formatAmount } from '../../../services/chain/amounts';
import { useLiveStore, walletsOnChain } from '../../../store/liveStore';
import { ADDRESS_SHAPE, ADDRESS_TYPO, useSafeList, type NewSafeQuote } from '../../../store/safeList';
import { safeSigner, sameAddress } from '../../../store/safePayments';
import { ContactsPicker, MyWalletsPicker } from '../RecipientPickers';
import { ScanQrField } from '../ScanQrField';
import { useSending } from '../useSending';
import { shortAccountAddress } from '../walletGroups';
import { Banner, Confirm, EVM_ADDRESS_RE, Frame, Row, useNameOf, ZERO_RE } from './parts';

interface Props {
  onBack(): void;
  /** It was sent. `note` says so when the node gave no answer, and it may or may not be on its way. */
  onMade(note: string | null): void;
}

export function LiveNewSharedWallet({ onBack, onMade }: Props) {
  const chain = useSafeList((s) => s.chain);
  const quote = useSafeList((s) => s.quote);
  const make = useSafeList((s) => s.make);
  const isAddress = useSafeList((s) => s.isAddress);
  const wallets = useLiveStore((s) => s.wallets);
  const addressBook = useLiveStore((s) => s.addressBook);
  useLiveStore((s) => s.address);
  const nameOf = useNameOf();
  const account = safeSigner();
  const [name, setName] = useState('');
  const [owners, setOwners] = useState<string[]>(account ? [account] : []);
  // How many must sign, once the person has chosen: until then two, or the one owner there is.
  const [asked, setAsked] = useState<number | null>(null);
  const [typed, setTyped] = useState('');
  const [typedError, setTypedError] = useState('');
  // What Review or the making said, of the owners and the number as they were then: it goes when they change.
  const [error, setError] = useState('');
  const [pricing, setPricing] = useState(false);
  const [reviewed, setReviewed] = useState<NewSafeQuote | null>(null);
  const act = useSending();
  if (!chain) return null;

  const threshold = Math.min(asked ?? 2, owners.length);
  const isOwner = (address: string) => owners.some((o) => sameAddress(o, address));
  const me = account ? `${nameOf(account) ?? 'This account'} (${shortAccountAddress(account)})` : null;
  const mine = walletsOnChain(wallets, `evm:${chain.key}`).filter((w) => w.address && !isOwner(w.address));
  const contacts = addressBook.filter((c) => EVM_ADDRESS_RE.test(c.address) && !isOwner(c.address));
  const fee = (amount: bigint) => `${formatAmount(amount, chain.nativeDecimals)} ${chain.nativeTicker}`;

  const advice = [
    owners.length > 1 && threshold === 1 && 'With one signature, any one of them can take it all, alone.',
    owners.length > 1 && threshold === owners.length && 'When all of them must sign, one lost key and the money is stuck for good.',
    owners.length === 1 && 'With one owner it is not shared with anyone: add the others.',
    me && owners.length > 0 && !isOwner(account!) && `${me} is not one of the owners: you pay to make it, and will not be able to sign from this account.`,
  ].filter((a): a is string => !!a);

  // True once it is an owner. The box is left as it is: only "Add owner" empties it, so a tap elsewhere loses nothing.
  const addOwner = (text: string) => {
    const address = text.trim();
    setError('');
    if (!EVM_ADDRESS_RE.test(address)) return setTypedError(ADDRESS_SHAPE);
    if (ZERO_RE.test(address)) return setTypedError('That is the zero address. Nobody can sign for it.');
    if (isOwner(address)) return setTypedError('That address is already an owner.');
    if (!isAddress(address)) return setTypedError(ADDRESS_TYPO);
    setTypedError('');
    setOwners([...owners, address]);
    return true;
  };

  const review = async () => {
    setError('');
    // An address left in the box would be an owner the person meant and the shared wallet does not have. One that is
    // an owner already leaves nobody out.
    const left = typed.trim();
    if (left && !isOwner(left)) return setTypedError('Add this address as an owner, or clear the box.');
    setPricing(true);
    const got = await quote(owners, threshold);
    setPricing(false);
    if (got.ok) setReviewed(got.quote);
    else setError(got.message);
  };

  if (reviewed) {
    const { plan } = reviewed;
    const problem = plan.shortfall ?? plan.capRefusal;
    const payer = `${nameOf(reviewed.account) ?? 'this account'} (${shortAccountAddress(reviewed.account)})`;
    const confirm = async () => {
      setError('');
      const done = await make(reviewed, name);
      if (done.ok) onMade(done.note);
      else setError(done.message);
    };
    const back = () => {
      setError('');
      setReviewed(null);
    };
    return (
      // A key of its own: in the form's place it would keep the form's scroll, and open with its first lines out of sight.
      <Frame key="review" title="Check and make" onBack={back} held={act.sending}>
        <div data-testid="live-newsafe-review">
          <div className="card solid" style={{ marginBottom: 14 }}>
            <div className="summary-table">
              <Row label="What">Make a shared wallet</Row>
              {name.trim() && <Row label="Name">{name.trim()}</Row>}
              <Row label="Network">{chain.displayName}</Row>
              <Row label="Must sign">
                {reviewed.threshold} of {reviewed.owners.length} owners, for every payment
              </Row>
              {reviewed.owners.map((o, i) => (
                <Row key={o} label={`Owner ${i + 1}`} mono>
                  {nameOf(o) ? `${nameOf(o)} ` : ''}
                  {o}
                </Row>
              ))}
              <Row label="Estimated fee">{fee(plan.quote.estimatedTotal)}</Row>
              <Row label="Maximum fee">{fee(plan.quote.maxTotal)}</Row>
            </div>
          </div>
          <Banner tone="info">
            You pay the network fee from {payer}. The shared wallet's address is shown once it is made: nothing can be paid into it before.
          </Banner>
          {problem && <Banner tone="danger">{problem}</Banner>}
          {error && <Banner tone="danger" testId="live-newsafe-error">{error}</Banner>}
          <Confirm
            act={act}
            label="Make shared wallet"
            undone="Making a shared wallet costs the network fee and cannot be undone."
            blocked={!!problem}
            onBack={back}
            onConfirm={confirm}
          />
        </div>
      </Frame>
    );
  }

  return (
    <Frame title="New shared wallet" onBack={onBack}>
      <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 0, marginBottom: 14 }}>
        Choose who owns it and how many of them must sign every payment. It is made on {chain.displayName}.
      </p>
      <TextField
        label="Name (kept on this phone only)"
        placeholder="e.g. Family"
        value={name}
        onChange={(e) => setName(e.target.value)}
        testId="live-newsafe-name"
        autoComplete="off"
        maxLength={40}
      />

      <div className="section-label">Owners ({owners.length})</div>
      <div className="card solid" style={{ marginBottom: 12 }}>
        {!owners.length && <div className="text-dim" style={{ fontSize: 12.5 }}>No owner yet.</div>}
        {owners.map((o) => (
          <div key={o} data-testid="live-newsafe-owner" style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                {nameOf(o) ?? 'Owner'}
                {account && sameAddress(o, account) ? ' (this account)' : ''}
              </div>
              <div className="mono text-dim" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{o}</div>
            </div>
            <button
              type="button"
              className="icon-btn"
              onClick={() => {
                setError('');
                setOwners(owners.filter((x) => x !== o));
              }}
              aria-label={`Take ${nameOf(o) ?? o} off the owners`}
              data-testid="live-newsafe-owner-remove"
              style={{ width: 26, height: 26, flexShrink: 0 }}
            >
              <X size={15} />
            </button>
          </div>
        ))}
      </div>

      <ScanQrField
        label="Another owner's address"
        placeholder="0x..."
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          setTypedError('');
        }}
        testId="live-newsafe-owner-address"
        wrap
        autoComplete="off"
        error={typedError || undefined}
        onScan={(scanned) => {
          // One that is refused stands in the box, so the words under it speak of what is seen.
          if (!addOwner(scanned)) setTyped(scanned);
        }}
        onError={setTypedError}
        scanTestId="live-newsafe-scan"
      />
      <MyWalletsPicker wallets={mine} current="" onPick={addOwner} testIdPrefix="live-newsafe" noun="accounts" shortLen={6} caseInsensitive verb="Add" />
      <ContactsPicker contacts={contacts} onPick={addOwner} testIdPrefix="live-newsafe" shortLen={10} />
      <Button
        block
        variant="secondary"
        icon={<Plus size={14} />}
        onClick={() => {
          if (addOwner(typed)) setTyped('');
        }}
        data-testid="live-newsafe-owner-add"
        style={{ margin: '4px 0 6px' }}
      >
        Add owner
      </Button>

      <div className="section-label">How many must sign</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
        {owners.map((_, i) => (
          <button
            key={i}
            type="button"
            className={threshold === i + 1 ? 'chip' : 'chip neutral'}
            aria-pressed={threshold === i + 1}
            data-testid={`live-newsafe-sign-${i + 1}`}
            onClick={() => {
              setError('');
              setAsked(i + 1);
            }}
            style={{ cursor: 'pointer', minWidth: 34, justifyContent: 'center' }}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <div style={{ fontSize: 13, marginBottom: 12 }} data-testid="live-newsafe-threshold">
        {threshold} of {owners.length} must sign every payment.
      </div>

      {advice.length > 0 && (
        <div data-testid="live-newsafe-advice">
          {advice.map((a) => (
            <Banner key={a} tone="warning">{a}</Banner>
          ))}
        </div>
      )}

      {error && <Banner tone="danger" testId="live-newsafe-error">{error}</Banner>}
      <Button block onClick={() => void review()} loading={pricing} disabled={!owners.length} data-testid="live-newsafe-review-button">
        Review
      </Button>
    </Frame>
  );
}
