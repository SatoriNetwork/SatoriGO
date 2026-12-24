// One asset the wallet may change: what the chain says of it, and what can be
// done with it.

import { useEffect, useState } from 'react';
import { ChevronRight, Gem, ListTree, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import { Button } from '../../components/Button';
import { liveService } from '../../store/liveStore';
import { figure } from '../../services/chain/amounts';
import { EVRMORE_ISSUE } from '../../services/chain/assetIssue';
import type { AssetOnChain } from '../../services/chain/assetIssuePlan';
import { LiveChangeAsset } from './LiveChangeAsset';
import { LiveNav } from './LiveNav';
import { LiveNewAsset } from './LiveNewAsset';
import { changeableWords } from './assetRows';
import { RowsCard } from './channelParts';
import { evr } from './mintParts';
import { Header } from './pageParts';

/** A thing to do with the asset, and what it destroys by the chain's own figure. */
function Row({ icon: Icon, title, lead, burnSats, testId, onClick }: {
  icon: LucideIcon;
  title: string;
  lead?: string;
  burnSats: bigint;
  testId: string;
  onClick(): void;
}) {
  return (
    <button type="button" className="list-row" onClick={onClick} data-testid={testId}>
      <span className="row-icon">
        <Icon size={17} />
      </span>
      <span className="row-main">
        <span className="row-title">{title}</span>
        <span className="row-desc">{lead && `${lead} `}Destroys {evr(burnSats)}.</span>
      </span>
      <ChevronRight size={16} className="text-faint" />
    </button>
  );
}

export function LiveOwnedAsset({ name, forGroup, onBack, onDone }: {
  name: string;
  /** A shared wallet holds its token (LiveMintAsset). */
  forGroup?: boolean;
  onBack(): void;
  /** Leave the tool, after a change was sent. */
  onDone(): void;
}) {
  const [now, setNow] = useState<AssetOnChain | 'asking' | 'unanswered'>('asking');
  // Counted up to ask once more: at a tap, and on the way back from a change that was not sent.
  const [asks, setAsks] = useState(0);
  // The form that is open: a change, or a name made under this one by its mark.
  const [doing, setDoing] = useState<'change' | '/' | '#' | null>(null);

  useEffect(() => {
    let stale = false;
    setNow('asking');
    liveService()
      .assetOnChain(name)
      .then(
        // The wallet holds its token, so "no such asset" is no answer either.
        (found) => !stale && setNow(found ?? 'unanswered'),
        () => !stale && setNow('unanswered'),
      );
    return () => {
      stale = true;
    };
  }, [name, asks]);

  // A count read while a change waits for its block is never shown, and nothing is offered on it.
  const settled = typeof now !== 'string' && !now.pending ? now : null;
  const waiting = typeof now !== 'string' && now.pending === true;

  if (doing && settled) {
    const back = () => {
      setDoing(null);
      setAsks(asks + 1);
    };
    if (doing === 'change') {
      return <LiveChangeAsset name={name} now={settled} forGroup={forGroup} onBack={back} onDone={onDone} />;
    }
    return <LiveNewAsset under={{ name, mark: doing }} forGroup={forGroup} onBack={back} onDone={onDone} />;
  }

  return (
    <div className="app-frame screen-enter">
      <Header title={name} onBack={onBack} pill />
      <div className="app-content">
        {now === 'asking' && <p className="text-dim" style={{ fontSize: 12.5 }}>Looking it up...</p>}
        {(now === 'unanswered' || waiting) && (
          <div data-testid={waiting ? 'live-owned-waiting' : 'live-owned-unanswered'}>
            <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '0 2px 12px' }}>
              {waiting
                ? `A change to ${name} is not in a block yet. Wait about a minute, then check again.`
                : `${name} could not be looked up. Check your connection.`}
            </p>
            <Button block variant="secondary" onClick={() => setAsks(asks + 1)} data-testid="live-owned-again">
              Check again
            </Button>
          </div>
        )}
        {settled && (
          <>
            <div data-testid="live-owned-facts">
              <RowsCard
                rows={[
                  { id: 'now', name: 'How many there are', value: figure(settled.supplySats) },
                  { id: 'units', name: 'Decimal places', value: settled.units === 0 ? 'None: whole ones only' : `${settled.units}` },
                  { id: 'changeable', name: 'Can be changed', value: changeableWords(settled.reissuable) },
                ]}
              />
            </div>
            {!settled.reissuable && (
              <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '0 2px 12px' }} data-testid="live-owned-fixed">
                {name} is fixed for good: no more can ever be made, and nothing about it can change.
              </p>
            )}
            <div className="stack">
              {settled.reissuable && (
                <Row
                  icon={SlidersHorizontal}
                  title="Make more, or change it"
                  burnSats={EVRMORE_ISSUE.burn.reissue.sats}
                  testId="live-owned-change"
                  onClick={() => setDoing('change')}
                />
              )}
              <Row
                icon={ListTree}
                title="An asset under it"
                lead={`${name}/...`}
                burnSats={EVRMORE_ISSUE.burn.sub.sats}
                testId="live-owned-under"
                onClick={() => setDoing('/')}
              />
              <Row
                icon={Gem}
                title="A unique one"
                lead={`${name}#...`}
                burnSats={EVRMORE_ISSUE.burn.unique.sats}
                testId="live-owned-unique"
                onClick={() => setDoing('#')}
              />
            </div>
          </>
        )}
      </div>
      <LiveNav />
    </div>
  );
}
