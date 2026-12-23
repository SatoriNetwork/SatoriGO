// Payment channels: the list. The channels this wallet pays into and the ones that pay it, the key
// to give a payer, and the way to open one or add money (LiveChannelFund.tsx). Every figure shown is
// the store's (store/channels.ts).

import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowDownLeft, ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { CopyButton } from '../../components/CopyButton';
import { EmptyState } from '../../components/EmptyState';
import { SyncStatusPill } from '../../components/SyncStatusPill';
import { networkFor } from '../../services/chain/chainParams';
import type { LiveNetworkId } from '../../services/chain/liveWallet';
import { hideChannel, loadChannels, type ChannelsLoaded, type ChannelView } from '../../store/channels';
import { useLiveStore } from '../../store/liveStore';
import { amountWords, backWords, shortKey } from './channelWords';
import type { ChainToolProps } from './chainTools';
import { LiveChannelFund } from './LiveChannelFund';
import { LiveNav } from './LiveNav';

const UNREAD: ChannelsLoaded = { ok: false, message: 'Your channels could not be read. Try again.' };

function Channel({ view, ticker, children }: { view: ChannelView; ticker: string; children?: React.ReactNode }) {
  const pays = view.role === 'payer';
  return (
    <div className="card solid" style={{ marginBottom: 10 }} data-testid={`live-channels-channel-${view.address}`}>
      <div className="summary-table">
        <div className="sum-row">
          <span className="sum-key" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {pays ? <ArrowUpRight size={14} /> : <ArrowDownLeft size={14} />}
            {pays ? 'You pay' : 'Pays you'}
          </span>
          <span className="sum-val mono" data-testid="live-channels-other">{shortKey(view.otherKey)}</span>
        </div>
        <div className="sum-row" data-testid="live-channels-left">
          <span className="sum-key">{pays ? 'Left to pay' : 'Left in the channel'}</span>
          <span className="sum-val">{amountWords(view.left, ticker)}</span>
        </div>
        <div className="sum-row" data-testid="live-channels-paid">
          <span className="sum-key">{pays ? 'Paid so far' : 'Paid to you'}</span>
          <span className="sum-val">{amountWords(view.paid, ticker, 'Nothing yet')}</span>
        </div>
        <div className="sum-row" data-testid="live-channels-back">
          <span className="sum-key">{pays ? 'Can come back to you' : 'Can go back to them'}</span>
          <span className="sum-val">{backWords(view)}</span>
        </div>
      </div>
      {view.leftOut > 0 && (
        <p className="text-faint" style={{ fontSize: 11.5, lineHeight: 1.5, margin: '10px 2px 0' }} data-testid="live-channels-left-out">
          {view.leftOut === 1
            ? 'There is 1 more thing on this channel that this app cannot read. It is not counted here and is left alone.'
            : `There are ${view.leftOut} more things on this channel that this app cannot read. They are not counted here and are left alone.`}
        </p>
      )}
      {children && <div style={{ display: 'flex', gap: 9, marginTop: 12 }}>{children}</div>}
    </div>
  );
}

