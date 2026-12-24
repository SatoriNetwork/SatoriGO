// Payment channels: the list. The channels this wallet pays into and the ones that pay it, each
// opening its own page (LiveChannel.tsx), the key to give a payer, and the way to open a new one
// (LiveChannelFund.tsx). Every figure shown is the store's (store/channels.ts).

import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { CopyButton } from '../../components/CopyButton';
import { EmptyState } from '../../components/EmptyState';
import { networkFor } from '../../services/chain/chainParams';
import type { LiveNetworkId } from '../../services/chain/liveWallet';
import { loadChannels, loadStrangers, type ChannelsLoaded, type ChannelView, type StrangersLoaded } from '../../store/channels';
import { useLiveStore } from '../../store/liveStore';
import { Figures, Warning } from './channelParts';
import { Header } from './pageParts';
import type { ChainToolProps } from './chainTools';
import { LiveChannel } from './LiveChannel';
import { LiveChannelFund } from './LiveChannelFund';
import { LiveNav } from './LiveNav';
import { OldVersionCards, type OldKind } from './oldVersion';

const OLD: OldKind = {
  thing: 'payment channel',
  untouched: 'What a channel holds is untouched by this.',
  whose: 'Switch to the wallet it was made with to see it.',
  testId: 'live-channels-magic',
};

const UNREAD: ChannelsLoaded = { ok: false, message: 'Your channels could not be read. Try again.' };

