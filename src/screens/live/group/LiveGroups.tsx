// The shared wallets (multisig, M of N) of the Evrmore wallet on screen: the person's own, those somebody added
// them to kept apart, the hidden ones, and what could not be asked or read. store/groupList.ts does all of that;
// this screen draws it. One of them (LiveGroup.tsx) and making one (LiveNewGroup.tsx) open inside this screen, so
// coming back asks nothing more. Nothing is asked of anyone before this screen is opened.

import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, RefreshCw, Users } from 'lucide-react';
import { Button } from '../../../components/Button';
import { CopyButton } from '../../../components/CopyButton';
import { EmptyState } from '../../../components/EmptyState';
import { useLiveStore } from '../../../store/liveStore';
import { useGroupList, type GroupRow } from '../../../store/groupList';
import type { ChainToolProps } from '../chainTools';
import { PULL_TRIGGER, usePullToRefresh } from '../usePullToRefresh';
import { Banner, Frame, OPEN } from '../safe/parts';
import { leftOutWords } from '../leftOut';
import { shortKey } from '../channelWords';
import { OldVersionCards, type OldKind } from '../oldVersion';
import { shortAccountAddress } from '../walletGroups';
import { groupsChain, holdsWords, KEY_IS_NO_SECRET, MONO, mustSignWords, nameOf } from './groups';
import { LiveGroup } from './LiveGroup';
import { LiveNewGroup } from './LiveNewGroup';

type View = { name: 'list' } | { name: 'new' } | { name: 'one'; address: string };

const UNTOUCHED = 'What a shared wallet holds is untouched by this.';
/** For when none of the old version's can be read. A member who has one tells the relays of it. Made new, it is the
 *  same only with the same keys, and the form puts this wallet's first one in: the old version's was often a later one. */
const WAY_BACK =
  'To have one here again, ask a member who has it in this app to open Shared wallets: it then shows here under "Somebody added you". One made new with the same keys and number has the same address only if your key in it is the one shown as "Your key".';

const NEVER_PAY_ROW = 'Never pay into it: money sent to it is stuck for good.';

const OLD: OldKind = {
  thing: 'shared wallet',
  untouched: UNTOUCHED,
  wayBack: WAY_BACK,
  whose: 'Switch to the wallet you made it with to see it.',
  testId: 'live-groups-magic',
};

