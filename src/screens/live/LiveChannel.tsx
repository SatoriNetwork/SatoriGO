// Payment channels: one channel's own page. What its card shows, then what can be done with it: pay
// and add money, send a payment again, claim, take back, hide. Each is offered only when the store says it can be.

import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import {
  claim,
  hideChannel,
  keepChannel,
  lookAtChannel,
  publishAgain,
  quoteClaim,
  quoteTakeBack,
  takeBack,
  type ChannelView,
  type ClaimDraft,
  type Done,
  type Failed,
  type Looked,
  type TakeBackDraft,
} from '../../store/channels';
import { useLiveStore } from '../../store/liveStore';
import { ANYONE_CAN, Figures, NOT_KEPT_YET, Outcome, Review, Warning, type ReviewRow } from './channelParts';
import { Header } from './pageParts';
import { UNCONFIRMED, amountWords, coinWords, isNothing, noMoreWords, shortWords } from './channelWords';
import { LiveChannelFund } from './LiveChannelFund';
import { LiveChannelPay } from './LiveChannelPay';
import { LiveNav } from './LiveNav';
import { useSuccessHaptic } from './useSuccessHaptic';

interface Props {
  view: ChannelView;
  ticker: string;
  holdsAssets: boolean;
  /** What the store says of the network and the relays, when either did not answer. */
  chainNote: string | null;
  relayNote: string | null;
  onBack(): void;
  /** Something was done on it: the list is read again. */
  onChanged(): void;
  /** One somebody opened to this wallet was kept. */
  onKept(): void;
  /** Something was sent on this channel, and what came of it has been read. */
  onSent(): void;
}

type Drawn = { act: 'claim'; draft: ClaimDraft } | { act: 'take-back'; draft: TakeBackDraft };

/** The open channel looked at again each time the wallet's own refresh ends (every 20 s while the app is on screen, and
 *  on the way back to it), so that money which arrives shows with no press. Nothing else tells an open page of a payment:
 *  a relay is asked and hangs up, and the check for notices runs outside the page. Only over the page itself (`onPage`):
 *  a form and a review stay as they were drawn. Null until a look has found something newer than `listed`, which the
 *  list read. */
function useLooks(listed: ChannelView, onPage: boolean): Looked | null {
  const refreshed = useLiveStore((s) => s.lastSyncAt);
  const seen = useRef(refreshed);
  const looking = useRef(false);
  const [found, setFound] = useState<{ over: ChannelView; look: Looked } | null>(null);
  useEffect(() => {
    if (!onPage || refreshed === seen.current || looking.current) return;
    seen.current = refreshed;
    looking.current = true;
    void lookAtChannel(listed.address).then((look) => {
      looking.current = false;
      if (look) setFound({ over: listed, look });
    });
  }, [refreshed, onPage, listed]);
  // Once the list has been read again, what it has is the newer.
  return found?.over === listed ? found.look : null;
}