function Card({ view, ticker, onOpen }: { view: ChannelView; ticker: string; onOpen(): void }) {
  return (
    <button
      type="button"
      className="card solid"
      style={{ display: 'block', width: '100%', marginBottom: 10, color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}
      onClick={onOpen}
      data-testid={`live-channels-channel-${view.address}`}
    >
      <Figures view={view} ticker={ticker} opens />
    </button>
  );
}

/** The list for the wallet and network now open. A change of either makes a new one (LiveChannels). */
function Channels({ ticker, onBack }: { ticker: string; onBack(): void }) {
  const [loaded, setLoaded] = useState<ChannelsLoaded | null>(null);
  const [asking, setAsking] = useState(true);
  // Counted up to read the list again.
  const [asks, setAsks] = useState(0);
  const [showHidden, setShowHidden] = useState(false);
  /** The address of the channel whose page is open, or 'new' for the form of a new one. */
  const [open, setOpen] = useState<string | null>(null);
  /** The answer of the last look: the phone's own read is handed it, for what the network said. It goes with this
   *  list. */
  const last = useRef<ChannelsLoaded | null>(null);
  /** Those somebody opened to this wallet and the person has not kept. */
  const [strangers, setStrangers] = useState<StrangersLoaded | null>(null);
  const lastStrangers = useRef<StrangersLoaded | null>(null);

  useEffect(() => {
    let stale = false;
    const isLeft = () => stale;
    setAsking(true);
    void (async () => {
      // What the phone keeps shows at once; then the chain and the relays are asked.
      let own: ChannelsLoaded = UNREAD;
      for (const ask of [false, true]) {
        own = await loadChannels(ask, last.current, isLeft).catch(() => UNREAD);
        if (stale) return;
        if (ask) last.current = own;
        setLoaded(own);
      }
      // Only then the others', as there can be any number of them.
      for (const ask of own.ok ? [false, true] : []) {
        const answer = await loadStrangers(ask, { tip: own.ok ? own.tip : null, last: lastStrangers.current, isLeft }).catch(() => null);
        if (stale) return;
        if (!answer) continue;
        if (ask) lastStrangers.current = answer;
        setStrangers(answer);
        if (!answer.ok || !answer.ownNews) continue;
        const again = await loadChannels(false, last.current, isLeft).catch(() => own);
        if (stale) return;
        setLoaded(again);
      }
      setAsking(false);
    })();
    return () => {
      stale = true;
    };
  }, [asks]);

  const again = () => setAsks((n) => n + 1);
  // Something was sent on this channel: what the last look heard of it is no longer so.
  const sent = (address: string) => {
    const look = last.current;
    if (look?.ok) last.current = { ...look, channels: look.channels.filter((c) => c.address !== address) };
    const others = lastStrangers.current;
    if (others?.ok) lastStrangers.current = { ...others, channels: others.channels.filter((c) => c.address !== address) };
  };
  // The way back to the list reads it again: what was done where the person was, or only reviewed, may have changed
  // what the phone keeps. It is asking from its first frame, so that the older read never says there are none.
  const toList = () => {
    setOpen(null);
    setAsking(true);
    again();
  };

  if (open === 'new' && loaded?.ok) {
    return (
      <LiveChannelFund
        into={null}
        myKey={loaded.key}
        ticker={ticker}
        holdsAssets={loaded.holdsAssets}
        onBack={toList}
        onDone={(address) => {
          sent(address);
          toList();
        }}
      />
    );
  }
  // One just kept is on both until the others' are read again.
  const theirs = strangers?.ok && loaded?.ok ? strangers.channels.filter((c) => !loaded.channels.some((own) => own.address === c.address)) : [];
  const opened = loaded?.ok ? [...loaded.channels, ...theirs].find((c) => c.address === open) : undefined;
  if (opened && loaded?.ok) {
    return (
      <LiveChannel
        view={opened}
        ticker={ticker}
        holdsAssets={loaded.holdsAssets}
        chainNote={loaded.chainNote}
        relayNote={loaded.relayNote}
        onBack={toList}
        onChanged={again}
        onSent={() => {
          sent(opened.address);
          again();
        }}
      />
    );
  }

  const all = loaded?.ok ? [...loaded.channels, ...theirs] : [];
  const cut = !!strangers?.ok && strangers.cut;
  const shown = all.filter((c) => !c.hidden);
  const hidden = all.filter((c) => c.hidden);
  const paying = shown.filter((c) => c.role === 'payer');
  const paid = shown.filter((c) => c.role === 'receiver');
  // Under a card that says some may be missing, or are elsewhere, or over the line that not all was read, there are not
  // "none yet".
  const mayBeMore = hidden.length > 0 || (loaded?.ok && (loaded.unread.length > 0 || loaded.phoneNote !== null || cut));
  const cards = (views: ChannelView[]) => views.map((view) => <Card key={view.address} view={view} ticker={ticker} onOpen={() => setOpen(view.address)} />);

  return (
    <div className="app-frame screen-enter">
      <Header title="Payment channels" onBack={onBack} pill />
      <div className="app-content" data-testid="live-channels">
        <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '0 2px 12px' }}>
          A channel holds money for one person. You pay them from it a little at a time, and what you have not paid
          can come back to you after its lock ends.
        </p>
        {loaded === null && <p className="text-faint" style={{ fontSize: 12.5, margin: '0 2px' }}>Looking for your channels...</p>}
        {loaded && !loaded.ok && <Warning testId="live-channels-unavailable">{loaded.message}</Warning>}
        {loaded?.ok && (
          <>
            <div className="stack" style={{ marginBottom: 12 }}>
              <button type="button" className="list-row" onClick={() => setOpen('new')} data-testid="live-channels-open">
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
              <div className="section-label" style={{ marginTop: 0 }}>Your key</div>
              <p className="text-dim" style={{ fontSize: 12, lineHeight: 1.5, margin: '0 0 8px' }}>
                Give this to someone who wants to pay you through a channel.
              </p>
              <div className="mono" style={{ fontSize: 11, wordBreak: 'break-all', marginBottom: 10 }} data-testid="live-channels-key">
                {loaded.key}
              </div>
              <CopyButton value={loaded.key} label="Copy your key" text="Copy your key" size={14} testId="live-channels-key-copy" />
            </div>
            {loaded.phoneNote && <Warning testId="live-channels-phone-note">{loaded.phoneNote}</Warning>}
            <OldVersionCards unread={loaded.unread} kind={OLD} />
            {loaded.chainNote && <Warning testId="live-channels-chain-note">{loaded.chainNote}</Warning>}
            {(loaded.relayNote ?? (strangers?.ok && strangers.relayNote)) && (
              <Warning testId="live-channels-relay-note">{loaded.relayNote ?? (strangers?.ok && strangers.relayNote)}</Warning>
            )}
            {paying.length > 0 && <div className="section-label">Channels you pay into</div>}
            {cards(paying)}
            {paid.length > 0 && <div className="section-label">Channels that pay you</div>}
            {cards(paid)}
            {/* Under the cards: over them it would push them down, and up again, at each way back. */}
            {asking && (
              <p className="text-faint" style={{ fontSize: 11.5, margin: '0 2px 10px' }} data-testid="live-channels-asking">
                Checking the network for news of your channels...
              </p>
            )}
            {shown.length === 0 && !asking && (
              <div data-testid="live-channels-empty">
                <EmptyState
                  icon={<ArrowUpRight size={22} />}
                  title={mayBeMore ? 'No channels shown' : 'No channels yet'}
                  description="Open one to pay someone, or give your key to someone who will pay you."
                />
              </div>
            )}
            {cut && !asking && (
              <p className="text-dim" style={{ fontSize: 12, lineHeight: 1.5, margin: '10px 2px' }} data-testid="live-channels-cut">
                More messages were sent to this wallet than the relays give at once, so a channel from somebody this phone does
                not know yet may be missing. If you expect one, ask them to make a payment on it now, then look here again.
              </p>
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
                {showHidden && cards(hidden)}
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