export function LiveGroups({ onBack }: ChainToolProps) {
  // What tells that the wallet, or its network, is another one now.
  const walletId = useLiveStore((s) => s.activeWalletId);
  const address = useLiveStore((s) => s.address);
  const network = useLiveStore((s) => s.wallets.find((w) => w.id === s.activeWalletId)?.network);
  const chainId = groupsChain();
  const open = useGroupList((s) => s.open);
  const close = useGroupList((s) => s.close);
  const refresh = useGroupList((s) => s.refresh);
  const more = useGroupList((s) => s.more);
  const { loading, problem, myKey, rows, added, addedCount, hidden, relay, cut, magicUnread, magicFailed } = useGroupList();
  const [view, setView] = useState<View>({ name: 'list' });
  const [showHidden, setShowHidden] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const { pull, refreshing } = usePullToRefresh(rootRef, refresh, __NATIVE__ && view.name === 'list' && chainId !== null);

  useEffect(() => {
    setView({ name: 'list' });
    setShowHidden(false);
    if (chainId === null) return;
    void open();
    return close;
  }, [chainId, walletId, address, network, open, close]);

  if (chainId === null) {
    return (
      <Frame title="Shared wallets" onBack={onBack}>
        <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 0 }} data-testid="live-groups-unavailable">
          Shared wallets of this kind are for an Evrmore wallet, in the Satori app on Android.
        </p>
      </Frame>
    );
  }

  const list = () => setView({ name: 'list' });
  if (view.name === 'one') {
    const row = [...rows, ...added].find((r) => r.address === view.address);
    if (row) return <LiveGroup row={row} onBack={list} />;
  }
  if (view.name === 'new' && myKey) return <LiveNewGroup onBack={list} />;

  // Under a card that says the old version kept some, or beside the line that not all was read, there are not "none yet".
  const nothing = !cut && !rows.length && !added.length && !hidden.length && !magicUnread.length;

  return (
    <Frame
      title="Shared wallets"
      onBack={onBack}
      rootRef={rootRef}
      right={
        <button type="button" className="icon-btn" onClick={() => void refresh()} aria-label="Refresh" data-testid="live-groups-refresh" disabled={loading}>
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
      <div data-testid="live-groups">
        {problem && <Banner tone="danger" testId="live-groups-problem">{problem}</Banner>}
        {relay === 'unreachable' && (
          <Banner tone="warning" testId="live-groups-relay">
            News from others could not be checked just now, so this is only what this phone keeps. A shared wallet
            somebody made with you may be missing if you have not kept it.
            <span style={{ display: 'block', marginTop: 8 }}>
              <Button size="sm" variant="secondary" onClick={() => void refresh()} disabled={loading} data-testid="live-groups-relay-again">
                Ask again
              </Button>
            </span>
          </Banner>
        )}
        {magicFailed && (
          <Banner tone="warning" testId="live-groups-magic-failed">
            The phone could not be asked for what the old version kept. Shared wallets you made in the old version may be missing here. {UNTOUCHED}
          </Banner>
        )}
        <OldVersionCards unread={magicUnread} kind={OLD} />

        {!problem && (
          <>
            <p className="text-dim" style={{ fontSize: 12, marginTop: 0, marginBottom: 14, lineHeight: 1.5 }} data-testid="live-groups-about">
              A shared wallet is one that several people must sign to spend from. It is also called a multisig. These are on
              Evrmore.
            </p>

            {myKey && (
              <div className="card" style={{ marginBottom: 12 }} data-testid="live-groups-key">
                <div className="section-label" style={{ marginTop: 0 }}>Your key</div>
                <p className="text-dim" style={{ fontSize: 12, lineHeight: 1.5, margin: '0 0 8px' }}>
                  Give this to whoever makes a shared wallet with you. {KEY_IS_NO_SECRET}
                </p>
                <div className="mono" style={{ ...MONO, marginBottom: 10 }} data-testid="live-groups-my-key">{myKey}</div>
                <CopyButton value={myKey} label="Copy your key" text="Copy your key" size={14} testId="live-groups-copy-key" />
              </div>
            )}

            {!rows.length ? (
              <div data-testid="live-groups-empty">
                <EmptyState
                  icon={<Users size={20} />}
                  title={loading ? 'Looking…' : nothing ? 'No shared wallets yet' : 'None on your list'}
                  description={loading ? undefined : 'Make a new one, or give your key to whoever makes one with you.'}
                />
              </div>
            ) : (
              <div className="stack" data-testid="live-groups-mine">
                {rows.map((r) => (
                  <OwnRow key={r.address} row={r} loading={loading} onOpen={() => setView({ name: 'one', address: r.address })} />
                ))}
              </div>
            )}

            {cut && (
              <p className="text-dim" style={{ fontSize: 12, lineHeight: 1.5, margin: '10px 0 0' }} data-testid="live-groups-cut">
                More messages were sent to this wallet than can be read at once, so a new shared wallet may be missing. Make
                it here with the same keys and the same number that must sign, and it is the same one if your key in it is the
                one shown as &quot;Your key&quot;.
              </p>
            )}

            <div style={{ margin: '14px 0' }}>
              <Button block icon={<Plus size={14} />} onClick={() => setView({ name: 'new' })} disabled={!myKey} data-testid="live-groups-new">
                Make a new shared wallet
              </Button>
            </div>

            {added.length > 0 && (
              <div data-testid="live-groups-added">
                <div className="section-label">Somebody added you ({addedCount})</div>
                <p className="text-dim" style={{ fontSize: 12, marginTop: 0, marginBottom: 10, lineHeight: 1.5 }}>
                  {addedCount > 1 ? 'Each of these was' : 'This one was'} made with your key in it. That does not make{' '}
                  {addedCount > 1 ? 'them' : 'it'} yours: anyone who has your key can make one. Keep one only if you know who made it.
                </p>
                <div className="stack">
                  {added.map((r) => (
                    <AddedRow key={r.address} row={r} onOpen={() => setView({ name: 'one', address: r.address })} />
                  ))}
                </div>
                {addedCount > added.length && (
                  <Button block variant="secondary" onClick={() => void more()} style={{ marginTop: 9 }} data-testid="live-groups-more">
                    Show more ({addedCount - added.length} more)
                  </Button>
                )}
              </div>
            )}

            {hidden.length > 0 && (
              <div data-testid="live-groups-hidden" style={{ marginTop: 14 }}>
                <button
                  type="button"
                  className="list-row"
                  onClick={() => setShowHidden(!showHidden)}
                  aria-expanded={showHidden}
                  data-testid="live-groups-hidden-toggle"
                >
                  <span className="row-main">
                    <span className="row-title">Hidden ({hidden.length})</span>
                  </span>
                  {showHidden ? <ChevronDown size={16} className="text-faint" /> : <ChevronRight size={16} className="text-faint" />}
                </button>
                {showHidden && (
                  <div className="stack" style={{ marginTop: 9 }}>
                    {hidden.map((r) => (
                      <HiddenRow key={r.address} row={r} />
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Frame>
  );
}

// ---------------------------------------------------------------------------
// Rows. None shows an address: the only one to receive at is on a shared wallet's own page. One with no name is
// told from the next by the ends of its address.
// ---------------------------------------------------------------------------

function OwnRow({ row, loading, onOpen }: { row: GroupRow; loading: boolean; onOpen(): void }) {
  const title = nameOf(row);
  const leftOut = leftOutWords(row.balance?.leftOut.length ?? 0);
  return (
    <div className="token-row" data-testid="live-groups-row" style={{ alignItems: 'flex-start', gap: 8 }}>
      <button type="button" onClick={onOpen} data-testid="live-groups-open" aria-label={`Open ${title}`} style={OPEN}>
        <div className="token-name">{title}</div>
        <div className="token-sub">{mustSignWords(row.threshold, row.pubkeys.length)}</div>
        {row.unpayable ? (
          <div className="token-sub" style={{ color: 'var(--danger)' }} data-testid="live-groups-never-pay">
            {NEVER_PAY_ROW}
          </div>
        ) : (
          <div className="token-sub" data-testid="live-groups-holds">{holdsWords(row.balance, loading)}</div>
        )}
        {leftOut && (
          <div className="token-sub" style={{ color: 'var(--warning)' }} data-testid="live-groups-left-out">{leftOut}</div>
        )}
        {row.unpublished && <div className="token-sub" data-testid="live-groups-not-told">The other members do not see it yet.</div>}
      </button>
      <ChevronRight size={16} style={{ flexShrink: 0, marginTop: 5 }} aria-hidden />
    </div>
  );
}

/** One somebody added the person to: told by its keys, since it has no name and no address to show. */
function AddedRow({ row, onOpen }: { row: GroupRow; onOpen(): void }) {
  const keep = useGroupList((s) => s.keep);
  const others = row.pubkeys.filter((key) => !row.myKeys.includes(key));
  return (
    <div className="token-row" data-testid="live-groups-added-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
      <div>
        <div className="token-sub" style={{ color: 'var(--text)' }}>
          {mustSignWords(row.threshold, row.pubkeys.length)}: you and {others.length === 1 ? '1 other' : `${others.length} others`}
        </div>
        <div className="token-sub mono" style={{ overflowWrap: 'anywhere' }}>
          {others.slice(0, 3).map(shortKey).join(', ')}
          {others.length > 3 ? ` and ${others.length - 3} more` : ''}
        </div>
        {row.unpayable && (
          <div className="token-sub" style={{ color: 'var(--danger)' }}>{NEVER_PAY_ROW}</div>
        )}
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <Button size="sm" variant="secondary" onClick={onOpen} data-testid="live-groups-look">Look</Button>
        <Button size="sm" onClick={() => void keep(row.address)} data-testid="live-groups-keep">Keep on my list</Button>
      </div>
    </div>
  );
}

function HiddenRow({ row }: { row: GroupRow }) {
  const show = useGroupList((s) => s.show);
  return (
    <div className="token-row" data-testid="live-groups-hidden-row" style={{ alignItems: 'center', gap: 8 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="token-name">{row.mine ? nameOf(row) : `Not on your list ${shortAccountAddress(row.address)}`}</div>
        <div className="token-sub">{mustSignWords(row.threshold, row.pubkeys.length)}</div>
      </div>
      <Button size="sm" variant="secondary" onClick={() => void show(row.address)} data-testid="live-groups-show">Show again</Button>
    </div>
  );
}
