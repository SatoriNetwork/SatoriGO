// Creating an asset on Evrmore: the form, the review, and what came of it.
// Its rules are in mintAsset.ts and services/chain/assetIssuePlan.ts.

import { useEffect, useState } from 'react';
import { CheckCircle, ChevronRight, Plus } from 'lucide-react';
import { Button } from '../../components/Button';
import { TextField } from '../../components/TextField';
import { liveService } from '../../store/liveStore';
import { formatAmount, parseAmount } from '../../services/chain/amounts';
import { amountProblem, assetNameProblem, EVRMORE_ISSUE } from '../../services/chain/assetIssue';
import type { IssueRequest } from '../../services/chain/assetIssuePlan';
import { LiveNav } from './LiveNav';
import type { ChainToolProps } from './chainTools';
import { buildForReview, mintChain, type IssueOutcome, type Reviewed } from './mintAsset';
import {
  buildProblem, ChangeableRow, DecimalPlaces, evr, Header, IpfsField, ipfsProblem, IssueResult, IssueReview,
  ReviewCard, SumRow,
} from './mintParts';
import { normalizeAssetName } from '../../services/chain/assetName';

type Step = 'menu' | 'form' | 'review' | 'result';
type NameState = 'checking' | 'free' | 'taken' | 'unchecked';

/** How long typing rests before the name is asked of the network. */
const NAME_CHECK_MS = 400;

const NEW_ASSET_BURN = evr(EVRMORE_ISSUE.burn.root.sats);

/** The amount typed, in the chain's units; or what is wrong with it. */
function readAmount(text: string, units: number): { sats: bigint } | { problem: string } {
  // More digits after the point than the places chosen: the way out is the row under the field.
  const places = /^\d*\.(\d+)$/.exec(text.trim())?.[1].length ?? 0;
  if (places > units) {
    return {
      problem:
        units === 0 ? 'Enter a whole number, or add decimal places below.'
        : units === 8 ? 'An asset has at most 8 digits after the point.'
        : `Too many digits after the point: add decimal places below, or enter at most ${units}.`,
    };
  }
  try {
    const sats = parseAmount(text, units) * 10n ** BigInt(8 - units);
    const problem = amountProblem(sats, units);
    return problem ? { problem } : { sats };
  } catch (err) {
    return { problem: err instanceof Error ? err.message : 'Enter an amount.' };
  }
}

