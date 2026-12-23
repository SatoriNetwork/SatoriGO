// A new asset, under a name of its own or made under one the wallet holds (a sub
// asset, a unique one): the form, the review, and what came of it. Its rules are
// in mintAsset.ts and services/chain/assetIssuePlan.ts.

import { useEffect, useState } from 'react';
import { CheckCircle } from 'lucide-react';
import { Button } from '../../components/Button';
import { TextField } from '../../components/TextField';
import { liveService } from '../../store/liveStore';
import { formatAmount, readAmount, type ReadAmount } from '../../services/chain/amounts';
import { amountProblem, ASSET_SATS, assetNameProblem, EVRMORE_ISSUE, type IssueKind } from '../../services/chain/assetIssue';
import type { IssueRequest } from '../../services/chain/assetIssuePlan';
import { normalizeAssetName } from '../../services/chain/assetName';
import { useAssetDraft } from './group/useAssetDraft';
import { LiveNav } from './LiveNav';
import { buildForReview, mintChain, type IssueOutcome, type Reviewed } from './mintAsset';
import {
  buildProblem, ChangeableRow, DecimalPlaces, evr, IpfsField, ipfsProblem, IssueResult, IssueReview,
  ReviewCard, SumRow,
} from './mintParts';
import { Header } from './pageParts';

type NameState = 'checking' | 'free' | 'taken' | 'unchecked';

/** How long typing rests before the name is asked of the network. */
const NAME_CHECK_MS = 400;

export const NEW_ASSET_BURN = evr(EVRMORE_ISSUE.burn.root.sats);

/** The amount typed, in the chain's units; or what is wrong with it. */
function mintAmount(text: string, units: number): ReadAmount {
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
  const read = readAmount(text, units);
  if (read.problem !== undefined) return read;
  const sats = read.sats * 10n ** BigInt(8 - units);
  const problem = amountProblem(sats, units);
  return problem ? { problem } : { sats };
}

