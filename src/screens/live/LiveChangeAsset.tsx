// Making more of an asset, or changing the rest of it: the form, the review, and
// what came of it. The rules are services/chain/assetIssuePlan.ts's.

import { useState } from 'react';
import { Button } from '../../components/Button';
import { TextField } from '../../components/TextField';
import { formatAmount, readAmount } from '../../services/chain/amounts';
import { EVRMORE_ISSUE, MAX_ASSET_SATS } from '../../services/chain/assetIssue';
import { changesNothing, type AssetOnChain, type IssueRequest } from '../../services/chain/assetIssuePlan';
import { useAssetDraft } from './group/useAssetDraft';
import { LiveNav } from './LiveNav';
import { buildForReview, type IssueOutcome, type Reviewed } from './mintAsset';
import {
  buildProblem, ChangeableRow, DecimalPlaces, evr, IpfsField, ipfsProblem, IssueResult, IssueReview,
  ReviewCard, SumRow,
} from './mintParts';
import { Header } from './pageParts';

const count = (sats: bigint) => formatAmount(sats, 8, { grouping: true });
const places = (units: number) => `${units} decimal place${units === 1 ? '' : 's'}`;

/** How many more, in the chain's units (none typed is none); or what is wrong with it, in words. */
function readMore(text: string, name: string, now: AssetOnChain, units: number): { sats: bigint } | { problem: string } {
  const typed = text.trim();
  if (typed === '' || /^(0+\.?0*|\.0+)$/.test(typed)) return { sats: 0n };
  // What is made now is counted in the places of today, not the ones asked for.
  if ((/^\d*\.(\d+)$/.exec(typed)?.[1].length ?? 0) > now.units) {
    const fit =
      now.units === 0
        ? 'enter a whole number'
        : `enter at most ${now.units} digit${now.units === 1 ? '' : 's'} after the point`;
    return {
      problem:
        units > now.units
          ? `What is made now must fit the decimal places ${name} has today: ${fit}. New places count from the next time.`
          : `${name} has ${now.units === 0 ? 'no decimal places' : places(now.units)} today: ${fit}.`,
    };
  }
  const read = readAmount(typed, now.units);
  if (read.problem !== undefined) return read;
  const sats = read.sats * 10n ** BigInt(8 - now.units);
  if (now.supplySats + sats > MAX_ASSET_SATS) {
    return {
      problem: `There can be ${count(MAX_ASSET_SATS)} in all: at most ${count(MAX_ASSET_SATS - now.supplySats)} more can be made.`,
    };
  }
  return { sats };
}