export function LiveMintAsset({ onBack }: ChainToolProps) {
  const chainId = mintChain();
  const [step, setStep] = useState<Step>('menu');

  const [name, setName] = useState('');
  const [nameState, setNameState] = useState<NameState>('unchecked');
  // Counted up to ask for the same name once more.
  const [nameAsks, setNameAsks] = useState(0);
  const [amountText, setAmountText] = useState('');
  const [units, setUnits] = useState(0);
  const [reissuable, setReissuable] = useState(true);
  const [ipfsText, setIpfsText] = useState('');
  const [building, setBuilding] = useState(false);
  const [formError, setFormError] = useState('');

  const [reviewed, setReviewed] = useState<Reviewed | null>(null);
  const [outcome, setOutcome] = useState<IssueOutcome | null>(null);

  const nameProblem = name === '' ? null : assetNameProblem(name, EVRMORE_ISSUE);
  const amount = amountText.trim() === '' ? null : readAmount(amountText, units);
  const ipfsTyped = ipfsText.trim();

  // Is the name free: asked once typing rests, and only of a name the chain allows.
  useEffect(() => {
    if (name === '' || nameProblem !== null) return;
    let stale = false;
    const timer = setTimeout(() => {
      liveService()
        .assetOnChain(name)
        .then(
          (found) => !stale && setNameState(found === null ? 'free' : 'taken'),
          () => !stale && setNameState('unchecked'),
        );
    }, NAME_CHECK_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [name, nameProblem, nameAsks]);

  const typeName = (text: string) => {
    const typed = normalizeAssetName(text);
    if (typed === name) return;
    setName(typed);
    setNameState('checking');
    setFormError('');
  };

  const checkNameAgain = () => {
    setNameState('checking');
    setNameAsks(nameAsks + 1);
  };

  // 'free' is only ever the answer for the name now in the field, and only a name the chain allows is asked for.
  const ready = nameState === 'free' && amount !== null && 'sats' in amount && ipfsProblem(ipfsText) === null;

  const handleReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || building) return;
    setFormError('');
    setBuilding(true);
    const request: IssueRequest = { type: 'new', name, amountSats: amount.sats, units, reissuable, ipfsText };
    try {
      setReviewed(await buildForReview(request));
      setStep('review');
    } catch (err) {
      setFormError(buildProblem(err));
    } finally {
      setBuilding(false);
    }
  };

  const backToForm = () => {
    if (outcome?.kind === 'not-made' && outcome.why === 'name-taken') setNameState('taken');
    setReviewed(null);
    setOutcome(null);
    setStep('form');
  };

  if (step === 'result' && outcome && reviewed) {
    const made = reviewed.plan.issue.name;
    return (
      <IssueResult
        title="Create an asset"
        outcome={outcome}
        made={
          <>
            <h3>{made} was made</h3>
            <p>It will show in your wallet in a moment.</p>
            <p data-testid="live-mint-wait-note">It cannot be sent until the next block is in, about a minute from now.</p>
          </>
        }
        notMade={`${made} was not made`}
        unknown={
          <>
            <p>
              The network did not answer, so {made} may or may not have been made, and the {evr(reviewed.plan.burnSats)}{' '}
              may or may not be gone.
            </p>
            <p>
              Do not make it again now. Look at your wallet in a few minutes: if {made} is there, it was made.
            </p>
          </>
        }
        onBack={onBack}
        onChangeIt={backToForm}
      />
    );
  }

  if (chainId === null) {
    return (
      <div className="app-frame screen-enter">
        <Header title="Create an asset" onBack={onBack} />
        <div className="app-content" data-testid="live-mint-unavailable">
          <p className="text-dim" style={{ fontSize: 12.5 }}>Assets can be created on Evrmore only.</p>
        </div>
        <LiveNav />
      </div>
    );
  }

  if (step === 'review' && reviewed) {
    const { issue, burnSats, feeSats } = reviewed.plan;
    return (
      <IssueReview
        reviewed={reviewed}
        warning={<>Making this asset destroys {evr(burnSats)} for good. It cannot be undone.</>}
        action="Create asset"
        onBack={backToForm}
        onSent={(sent) => {
          setOutcome(sent);
          setStep('result');
        }}
      >
        <ReviewCard burnSats={burnSats} feeSats={feeSats} after={<SumRow label="Arrives in">This wallet</SumRow>}>
          <SumRow label="You are making" testId="live-mint-review-name">{issue.name}</SumRow>
          {issue.type === 'new' && (
            <SumRow label="How many" testId="live-mint-review-amount">
              {formatAmount(issue.amountSats, 8, { grouping: true })}
            </SumRow>
          )}
          <SumRow label="Decimal places" testId="live-mint-review-units">
            {issue.units === 0 ? 'None: whole ones only' : issue.units}
          </SumRow>
          <SumRow label="Can be changed later" testId="live-mint-review-change">
            {issue.reissuable ? 'Yes: you can make more' : 'No: fixed for good'}
          </SumRow>
          {ipfsTyped !== '' && (
            <SumRow
              label="IPFS"
              testId="live-mint-review-ipfs"
              valueClass="sum-val mono"
              valueStyle={{ fontSize: 11, wordBreak: 'break-all' }}
            >
              {ipfsTyped}
            </SumRow>
          )}
        </ReviewCard>
      </IssueReview>
    );
  }

  if (step === 'form') {
    const nameHint =
      name === '' ? '3 to 30 characters: capital letters, numbers, dots and underscores'
      : nameState === 'checking' ? 'Checking the name...'
      : nameState === 'free' ? 'This name is free'
      : undefined;
    const nameError =
      nameProblem ??
      (name === '' ? undefined
      : nameState === 'taken' ? 'This name is already taken'
      : nameState === 'unchecked' ? 'The name could not be checked. Check your connection.'
      : undefined);
    return (
      <div className="app-frame screen-enter">
        <Header title="New asset" onBack={() => setStep('menu')} pill />
        <div className="app-content send-pinned">
          <form onSubmit={handleReview}>
            <div className="send-scroll">
              <TextField
                label="Name"
                placeholder="MY_ASSET"
                value={name}
                onChange={(e) => typeName(e.target.value)}
                autoCapitalize="characters"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                maxLength={30}
                testId="live-mint-name"
                error={nameError}
                hint={nameHint}
                suffixEl={
                  nameState === 'free' ? (
                    <CheckCircle size={16} style={{ color: 'var(--success)', flexShrink: 0 }} />
                  ) : nameState === 'unchecked' && name !== '' ? (
                    <button
                      type="button"
                      className="chip neutral"
                      style={{ cursor: 'pointer', flexShrink: 0 }}
                      onClick={checkNameAgain}
                      data-testid="live-mint-name-again"
                    >
                      Check again
                    </button>
                  ) : undefined
                }
              />
              <TextField
                label="How many"
                placeholder="1000"
                inputMode="decimal"
                autoComplete="off"
                value={amountText}
                onChange={(e) => {
                  setAmountText(e.target.value);
                  setFormError('');
                }}
                testId="live-mint-amount"
                error={amount && 'problem' in amount ? amount.problem : undefined}
              />
              <DecimalPlaces units={units} onChange={setUnits} />
              <ChangeableRow checked={reissuable} onChange={setReissuable} />
              <IpfsField
                value={ipfsText}
                onChange={(text) => {
                  setIpfsText(text);
                  setFormError('');
                }}
                hint="A file or note about the asset, kept with it"
              />
            </div>
            <div className="send-cta">
              {formError && (
                <div className="banner danger" data-testid="live-mint-form-error" style={{ marginBottom: 10 }}>
                  {formError}
                </div>
              )}
              <p className="text-faint" style={{ fontSize: 11.5, margin: '0 2px 8px' }}>
                Making it destroys {NEW_ASSET_BURN} for good, plus a small network fee.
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

  return (
    <div className="app-frame screen-enter">
      <Header title="Create an asset" onBack={onBack} pill />
      <div className="app-content" data-testid="live-mint-menu">
        <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '0 2px 12px' }}>
          An asset is a token of your own on Evrmore, under a name nobody else can use. Making one destroys EVR for
          good.
        </p>
        <div className="stack">
          <button type="button" className="list-row" onClick={() => setStep('form')} data-testid="live-mint-new">
            <span className="row-icon">
              <Plus size={17} />
            </span>
            <span className="row-main">
              <span className="row-title">New asset</span>
              <span className="row-desc">A name of your own, and how many to make. Destroys {NEW_ASSET_BURN}.</span>
            </span>
            <ChevronRight size={16} className="text-faint" />
          </button>
        </div>
      </div>
      <LiveNav />
    </div>
  );
}