/** The list for the wallet and network now open. A change of either makes a new one (LiveChannels). */
function Channels({ ticker, onBack }: { ticker: string; onBack(): void }) {
  const [loaded, setLoaded] = useState<ChannelsLoaded | null>(null);
  const [asking, setAsking] = useState(true);
  // Counted up to read the list again.
  const [asks, setAsks] = useState(0);
  const [showHidden, setShowHidden] = useState(false);
  /** The channel money is being added to, or 'new'. */
  const [funding, setFunding] = useState<ChannelView | 'new' | null>(null);

  useEffect(() => {
    let stale = false;
    setAsking(true);
    void (async () => {
      // What the phone keeps shows at once; then the chain and the relay are asked.
      for (const ask of [false, true]) {
        const answer = await loadChannels(ask).catch(() => UNREAD);
        if (stale) return;
        setLoaded(answer);
      }
      setAsking(false);
    })();
    return () => {
      stale = true;
    };
  }, [asks]);

  const show = async (address: string) => {
    await hideChannel(address, false);
    setLoaded(await loadChannels(false).catch(() => UNREAD));
  };

  if (funding && loaded?.ok) {
    return (
      <LiveChannelFund
        into={funding === 'new' ? null : funding}
        ticker={ticker}
        holdsAssets={loaded.holdsAssets}
        onBack={() => setFunding(null)}
        onDone={() => {
          setFunding(null);
          setAsks(asks + 1);
        }}
      />
    );
  }

  const shown = loaded?.ok ? loaded.channels.filter((c) => !c.hidden) : [];
  const hidden = loaded?.ok ? loaded.channels.filter((c) => c.hidden) : [];
  const paying = shown.filter((c) => c.role === 'payer');
  const paid = shown.filter((c) => c.role === 'receiver');

  return (
    <div className="app-frame screen-enter">
      <div className="sub-header">
        <button type="button" className="icon-btn" onClick={onBack} aria-label="Back">
          <ChevronLeft size={20} />
        </button>
        <h2>Payment channels</h2>
        <SyncStatusPill compact />
      </div>
      <div className="app-content" data-testid="live-channels">
        <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '0 2px 12px' }}>
          A channel holds money for one person. You pay them from it a little at a time, and what you have not paid
          comes back to you after its lock ends.
        </p>
        {loaded === null && <p className="text-faint" style={{ fontSize: 12.5, margin: '0 2px' }}>Looking for your channels...</p>}
        {loaded && !loaded.ok && (
          <div className="banner warning" data-testid="live-channels-unavailable">
            <AlertTriangle size={14} />
            {loaded.message}
          </div>
        )}
        {loaded?.ok && (
          <>
            <div className="stack" style={{ marginBottom: 12 }}>
              <button type="button" className="list-row" onClick={() => setFunding('new')} data-testid="live-channels-open">
                <span className="row-icon">
                  <Plus size={17} />
                </span>
                <span className="row-main">
                  <span className="row-title">Open a channel</span>
                  <span className="row-desc">Set money aside to pay someone a little at a time</span>
                </span>
                <ChevronRight size={16} className="text-faint" />
              </button>
            </div>
            <div className="card" style={{ marginBottom: 12 }}>
              <div className="section-label" style={{ marginTop: 0 }}>Your channel key</div>
              <p className="text-dim" style={{ fontSize: 12, lineHeight: 1.5, margin: '0 0 8px' }}>
                Give this to someone who wants to pay you through a channel.
              </p>
              <div className="mono" style={{ fontSize: 11, wordBreak: 'break-all', marginBottom: 10 }} data-testid="live-channels-key">
                {loaded.key}
              </div>
              <CopyButton value={loaded.key} label="Copy your channel key" text="Copy key" size={14} testId="live-channels-key-copy" />
            </div>
            {[loaded.chainNote, loaded.relayNote].map(
              (note, i) =>
                note && (
                  <div key={i} className="banner warning" style={{ marginBottom: 12 }} data-testid={i === 0 ? 'live-channels-chain-note' : 'live-channels-relay-note'}>
                    <AlertTriangle size={14} />
                    {note}
                  </div>
                ),
            )}
            {asking && (
              <p className="text-faint" style={{ fontSize: 11.5, margin: '0 2px 10px' }} data-testid="live-channels-asking">
                Checking the network for news of your channels...
              </p>
            )}
            {paying.length > 0 && <div className="section-label">Channels you pay into</div>}
            {paying.map((view) => (
              <Channel key={view.address} view={view} ticker={ticker}>
                <button
                  type="button"
                  className="btn btn-secondary"
                  style={{ width: '100%' }}
                  onClick={() => setFunding(view)}
                  data-testid="live-channels-add"
                >
                  Add money
                </button>
              </Channel>
            ))}
            {paid.length > 0 && <div className="section-label">Channels that pay you</div>}
            {paid.map((view) => (
              <Channel key={view.address} view={view} ticker={ticker} />
            ))}
            {shown.length === 0 && !asking && (
              <div data-testid="live-channels-empty">
                <EmptyState
                  icon={<ArrowUpRight size={22} />}
                  title={hidden.length > 0 ? 'No channels shown' : 'No channels yet'}
                  description="Open one to pay someone, or give your channel key to someone who will pay you."
                />
              </div>
            )}
            {hidden.length > 0 && (
              <>
                <button
                  type="button"
                  className="list-row"
                  style={{ margin: '4px 0 10px' }}
                  aria-expanded={showHidden}
                  onClick={() => setShowHidden(!showHidden)}
                  data-testid="live-channels-hidden"
                >
                  <span className="row-main">
                    <span className="row-title">Hidden channels ({hidden.length})</span>
                    <span className="row-desc">Still on this phone. New money in one shows it again.</span>
                  </span>
                  {showHidden ? <ChevronDown size={16} className="text-faint" /> : <ChevronRight size={16} className="text-faint" />}
                </button>
                {showHidden &&
                  hidden.map((view) => (
                    <Channel key={view.address} view={view} ticker={ticker}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ width: '100%' }}
                        onClick={() => void show(view.address)}
                        data-testid="live-channels-show"
                      >
                        Show again
                      </button>
                    </Channel>
                  ))}
              </>
            )}
          </>
        )}
      </div>
      <LiveNav />
    </div>
  );
}

export function LiveChannels({ onBack }: ChainToolProps) {
  const wallets = useLiveStore((s) => s.wallets);
  const activeWalletId = useLiveStore((s) => s.activeWalletId);
  const phase = useLiveStore((s) => s.phase);
  const network = (wallets.find((w) => w.id === activeWalletId)?.network as LiveNetworkId | undefined) ?? 'mainnet';
  // Another wallet, another network, or the wallet locked: everything on screen was the old one's,
  // a review half done too, so all of it is dropped and read again for what is open now.
  return <Channels key={`${activeWalletId}:${network}:${phase}`} ticker={networkFor(network).ticker} onBack={onBack} />;
}