/** The chain on screen is one no asset can be made on. */
export function MintUnavailable({ onBack }: { onBack(): void }) {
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

export function LiveNewAsset({ under, forGroup, onBack, onDone }: {
  /** The asset this one is made under, and by which mark. None for a name of its own. */
  under?: { name: string; mark: '/' | '#' };
  /** A shared wallet makes it (LiveMintAsset). */
  forGroup?: boolean;
  /** Back to where the form was opened from. */
  onBack(): void;
  /** Leave the tool. */
  onDone(): void;
}) {
  const kind: IssueKind = !under ? 'root' : under.mark === '/' ? 'sub' : 'unique';
  // There is exactly one of a unique asset, whole, for good: nothing of that is asked.
  const unique = kind === 'unique';
  const prefix = under ? under.name + under.mark : '';
  const burn = evr(EVRMORE_ISSUE.burn[kind].sats);

  // What is typed: the whole name, or what comes after the mark.
  const [typed, setTyped] = useState('');
  const name = typed === '' ? '' : prefix + typed;
  const [nameState, setNameState] = useState<NameState>('unchecked');
  // Counted up to ask for the same name once more.
  const [nameAsks, setNameAsks] = useState(0);
  const [amountText, setAmountText] = useState('');
  const [units, setUnits] = useState(0);
  const [reissuable, setReissuable] = useState(!unique);
  const [ipfsText, setIpfsText] = useState('');
  const [building, setBuilding] = useState(false);
  const [formError, setFormError] = useState('');

  const [reviewed, setReviewed] = useState<Reviewed | null>(null);
  const [outcome, setOutcome] = useState<IssueOutcome | null>(null);
  const shared = useAssetDraft('Create an asset', onDone, setFormError);

  // What is before a mark comes from the asset's own page, with its own price said, never from the typing.
  const nameProblem =
    name === '' ? null
    : !unique && /[/#]/.test(typed) ? 'Use only capital letters, numbers, dots and underscores.'
    : assetNameProblem(name, EVRMORE_ISSUE);
  const amount = unique ? { sats: ASSET_SATS } : amountText.trim() === '' ? null : mintAmount(amountText, units);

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
    const next = normalizeAssetName(prefix + text).slice(prefix.length);
    if (next === typed) return;
    setTyped(next);
    setNameState('checking');
    setFormError('');
  };

  const checkNameAgain = () => {
    setNameState('checking');
    setNameAsks(nameAsks + 1);
  };

  // 'free' is only ever the answer for the name now in the field, and only a name the chain allows is asked for.
  const ready = nameState === 'free' && amount !== null && amount.sats !== undefined && ipfsProblem(ipfsText) === null;

  const handleReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || building) return;
    setFormError('');
    setBuilding(true);
    const request: IssueRequest = { type: 'new', name, amountSats: amount.sats, units, reissuable, ipfsText };
    try {
      if (forGroup) {
        const made = await shared.ask(request);
        // "This name is free" does not stay beside a refusal that says otherwise.
        if (!made.ok && made.ofName) checkNameAgain();
      } else setReviewed(await buildForReview(request));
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
  };

  if (outcome && reviewed) {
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
        onBack={onDone}
        onChangeIt={backToForm}
      />
    );
  }

  if (mintChain() === null) return <MintUnavailable onBack={onDone} />;
  if (shared.screen) return shared.screen;

  if (reviewed) {
    const { issue, burnSats, feeSats } = reviewed.plan;
    return (
      <IssueReview
        reviewed={reviewed}
        warning={<>Making this asset destroys {evr(burnSats)} for good. It cannot be undone.</>}
        action="Create asset"
        onBack={backToForm}
        onSent={setOutcome}
      >
        <ReviewCard burnSats={burnSats} feeSats={feeSats} after={<SumRow label="Arrives in">This wallet</SumRow>}>
          <SumRow label="You are making" testId="live-mint-review-name">{issue.name}</SumRow>
          {issue.type === 'new' && (
            <SumRow label="How many" testId="live-mint-review-amount">
              {unique ? 'Exactly one, for good' : formatAmount(issue.amountSats, 8, { grouping: true })}
            </SumRow>
          )}
          {!unique && (
            <>
              <SumRow label="Decimal places" testId="live-mint-review-units">
                {issue.units === 0 ? 'None: whole ones only' : issue.units}
              </SumRow>
              <SumRow label="Can be changed later" testId="live-mint-review-change">
                {issue.reissuable ? 'Yes: you can make more' : 'No: fixed for good'}
              </SumRow>
            </>
          )}
          {reviewed.ipfsText !== '' && (
            <SumRow
              label="IPFS"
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

  const nameHint =
    name === '' ? (
        !under ? '3 to 30 characters: capital letters, numbers, dots and underscores.'
        : unique ? `At most 31 characters with ${prefix}. Small and capital letters stay as you type them.`
        : `At most 30 characters with ${prefix}: capital letters, numbers, dots and underscores.`
      )
    : nameState === 'checking' ? 'Checking the name...'
    : nameState === 'free' ? 'This name is free.'
    : undefined;
  const nameError =
    nameProblem ??
    (name === '' ? undefined
    : nameState === 'taken' ? 'This name is already taken.'
    : nameState === 'unchecked' ? 'The name could not be checked. Check your connection.'
    : undefined);
  return (
    <div className="app-frame screen-enter">
      <Header title={!under ? 'New asset' : unique ? 'A unique one' : 'An asset under it'} onBack={onBack} pill />
      <div className="app-content send-pinned">
        <form onSubmit={handleReview}>
          <div className="send-scroll">
            <TextField
              label="Name"
              placeholder={!under ? 'MY_ASSET' : unique ? 'Card1' : 'SUB'}
              prefixEl={prefix && <span className="text-dim mono" style={{ fontSize: 12.5, whiteSpace: 'nowrap' }}>{prefix}</span>}
              value={typed}
              onChange={(e) => typeName(e.target.value)}
              autoCapitalize={unique ? 'off' : 'characters'}
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              maxLength={under ? 31 : 30}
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
            {unique ? (
              <p className="text-dim" style={{ fontSize: 12.5, lineHeight: 1.5, margin: '12px 2px' }} data-testid="live-mint-unique-note">
                There is exactly one, whole, for good: no more of it can ever be made.
              </p>
            ) : (
              <>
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
                  error={amount?.problem}
                />
                <DecimalPlaces units={units} onChange={setUnits} />
                <ChangeableRow checked={reissuable} onChange={setReissuable} />
              </>
            )}
            <IpfsField
              value={ipfsText}
              onChange={(text) => {
                setIpfsText(text);
                setFormError('');
              }}
              hint="A file or note about the asset, kept with it."
            />
          </div>
          <div className="send-cta">
            {formError && (
              <div className="banner danger" data-testid="live-mint-form-error" style={{ marginBottom: 10 }}>
                {formError}
              </div>
            )}
            <p className="text-faint" style={{ fontSize: 11.5, margin: '0 2px 8px' }}>
              Making it destroys {burn} for good, plus a small network fee.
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