export function LiveChannel({ view: listed, ticker, holdsAssets, chainNote, relayNote, onBack, onChanged, onKept, onSent }: Props) {
  const [step, setStep] = useState<'page' | 'pay' | 'add'>('page');
  /** Which button is waiting for its answer. */
  const [asking, setAsking] = useState<'claim' | 'take-back' | 'publish' | 'hide' | 'keep' | null>(null);
  const [problem, setProblem] = useState('');
  const [drawn, setDrawn] = useState<Drawn | null>(null);
  const [sent, setSent] = useState<{ txid: string } | null>(null);
  useSuccessHaptic(sent !== null);
  const look = useLooks(listed, step === 'page' && !drawn);
  const view = look?.view ?? listed;

  const words = (no: Failed) => (no.short ? shortWords(no.short, ticker, 'wallet') : no.message);

  /** One question to the store at a time; what it says no to is shown on the page. Where the answer is that the channel
   *  is no longer as its card has it, the list is read again. */
  const ask = async (what: NonNullable<typeof asking>, run: () => Promise<Failed | null>) => {
    if (asking) return;
    setAsking(what);
    setProblem('');
    try {
      const stopped = await run();
      if (stopped) {
        setProblem(words(stopped));
        if (stopped.changed) onChanged();
      }
    } finally {
      setAsking(null);
    }
  };

  const back = () => {
    setStep('page');
    setDrawn(null);
    setSent(null);
  };
  const done = () => {
    back();
    onSent();
  };

  if (step === 'pay') return <LiveChannelPay view={view} ticker={ticker} onBack={back} onChanged={onChanged} onDone={done} />;
  if (step === 'add') return <LiveChannelFund into={view} ticker={ticker} holdsAssets={holdsAssets} onBack={back} onDone={done} />;

  if (drawn) {
    const claims = drawn.act === 'claim';
    const title = claims ? 'Claim' : 'Take back';
    const arrives = amountWords(claims ? drawn.draft.paid : drawn.draft.arrives, ticker);
    if (sent) {
      return (
        <Outcome title={title} heading="It is on its way" testId={`live-channel-${drawn.act}-sent`} txid={sent.txid} onDone={done}>
          <p>{arrives} is going to this wallet. It counts once it is in a block, about a minute from now.</p>
        </Outcome>
      );
    }
    const fee = coinWords(drawn.draft.fee, ticker);
    const rows: ReviewRow[] = [
      { id: 'arrives', name: claims ? 'Arrives in this wallet' : 'Comes back to this wallet', value: arrives },
      { id: 'fee', name: 'Network fee', value: fee },
    ];
    // Where the channel holds no coin for it, the fee is the wallet's own to pay.
    if (drawn.draft.needsCoin > 0n) rows.push({ id: 'own', name: 'Of the fee, from this wallet', value: coinWords(drawn.draft.needsCoin, ticker) });
    // Of the payment that was drawn: it may have come after the page was.
    const warnings = drawn.act === 'claim'
      ? [drawn.draft.paidConfirmed ? null : UNCONFIRMED, drawn.draft.note, drawn.draft.unread]
      : [
          isNothing(view.paid) ? null : 'They have not claimed all you paid them. Taking the money back can take that back too.',
          drawn.draft.more ? 'There is more in this channel than one transaction can carry. Take back the rest after this one.' : null,
        ];
    return (
      <Review
        warning={warnings.filter(Boolean).join(' ') || null}
        rows={rows}
        agree={`I understand that ${arrives} comes to this wallet, and that the fee of ${fee} is not returned.`}
        notice={`${arrives} comes to this wallet. The fee of ${fee} is not returned.`}
        action={title}
        onBack={back}
        act={async () => {
          const answer: Done = drawn.act === 'claim' ? await claim(drawn.draft) : await takeBack(drawn.draft);
          if (answer.ok) {
            setSent({ txid: answer.txid });
            return null;
          }
          if (!answer.changed) return words(answer);
          // What was reviewed is no longer so: it is asked for again from the page.
          setDrawn(null);
          setProblem(answer.message);
          onChanged();
          return null;
        }}
      />
    );
  }

  const pays = view.role === 'payer';
  return (
    <div className="app-frame screen-enter">
      {/* The payment sent again is waited for, as any that is sent: its answer can be that more was already paid. */}
      <Header title={pays ? 'Channel you pay into' : 'Channel that pays you'} onBack={onBack} pill held={asking === 'publish'} />
      <div className="app-content" data-testid="live-channel">
        {/* A look that has found the channel since has had the chain's answer, and the relays' where it says so. */}
        {chainNote && !look && <Warning testId="live-channel-chain-note">{chainNote}</Warning>}
        {/* It is of payments made to this wallet: not a word for the one who pays. */}
        {relayNote && !pays && !look?.heard && <Warning testId="live-channel-relay-note">{relayNote}</Warning>}
        {view.noMore && <Warning testId="live-channel-no-more">{noMoreWords(view)}</Warning>}
        <div className="card solid" style={{ marginBottom: 14 }}>
          <Figures view={view} ticker={ticker} />
        </div>
        {view.unkept && (
          <p className="text-dim" style={{ fontSize: 12, lineHeight: 1.5, margin: '0 2px 14px' }} data-testid="live-channel-unkept">
            Somebody opened this channel to you. {ANYONE_CAN} {NOT_KEPT_YET}
          </p>
        )}
        {problem && (
          <div className="banner danger" style={{ marginBottom: 12 }} data-testid="live-channel-problem">
            {problem}
          </div>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          {view.unpublished && (
            <Button
              block
              loading={asking === 'publish'}
              onClick={() =>
                ask('publish', async () => {
                  const answer = await publishAgain(view.address);
                  if (answer.ok) onChanged();
                  return answer.ok ? null : answer;
                })
              }
              data-testid="live-channel-publish"
            >
              Send the payment again
            </Button>
          )}
          {view.canClaim && (
            <Button
              block
              loading={asking === 'claim'}
              onClick={() =>
                ask('claim', async () => {
                  const quoted = await quoteClaim(view.address);
                  if (!quoted.ok) return quoted;
                  setDrawn({ act: 'claim', draft: quoted.draft });
                  return null;
                })
              }
              data-testid="live-channel-claim"
            >
              Claim
            </Button>
          )}
          {view.unkept && (
            <Button
              block
              variant={view.canClaim ? 'secondary' : 'primary'}
              loading={asking === 'keep'}
              onClick={() =>
                ask('keep', async () => {
                  const answer = await keepChannel(view.address);
                  if (!answer.ok) return answer;
                  onKept();
                  return null;
                })
              }
              data-testid="live-channel-keep"
            >
              Keep on my list
            </Button>
          )}
          {/* Off while the page asks: the answer would come under their form, or close it. */}
          {pays && !view.noMore && !isNothing(view.left) && (
            <Button block variant={view.unpublished ? 'secondary' : 'primary'} disabled={asking !== null} onClick={() => setStep('pay')} data-testid="live-channel-pay">
              Pay
            </Button>
          )}
          {pays && !view.noMore && (
            <Button block variant="secondary" disabled={asking !== null} onClick={() => setStep('add')} data-testid="live-channel-add">
              Add money
            </Button>
          )}
          {view.canTakeBack && (
            <Button
              block
              variant="secondary"
              loading={asking === 'take-back'}
              onClick={() =>
                ask('take-back', async () => {
                  const quoted = await quoteTakeBack(view.address);
                  if (!quoted.ok) return quoted;
                  setDrawn({ act: 'take-back', draft: quoted.draft });
                  return null;
                })
              }
              data-testid="live-channel-take-back"
            >
              Take the money back
            </Button>
          )}
          <Button
            block
            variant="ghost"
            loading={asking === 'hide'}
            onClick={() =>
              ask('hide', async () => {
                const answer = await hideChannel(view.address, !view.hidden);
                if (!answer.ok) return answer;
                onChanged();
                onBack();
                return null;
              })
            }
            data-testid="live-channel-hide"
          >
            {view.hidden ? 'Show it in the list again' : 'Hide this channel'}
          </Button>
        </div>
        <p className="text-faint" style={{ fontSize: 11.5, lineHeight: 1.5, margin: '6px 2px 0', textAlign: 'center' }} data-testid="live-channel-hide-note">
          {view.hidden ? 'It is hidden, and still on this phone.' : 'Hidden, it stays on this phone, and new money in it shows it again.'}
          {/* Of a channel this wallet pays into there never is one. */}
          {!pays && !view.unkept && ' You get no notice of it while it is hidden.'}
        </p>
      </div>
      <LiveNav />
    </div>
  );
}
