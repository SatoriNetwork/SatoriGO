// The shared wallets (Safe) of the network the wallet is on: the person's own, those only Safe's service names, adding
// one by its address, and how a new one is coming along. store/safeList.ts does all of that; this screen draws it. One
// of them is opened inside this screen (LiveSharedWallet.tsx), so coming back asks the service nothing more. Nothing
// is imported at run time from services/chain/evm (the build flag).

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Pencil, Plus, RefreshCw, Trash2, Users, X } from 'lucide-react';
import { Button } from '../../../components/Button';
import { CopyButton } from '../../../components/CopyButton';
import { EmptyState } from '../../../components/EmptyState';
import { TextField } from '../../../components/TextField';
import { useLiveStore } from '../../../store/liveStore';
import { useSafeList, type Making, type SafeFound, type SafeRow, type SafeWarning } from '../../../store/safeList';
import { safeSigner } from '../../../store/safePayments';
import { ScanQrField } from '../ScanQrField';
import { PULL_TRIGGER, usePullToRefresh } from '../usePullToRefresh';
import { shortAccountAddress } from '../walletGroups';
import { LiveNewSharedWallet } from './LiveNewSharedWallet';
import { LiveSharedWallet } from './LiveSharedWallet';
import { Banner, Frame, onlyOn, useNameOf } from './parts';

interface Props {
  onBack(): void;
}

type View = { name: 'list' } | { name: 'add' } | { name: 'new' } | { name: 'one'; address: string };

const WARNINGS: Record<SafeWarning, string> = {
  module: 'A module can spend from it without any signature.',
  guard: 'A guard contract can block its payments.',
  handler: "A helper contract that is not Safe's own can sign for it on its own, for some tokens.",
  'too-old': 'This app cannot sign or send for its version. You can look, but it may not show everything that can spend from it.',
};
const tone = (w: SafeWarning) => (w === 'module' || w === 'handler' ? 'danger' : 'warning');

const NO_ACCOUNT = "Shared wallets are for Ethereum-type accounts. Switch to one of yours on the wallet's home.";