export function LiveChangeAsset({ name, now, forGroup, onBack, onDone }: {
  name: string;
  /** What the chain said of it when its page was opened. */
  now: AssetOnChain;
  /** A shared wallet changes it (LiveMintAsset). */
  forGroup?: boolean;
  onBack(): void;
  onDone(): void;
}) {
  const [moreText, setMoreText] = useState('');
  const [units, setUnits] = useState(now.units);
  const [reissuable, setReissuable] = useState(true);
  const [ipfsText, setIpfsText] = useState('');
  const [building, setBuilding] = useState(false);
  const [formError, setFormError] = useState('');
  const [reviewed, setReviewed] = useState<Reviewed | null>(null);
  const [outcome, setOutcome] = useState<IssueOutcome | null>(null);
  const shared = useAssetDraft(name, onDone, setFormError);

  const more = readMore(moreText, name, now, units);
  const request: IssueRequest | null =
    'sats' in more ? { type: 'reissue', name, amountSats: more.sats, units, reissuable, ipfsText } : null;
  // 100 EVR for nothing is not offered: the plan refuses it by the same rule.
  const unchanged = request !== null && changesNothing(request, now);
  const ready = request !== null && !unchanged && ipfsProblem(ipfsText) === null;

  const set = <T,>(setter: (value: T) => void) => (value: T) => {
    setter(value);
    setFormError('');
  };

  const handleReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || building) return;
    setFormError('');
    setBuilding(true);
    try {
      if (forGroup) await shared.ask(request);
      else setReviewed(await buildForReview(request));
    } catch (err) {
      setFormError(buildProblem(err, name));
    } finally {
      setBuilding(false);
    }
  };

  const backToForm = () => {
    setReviewed(null);
    setOutcome(null);
  };

  if (shared.screen) return shared.screen;

  const issue = reviewed?.plan.issue;
  if (reviewed && issue?.type === 'reissue') {
    const { burnSats, feeSats } = reviewed.plan;
    const after = count(issue.supplySats + issue.addSats);
    if (outcome) {
      return (
        <IssueResult
          title={name}
          outcome={outcome}
          made={
            <>
              <h3>{name} was changed</h3>
              <p>It will show in your wallet in a moment.</p>
              <p data-testid="live-mint-wait-note">
                {issue.reissuable
                  ? 'It can be changed again once the next block is in, about a minute from now.'
                  : 'It is now fixed for good.'}
              </p>
            </>
          }
          notMade={`${name} was not changed`}
          unknown={
            <>
              <p>
                The network did not answer, so {name} may or may not have been changed, and the {evr(burnSats)} may or
                may not be gone.
              </p>
              <p>
                Do not do it again now.{' '}
                {issue.addSats > 0n
                  ? `Open it here again in a few minutes. If it went through, there will be ${after} ${name}. Done twice, it destroys ${evr(burnSats)} twice and makes twice as many.`
                  : !issue.reissuable
                    ? `Open it here again in a few minutes. If it went through, ${name} will say it is fixed for good.`
                    : issue.units !== issue.oldUnits
                      ? `Open it here again in a few minutes. If it went through, ${name} will have ${places(issue.units)}.`
                      : 'Wait a few minutes before you try anything with it again.'}
              </p>
            </>
          }
          onBack={onDone}
          onChangeIt={backToForm}
        />
      );
    }
    return (
      <IssueReview
        reviewed={reviewed}
        warning={<>This change destroys {evr(burnSats)} for good. It cannot be undone.</>}
        action="Change asset"
        onBack={backToForm}
        onSent={setOutcome}
      >
        {!issue.reissuable && (
          <div className="banner warning" style={{ marginBottom: 14 }} data-testid="live-change-review-locks">
            After this nobody can ever make more of {name}, or change it.
          </div>
        )}
        <ReviewCard
          burnSats={burnSats}
          feeSats={feeSats}
          after={issue.addSats > 0n && <SumRow label="Arrives in">This wallet</SumRow>}
        >
          <SumRow label="You are changing" testId="live-change-review-name">{issue.name}</SumRow>
          <SumRow label="There are now" testId="live-change-review-now">{count(issue.supplySats)}</SumRow>
          <SumRow label="How many more" testId="live-change-review-more">
            {issue.addSats === 0n ? 'None' : count(issue.addSats)}
          </SumRow>
          <SumRow label="After this" testId="live-change-review-after">{after}</SumRow>
          <SumRow label="Decimal places" testId="live-mint-review-units">
            {issue.units === issue.oldUnits
              ? issue.units || 'None'
              : `${issue.units} (was ${issue.oldUnits || 'none'})`}
          </SumRow>
          <SumRow label="Can be changed later" testId="live-mint-review-change">
            {issue.reissuable ? 'Yes' : 'No (was yes)'}
          </SumRow>
          {reviewed.ipfsText !== '' && (
            <SumRow
              label="New IPFS"
              testId="live-mint-review-ipfs"
              valueClass="sum-val mono"
              valueStyle={{ fontSize: 11, wordBreak: 'break-all' }}
            >
              {reviewed.ipfsText}
            </SumRow>
          )}
        </ReviewCard>
      </IssueReview>
    );
  }

  return (
    <div className="app-frame screen-enter">
      <Header title={`Change ${name}`} onBack={onBack} pill />
      <div className="app-content send-pinned">
        <form onSubmit={handleReview}>
          <div className="send-scroll">
            <TextField
              label="How many more"
              placeholder="0"
              inputMode="decimal"
              autoComplete="off"
              value={moreText}
              onChange={(e) => set(setMoreText)(e.target.value)}
              testId="live-mint-amount"
              error={'problem' in more ? more.problem : undefined}
              hint={`There are ${count(now.supplySats)} now.`}
            />
            <DecimalPlaces units={units} least={now.units} onChange={set(setUnits)} />
            <ChangeableRow checked={reissuable} onChange={set(setReissuable)} />
            <IpfsField value={ipfsText} onChange={set(setIpfsText)} hint="Leave empty to keep what it has now." />
          </div>
          <div className="send-cta">
            {formError && (
              <div className="banner danger" data-testid="live-mint-form-error" style={{ marginBottom: 10 }}>
                {formError}
              </div>
            )}
            <p className="text-faint" style={{ fontSize: 11.5, margin: '0 2px 8px' }}>
              A change destroys {evr(EVRMORE_ISSUE.burn.reissue.sats)} for good, plus a small network fee.
              {unchanged && ' Nothing is changed yet.'}
            </p>
            <Button type="submit" block loading={building} disabled={!ready} data-testid="live-mint-review-open">
              Review
            </Button>
          </div>
        </form>
      </div>
      <LiveNav />
    </div>
  );
}