export function LiveSharedWallets({ onBack }: Props) {
  const chainKey = useLiveStore((s) => s.evm.activeChainKey);
  const address = useLiveStore((s) => s.address);
  const open = useSafeList((s) => s.open);
  const close = useSafeList((s) => s.close);
  const refresh = useSafeList((s) => s.refresh);
  const { chain, rows, loading, problem, note, partial, unchecked, making } = useSafeList();
  const [view, setView] = useState<View>({ name: 'list' });
  const [notice, setNotice] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const { pull, refreshing } = usePullToRefresh(rootRef, refresh, __NATIVE__ && view.name === 'list');

  useEffect(() => {
    setView({ name: 'list' });
    setNotice(null);
    if (!chainKey) return;
    void open(chainKey);
    return close;
  }, [chainKey, address, open, close]);

  const go = (next: View) => {
    setNotice(null);
    setView(next);
  };
  const list = () => go({ name: 'list' });

  if (view.name === 'one' && chainKey) {
    const row = rows.find((r) => r.address === view.address);
    return (
      <LiveSharedWallet
        chainKey={chainKey}
        address={view.address}
        name={row?.name ?? undefined}
        top={row && !row.added ? <NotOnList address={row.address} /> : undefined}
        onBack={list}
      />
    );
  }
  if (view.name === 'new' && chain) {
    return (
      <LiveNewSharedWallet
        onBack={list}
        onMade={(said) => {
          setView({ name: 'list' });
          setNotice(said);
        }}
      />
    );
  }
  if (view.name === 'add' && chain) {
    return <Add onBack={list} onOpen={(found) => go({ name: 'one', address: found })} />;
  }

  const mine = rows.filter((r) => r.added);
  const found = rows.filter((r) => !r.added);
  const said = chainKey ? problem : NO_ACCOUNT;
  const short = !!note || partial || unchecked > 0;

  return (
    <Frame
      title="Shared wallets"
      onBack={onBack}
      rootRef={rootRef}
      right={
        <button type="button" className="icon-btn" onClick={() => void refresh()} aria-label="Refresh" data-testid="live-safes-refresh" disabled={loading || !chain}>
          <RefreshCw size={17} className={loading ? 'spin' : ''} />
        </button>
      }
      footer={
        (pull > 0 || refreshing) && (
          <div className="pull-refresh" style={{ transform: `translate(-50%, ${pull}px)`, opacity: Math.min(1, pull / PULL_TRIGGER) }} aria-hidden>
            <RefreshCw size={16} className={refreshing ? 'spin' : ''} />
          </div>
        )
      }
    >
      {said && <Banner tone="danger" testId="live-safes-problem">{said}</Banner>}
      {notice && <Banner tone="warning" testId="live-safes-notice">{notice}</Banner>}
      {making.map((m) => (
        <MakingBanner key={m.txid} making={m} />
      ))}

      {chain && (
        <>
          <p className="text-dim" style={{ fontSize: 12, marginTop: 0, marginBottom: 14, lineHeight: 1.5 }} data-testid="live-safes-about">
            A shared wallet is one that several people must sign to spend from. It is a Safe, so Safe's own app opens it too. These are on{' '}
            {chain.displayName}.
          </p>

          {!mine.length ? (
            <div data-testid="live-safes-empty">
              <EmptyState
                icon={<Users size={20} />}
                title={loading ? 'Looking…' : 'No shared wallets yet'}
                description="Make a new one, or add one you already share by its address."
              />
            </div>
          ) : (
            <div className="stack">
              {mine.map((r) => (
                <OwnRow key={r.address} row={r} loading={loading} onOpen={() => go({ name: 'one', address: r.address })} />
              ))}
            </div>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 9, margin: '14px 0' }}>
            <Button block icon={<Plus size={14} />} onClick={() => go({ name: 'new' })} data-testid="live-safes-new">
              Make a new shared wallet
            </Button>
            <Button block variant="secondary" onClick={() => go({ name: 'add' })} data-testid="live-safes-add">
              Add one by its address
            </Button>
          </div>

          {(found.length > 0 || short) && (
            <div data-testid="live-safes-found">
              {found.length > 0 && (
                <>
                  <div className="section-label">Found, not on your list</div>
                  <p className="text-dim" style={{ fontSize: 12, marginTop: 0, marginBottom: 10, lineHeight: 1.5 }}>
                    Safe's service says this account is an owner of {found.length > 1 ? 'these' : 'this one'}. That does not make{' '}
                    {found.length > 1 ? 'them' : 'it'} yours: anyone can make a shared wallet that names you, with an address made to look like one you
                    know, so that you pay into theirs. Keep one only if you know who made it.
                  </p>
                </>
              )}
              {short && (
                <div data-testid="live-safes-service">
                  {note && <Banner tone="warning">{note}</Banner>}
                  {partial && <Banner tone="warning">Safe's service has more than it gave, or gave some that cannot be read: there may be others.</Banner>}
                  {unchecked > 0 && (
                    <Banner tone="warning">
                      {unchecked} that Safe's service named could not be read from the network just now, and {unchecked > 1 ? 'are' : 'is'} not shown. Refresh to
                      try again.
                    </Banner>
                  )}
                </div>
              )}
              <div className="stack">
                {found.map((r) => (
                  <FoundRow key={r.address} row={r} loading={loading} onOpen={() => go({ name: 'one', address: r.address })} />
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </Frame>
  );
}

/** Above one that is looked at and is not the person's own: its address is not one to pay into on the service's word. */
function NotOnList({ address }: { address: string }) {
  const keep = useSafeList((s) => s.keep);
  return (
    <Banner tone="warning" testId="live-safes-unlisted">
      This shared wallet is not on your list. Safe's service found it because it names this account as an owner. Anyone can make one that names
      you, at an address made to look like one you know, so that you pay into theirs by mistake. Check the whole address before you pay into
      it, and keep it only if you know who made it.
      <span style={{ display: 'block', marginTop: 8 }}>
        <Button size="sm" onClick={() => void keep(address)} data-testid="live-safes-keep">Keep on my list</Button>
      </span>
    </Banner>
  );
}

// ---------------------------------------------------------------------------
// A new one, while it is made and after
// ---------------------------------------------------------------------------

function MakingBanner({ making: m }: { making: Making }) {
  const dismiss = useSafeList((s) => s.dismiss);
  const refresh = useSafeList((s) => s.refresh);
  const what = m.name ?? 'Your new shared wallet';
  const explorer = (
    <a href={m.explorerUrl} target="_blank" rel="noreferrer">Open in explorer</a>
  );
  const done = (label: string) => (
    <button type="button" className="chip neutral" onClick={() => void dismiss(m.txid)} data-testid="live-safes-making-dismiss" style={{ cursor: 'pointer' }}>
      {label}
    </button>
  );
  const line = { display: 'block', marginTop: 6 } as const;

  if (m.kind === 'made' && m.address) {
    return (
      <Banner tone="info" testId="live-safes-making">
        {what} is made, on {m.network}. You can pay into it at:
        <span className="mono" style={{ ...line, fontSize: 11.5, display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ overflowWrap: 'anywhere', minWidth: 0, flex: 1 }}>{m.address}</span>
          <CopyButton value={m.address} label="Copy the shared wallet's address" />
        </span>
        <span style={line}>{onlyOn(m.network)}</span>
        <span style={line}>{done('Got it')}</span>
      </Banner>
    );
  }
  if (m.kind === 'wrong') {
    return (
      <Banner tone="danger" testId="live-safes-making">
        A shared wallet was made on {m.network}, but it is not the one you asked for: its owners, how many must sign or what it is made of differ. It is
        not on your list. Do not pay into it. The network fee was paid. {explorer}
        <span style={line}>{done('Got it')}</span>
      </Banner>
    );
  }
  if (m.kind === 'failed') {
    return (
      <Banner tone="danger" testId="live-safes-making">
        {what} was not made: {m.network} refused it. The network fee was paid, and nothing else. {explorer}
        <span style={line}>{done('Got it')}</span>
      </Banner>
    );
  }
  if (m.late) {
    return (
      <Banner tone="warning" testId="live-safes-making">
        {what} has not been made on {m.network} after five minutes. It may still arrive, or it may never arrive: a network can drop what it was sent.
        Its address was never shown, so nothing was paid into it, and the fee is only paid if it arrives. {explorer}
        <span style={{ ...line, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="chip neutral" onClick={() => void refresh()} data-testid="live-safes-making-again" style={{ cursor: 'pointer' }}>
            Look again
          </button>
          {done('Stop waiting')}
        </span>
      </Banner>
    );
  }
  return (
    <Banner tone="info" testId="live-safes-making">
      {what} is being made on {m.network}. This can take a minute. Do not pay into it yet: its address is shown here once it is there. {explorer}
    </Banner>
  );
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

/** What every row says of its shared wallet, under its name or address. */
function Facts({ row, loading }: { row: SafeRow; loading: boolean }) {
  return (
    <>
      <div className="token-sub">
        {row.threshold} of {row.owners} must sign.{row.owner ? '' : ' This account is not one of its owners: it can look, not sign.'}
      </div>
      {!row.checked && !loading && (
        <div className="token-sub">
          It could not be checked just now. Its owners and how many must sign are as they were last time, and whether anything else can spend from it is
          not known.
        </div>
      )}
      {row.warnings.map((w) => (
        <div key={w} className="token-sub" style={{ color: `var(--${tone(w)})` }}>{WARNINGS[w]}</div>
      ))}
    </>
  );
}

/** Asks before one is taken off the list, or before one that was only found stops being shown. */
function RemoveAsk({ row, onDone }: { row: SafeRow; onDone(): void }) {
  const remove = useSafeList((s) => s.remove);
  const what = row.name ?? shortAccountAddress(row.address);
  return (
    <div className="card" data-testid="live-safes-remove-ask" style={{ fontSize: 12.5, lineHeight: 1.5, overflowWrap: 'anywhere' }}>
      {row.added
        ? `Take ${what} off the list? It only stops being shown here: the shared wallet and what it holds are untouched. You can add it again by its address.`
        : `Stop showing ${what}? It is not on your list. It only stops being shown here: the shared wallet and what it holds are untouched. You can add it by its address.`}
      <div style={{ display: 'flex', gap: 9, marginTop: 10 }}>
        <Button size="sm" variant="secondary" onClick={onDone} data-testid="live-safes-remove-no">{row.added ? 'Keep it' : 'Go on showing it'}</Button>
        <Button
          size="sm"
          variant="danger"
          onClick={() => {
            onDone();
            void remove(row.address);
          }}
          data-testid="live-safes-remove-yes"
        >
          {row.added ? 'Take off' : 'Stop showing'}
        </Button>
      </div>
    </div>
  );
}

const ICON = { width: 26, height: 26, flexShrink: 0 } as const;

function OwnRow({ row, loading, onOpen }: { row: SafeRow; loading: boolean; onOpen(): void }) {
  const rename = useSafeList((s) => s.rename);
  const [mode, setMode] = useState<'shown' | 'naming' | 'removing'>('shown');
  const [name, setName] = useState('');
  const title = row.name ?? 'Shared wallet';

  if (mode === 'removing') return <RemoveAsk row={row} onDone={() => setMode('shown')} />;
  if (mode === 'naming') {
    const save = () => {
      setMode('shown');
      void rename(row.address, name);
    };
    return (
      <div className="token-row" style={{ alignItems: 'flex-start', gap: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <TextField
            label="Name (kept on this phone only)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Family"
            testId="live-safes-name-input"
            autoComplete="off"
            autoFocus
            maxLength={40}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save();
              if (e.key === 'Escape') { e.preventDefault(); setMode('shown'); }
            }}
          />
          <div className="token-sub mono" style={{ wordBreak: 'break-all', marginTop: 4 }}>{row.address}</div>
        </div>
        <button type="button" className="icon-btn" onClick={save} aria-label={`Save the name of ${title}`} data-testid="live-safes-name-save" style={{ ...ICON, color: 'var(--accent)' }}>
          <Check size={15} />
        </button>
        <button type="button" className="icon-btn" onClick={() => setMode('shown')} aria-label="Cancel" data-testid="live-safes-name-cancel" style={ICON}>
          <X size={15} />
        </button>
      </div>
    );
  }
  return (
    <div className="token-row" data-testid="live-safes-row" style={{ alignItems: 'flex-start', gap: 8 }}>
      <button type="button" onClick={onOpen} data-testid="live-safes-open" aria-label={`Open ${title}`} style={OPEN}>
        <div className="token-name" style={{ overflowWrap: 'anywhere' }}>{title}</div>
        <div className="token-sub mono" style={{ wordBreak: 'break-all' }}>{row.address}</div>
        <Facts row={row} loading={loading} />
      </button>
      <button
        type="button"
        className="icon-btn"
        onClick={() => {
          setName(row.name ?? '');
          setMode('naming');
        }}
        aria-label={`Change the name of ${title}`}
        data-testid="live-safes-rename"
        style={ICON}
      >
        <Pencil size={13} />
      </button>
      <button type="button" className="icon-btn danger" onClick={() => setMode('removing')} aria-label={`Take ${title} off the list`} data-testid="live-safes-remove" style={ICON}>
        <Trash2 size={14} />
      </button>
      <ChevronRight size={16} style={{ flexShrink: 0, marginTop: 5 }} aria-hidden />
    </div>
  );
}

/** The part of a row that opens it: all of it but its small buttons. */
const OPEN = {
  flex: 1,
  minWidth: 0,
  padding: 0,
  border: 0,
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'left',
  cursor: 'pointer',
} as const;

function FoundRow({ row, loading, onOpen }: { row: SafeRow; loading: boolean; onOpen(): void }) {
  const keep = useSafeList((s) => s.keep);
  const [removing, setRemoving] = useState(false);
  if (removing) return <RemoveAsk row={row} onDone={() => setRemoving(false)} />;
  return (
    <div className="token-row" data-testid="live-safes-found-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
      <div>
        <div className="token-sub mono" style={{ wordBreak: 'break-all', color: 'var(--text)' }}>{row.address}</div>
        <Facts row={row} loading={loading} />
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <Button size="sm" variant="secondary" onClick={onOpen} data-testid="live-safes-look">Look</Button>
        <Button size="sm" onClick={() => void keep(row.address)} data-testid="live-safes-keep">Keep on my list</Button>
        <span style={{ flex: 1 }} />
        <button type="button" className="icon-btn danger" onClick={() => setRemoving(true)} aria-label={`Stop showing ${shortAccountAddress(row.address)}`} data-testid="live-safes-remove" style={ICON}>
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Adding one by its address
// ---------------------------------------------------------------------------

function Add({ onBack, onOpen }: { onBack(): void; onOpen(address: string): void }) {
  const chain = useSafeList((s) => s.chain)!;
  const check = useSafeList((s) => s.check);
  const add = useSafeList((s) => s.add);
  const nameOf = useNameOf();
  useLiveStore((s) => s.address);
  const account = safeSigner();
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [found, setFound] = useState<SafeFound | null>(null);
  // An answer for an address that was typed over since is not shown.
  const asked = useRef(0);

  const typed = (value: string) => {
    asked.current++;
    setText(value);
    setError('');
    setFound(null);
    // The read under way is for the old text: nothing waits for it, and the new one can be looked up.
    setReading(false);
  };
  const lookUp = async (value: string) => {
    const mine = ++asked.current;
    setError('');
    setFound(null);
    setReading(true);
    const got = await check(value);
    if (mine !== asked.current) return;
    setReading(false);
    if (got.ok) setFound(got.found);
    else setError(got.message);
  };
  const me = account ? `${nameOf(account) ?? 'This account'} (${shortAccountAddress(account)})` : null;

  return (
    <Frame title="Add a shared wallet" onBack={onBack}>
      <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 0, marginBottom: 14 }}>
        Paste the address of a shared wallet on {chain.displayName}, as another owner or Safe's own app gives it. You see what is there before it is
        added.
      </p>
      <ScanQrField
        label={`Shared wallet's address on ${chain.displayName}`}
        placeholder="0x..."
        value={text}
        onChange={(e) => typed(e.target.value)}
        testId="live-safes-address"
        autoComplete="off"
        error={error || undefined}
        onScan={(scanned) => {
          typed(scanned);
          void lookUp(scanned);
        }}
        onError={setError}
        scanTestId="live-safes-scan"
      />
      {!found && (
        <Button block onClick={() => void lookUp(text)} loading={reading} disabled={!text.trim()} data-testid="live-safes-check" style={{ marginTop: 12 }}>
          Look it up
        </Button>
      )}

      {found && (
        <>
          {found.warnings.length > 0 && (
            <div data-testid="live-safes-found-warnings" style={{ marginTop: 12 }}>
              {found.warnings.map((w) => (
                <Banner key={w} tone={tone(w)}>{WARNINGS[w]}</Banner>
              ))}
            </div>
          )}
          <div className="card solid" style={{ margin: '12px 0 14px' }} data-testid="live-safes-found-card">
            <div className="mono" style={{ fontSize: 11.5, overflowWrap: 'anywhere' }}>{found.address}</div>
            <div className="text-dim" style={{ fontSize: 12, margin: '8px 0' }}>
              On {chain.displayName}. {found.threshold} of {found.ownerList.length} owners must sign every payment.
            </div>
            {found.ownerList.map((o) => (
              <div key={o} data-testid="live-safes-found-owner" style={{ padding: '4px 0' }}>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>{nameOf(o) ?? 'Owner'}</div>
                <div className="mono text-dim" style={{ fontSize: 11, overflowWrap: 'anywhere' }}>{o}</div>
              </div>
            ))}
            <div style={{ fontSize: 12, marginTop: 8, lineHeight: 1.5 }}>
              {!me
                ? 'Switch to an Ethereum-type account of yours to sign for it.'
                : found.owner
                  ? `${me} is one of the owners.`
                  : `${me} is not one of the owners: it can look, but cannot sign.`}
              {found.listed ? ' This shared wallet is on your list already.' : ''}
            </div>
          </div>
          {found.listed ? (
            <Button block onClick={() => onOpen(found.address)} data-testid="live-safes-add-open">Open it</Button>
          ) : (
            <>
              <TextField
                label="Name (kept on this phone only)"
                placeholder="e.g. Family"
                value={name}
                onChange={(e) => setName(e.target.value)}
                testId="live-safes-add-name"
                autoComplete="off"
                maxLength={40}
              />
              <Button
                block
                onClick={() => {
                  void add(found, name).then(onBack);
                }}
                data-testid="live-safes-add-save"
                style={{ marginTop: 12 }}
              >
                Add to my list
              </Button>
            </>
          )}
        </>
      )}
    </Frame>
  );
}
