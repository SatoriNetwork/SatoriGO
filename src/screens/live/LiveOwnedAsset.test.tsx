/**
 * @vitest-environment jsdom
 *
 * Changing an asset destroys 100 EVR for good each time, so each rule of its
 * page and form has a test here: what is offered, when Review opens, what the
 * review says, what a send needs, and what is told of it afterwards.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, configure, act } from '@testing-library/react';

vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
  parseCoinexTicker: () => undefined,
}));

import { phoneLanguage } from '../../test/phoneLanguage';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { ASSET_SATS, EVRMORE_ISSUE, ipfsBytes, issueKindOf, IssueProblemError } from '../../services/chain/assetIssue';
import {
  AssetLockedError, NoOwnerTokenError, NothingToChangeError, type AssetOnChain, type IssuePlan, type IssueRequest,
  NotInABlockError,
} from '../../services/chain/assetIssuePlan';
import { base58 } from '@scure/base';
import type { BuiltTx } from '../../services/chain/txBuilder';
import { NavProvider } from './LiveNav';
import { pressEveryBack, unanswered } from '../../test/pressBack';

// The password check is slow by design: give it, and what follows it, time.
configure({ asyncUtilTimeout: 8000 });
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

class NoNetWebSocket {
  static readonly OPEN = 1;
  constructor() {
    throw new Error('no network in unit tests');
  }
}

const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PW = 'correct horse battery staple';
const TXID = 'ab'.repeat(32);
const RAW = 'beef';
const FEE = 412_000n;
const IPFS = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
const OTHER_IPFS = 'QmT5NvUtoM5nWFfrQdVrFtvGfKFmG7AHE8P34isapyhCxX';
const refusal = (reason: string) =>
  new Error(`Electrum error: the transaction was rejected by network rules.\n\n${reason}\n[${RAW}] (code 1)`);
const NAV = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };

let storeMod: typeof import('../../store/liveStore');
let LiveOwnedAsset: typeof import('./LiveOwnedAsset')['LiveOwnedAsset'];
const state = () => storeMod.useLiveStore.getState();
const svc = () => storeMod.liveService();

let onChain: MockInstance<(name: string) => Promise<AssetOnChain | null>>;
let buildIssue: MockInstance<(request: IssueRequest) => Promise<IssuePlan>>;
let broadcast: MockInstance<(rawHex: string) => Promise<string>>;
const onBack = vi.fn();
const onDone = vi.fn();

const facts = (over: Partial<AssetOnChain> = {}): AssetOnChain => ({
  units: 2, reissuable: true, supplySats: 1000n * ASSET_SATS, ...over,
});
let today: AssetOnChain;
let taken: string[];

/** A plan as planIssue makes it of `request`, on what the chain says today. */
function planFor(request: IssueRequest, burnSats?: bigint): IssuePlan {
  const ipfs = request.ipfsText.trim() === '' ? undefined : ipfsBytes(request.ipfsText.trim())!;
  const { type, name, amountSats, units, reissuable } = request;
  const asked = { name, units, reissuable, ...(ipfs ? { ipfs } : {}) };
  return {
    built: { rawHex: RAW, txid: TXID, feeSats: FEE } as BuiltTx,
    issue:
      type === 'new'
        ? { type, amountSats, ...asked }
        : { type, addSats: amountSats, oldUnits: today.units, supplySats: today.supplySats, ...asked },
    burnSats: burnSats ?? EVRMORE_ISSUE.burn[type === 'new' ? issueKindOf(name) : 'reissue'].sats,
    feeSats: FEE,
    to: 'own',
  };
}

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  LiveOwnedAsset = (await import('./LiveOwnedAsset')).LiveOwnedAsset;
});

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
  await state().init();
  await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', 'mainnet');
  state().setRequirePasswordToSend(true);
  onBack.mockClear();
  onDone.mockClear();
  today = facts();
  taken = [];
  // ABC is the asset the wallet holds; any other name is free unless a test takes it.
  onChain = vi.spyOn(svc(), 'assetOnChain').mockImplementation(async (name) => (name === 'ABC' || taken.includes(name) ? today : null));
  buildIssue = vi.spyOn(svc(), 'buildIssue').mockImplementation(async (request) => planFor(request));
  broadcast = vi.spyOn(svc(), 'broadcast').mockResolvedValue(TXID);
  vi.spyOn(svc(), 'forgetAssetMeta');
  vi.spyOn(state(), 'refresh').mockResolvedValue(undefined as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  state().stopAutoRefresh();
  cleanup();
});

const byId = (id: string) => screen.getByTestId(id);
const type = (testId: string, value: string) => fireEvent.change(byId(testId), { target: { value } });
const tap = (testId: string) => fireEvent.click(byId(testId));
const reviewButton = () => byId('live-mint-review-open') as HTMLButtonElement;
const sendButton = () => byId('live-mint-send') as HTMLButtonElement;
/** Every line of the review's card, as it reads. */
const cardLines = () =>
  [...screen.getByTestId('live-mint-review').querySelectorAll('.sum-row')].map((r) => `${r.children[0].textContent}: ${r.children[1].textContent}`);
const said = (testId: string) => byId(testId).textContent;

function open(name = 'ABC') {
  render(
    <NavProvider value={NAV}>
      <LiveOwnedAsset name={name} onBack={onBack} onDone={onDone} />
    </NavProvider>,
  );
}

async function openForm() {
  open();
  fireEvent.click(await screen.findByTestId('live-owned-change'));
}

async function openReview(change: () => void = () => type('live-mint-amount', '500')) {
  await openForm();
  change();
  fireEvent.click(reviewButton());
  await screen.findByTestId('live-mint-review');
}

function confirmAndSend(before: () => void = () => {}) {
  tap('live-mint-tick');
  type('live-mint-password', PW);
  before();
  fireEvent.click(sendButton());
}

async function sendAs(change?: () => void) {
  await openReview(change);
  confirmAndSend();
  return (await screen.findByTestId(/^live-mint-result-/)).textContent!;
}

describe('the page of an asset', () => {
  it('asks the chain once and says how many there are, the decimal places and whether it can change', async () => {
    today = facts({ supplySats: 2_099_999_999_999_999_999n, units: 8 });
    open();
    expect((await screen.findByTestId('live-owned-facts')).textContent).toBe(
      'How many there are20,999,999,999.99999999Decimal places8Can be changedYes: more can be made',
    );
    expect(onChain.mock.calls).toEqual([['ABC']]);
    expect(screen.getByRole('heading').textContent).toBe('ABC');
  });

  it('offers making more or changing it, with what that destroys by the chain\'s own figure', async () => {
    open();
    const row = await screen.findByTestId('live-owned-change');
    expect(row.textContent).toContain('Make more, or change it');
    expect(row.textContent).toContain(`Destroys ${EVRMORE_ISSUE.burn.reissue.sats / ASSET_SATS} EVR.`);
  });

  it('offers no change of a locked one, and says it is fixed for good', async () => {
    today = facts({ reissuable: false, units: 0 });
    open();
    expect((await screen.findByTestId('live-owned-fixed')).textContent).toBe(
      'ABC is fixed for good: no more can ever be made, and nothing about it can change.',
    );
    expect(screen.queryByTestId('live-owned-change')).toBeNull();
    expect(said('live-owned-facts')).toContain('Decimal placesNone: whole ones only');
    expect(said('live-owned-facts')).toContain('Can be changedNo: fixed for good');
  });

  it.each([
    ['no answer', () => onChain.mockRejectedValueOnce(new Error('offline'))],
    ['an answer that it is not there', () => onChain.mockResolvedValueOnce(null)],
  ])('says so on %s, offers nothing else, and asks again at a tap', async (_, fail) => {
    fail();
    open();
    expect((await screen.findByTestId('live-owned-unanswered')).textContent).toContain(
      'ABC could not be looked up. Check your connection.',
    );
    expect(screen.queryByTestId('live-owned-change')).toBeNull();
    tap('live-owned-again');
    await screen.findByTestId('live-owned-change');
    expect(onChain).toHaveBeenCalledTimes(2);
  });

  it('goes back where it came from', async () => {
    open();
    await screen.findByTestId('live-owned-change');
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});

describe('an asset the chain has not settled', () => {
  it('says a change is not in a block yet, shows no count, offers nothing, and asks again at a tap', async () => {
    today = facts({ pending: true });
    open();
    const waiting = await screen.findByTestId('live-owned-waiting');
    expect(waiting.textContent).toContain('A change to ABC is not in a block yet.');
    expect(screen.queryByTestId('live-owned-facts')).toBeNull();
    expect(screen.queryByTestId('live-owned-change')).toBeNull();
    expect(screen.queryByTestId('live-owned-under')).toBeNull();
    expect(screen.queryByTestId('live-owned-unique')).toBeNull();
    today = facts();
    tap('live-owned-again');
    await waitFor(() => expect(said('live-owned-facts')).toContain('1,000'));
    expect(screen.queryByTestId('live-owned-waiting')).toBeNull();
    expect(onChain).toHaveBeenCalledTimes(2);
  });

  it('is not reviewed when a change to it came in since its page was opened', async () => {
    buildIssue.mockRejectedValue(new NotInABlockError('ABC'));
    await openForm();
    type('live-mint-amount', '5');
    fireEvent.click(reviewButton());
    expect((await screen.findByTestId('live-mint-form-error')).textContent).toBe(
      'A change to ABC is not in a block yet. Nothing was changed. Wait about a minute, then press Review again.',
    );
  });
});

describe('a review that answers late', () => {
  it('opens nothing once the form was left', async () => {
    const built = unanswered<IssuePlan>();
    buildIssue.mockReturnValue(built.answer);
    await openForm();
    type('live-mint-amount', '5');
    fireEvent.click(reviewButton());
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByTestId('live-owned-change');
    await act(async () => built.sent(planFor({ type: 'reissue', name: 'ABC', amountSats: 500_000_000n, units: 2, reissuable: true, ipfsText: '' })));
    expect(screen.queryByTestId('live-mint-review')).toBeNull();
    expect(screen.getByTestId('live-owned-change')).toBeTruthy();
  });

  it('shows the IPFS text it was built with, not what the field holds by then', async () => {
    const built = unanswered<IssuePlan>();
    buildIssue.mockReturnValue(built.answer);
    await openForm();
    type('live-mint-ipfs', IPFS);
    fireEvent.click(reviewButton());
    await waitFor(() => expect(buildIssue).toHaveBeenCalled());
    type('live-mint-ipfs', OTHER_IPFS);
    await act(async () => built.sent(planFor(buildIssue.mock.calls[0][0] as IssueRequest)));
    expect(said('live-mint-review-ipfs')).toContain(IPFS);
  });
});

describe('the form of a change', () => {
  it.each(['', '0', '0.00', ' 0 '])('keeps Review off while nothing changes (how many more: "%s")', async (more) => {
    await openForm();
    type('live-mint-amount', more);
    expect(reviewButton().disabled).toBe(true);
    expect(screen.getByText(/Nothing is changed yet/)).toBeTruthy();
    expect(buildIssue).not.toHaveBeenCalled();
  });

  it.each([
    ['more of it', () => type('live-mint-amount', '0.01')],
    ['more decimal places', () => tap('live-mint-units-more')],
    ['fixing it for good', () => tap('live-mint-reissuable')],
    ['a new IPFS text', () => type('live-mint-ipfs', IPFS)],
  ])('opens Review on %s alone', async (_, change) => {
    await openForm();
    change();
    expect(reviewButton().disabled).toBe(false);
    expect(screen.queryByText(/Nothing is changed yet/)).toBeNull();
  });

  it('keeps Review off when the IPFS text typed is the one it has', async () => {
    today = facts({ ipfs: base58.encode(ipfsBytes(IPFS)!) });
    await openForm();
    type('live-mint-ipfs', IPFS);
    expect(reviewButton().disabled).toBe(true);
    expect(screen.getByText('Leave empty to keep what it has now.')).toBeTruthy();
    expect(screen.getByText('There are 1,000 now.')).toBeTruthy();
  });

  it('refuses an IPFS text that cannot be stored', async () => {
    await openForm();
    type('live-mint-amount', '5');
    type('live-mint-ipfs', 'hello');
    expect(screen.getByRole('alert').textContent).toContain('This is not an IPFS hash');
    expect(reviewButton().disabled).toBe(true);
  });

  it('never takes decimal places below today\'s, and starts as open to change', async () => {
    await openForm();
    expect(said('live-mint-units')).toBe('2');
    expect((byId('live-mint-units-less') as HTMLButtonElement).disabled).toBe(true);
    tap('live-mint-units-more');
    tap('live-mint-units-less');
    expect(said('live-mint-units')).toBe('2');
    expect(byId('live-mint-reissuable').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('You can make more of it later')).toBeTruthy();
    tap('live-mint-reissuable');
    expect(screen.getByText('Fixed for good: no more can ever be made')).toBeTruthy();
  });

  it.each([
    [2, '1.234', 'ABC has 2 decimal places today: enter at most 2 digits after the point.'],
    [1, '1.23', 'ABC has 1 decimal place today: enter at most 1 digit after the point.'],
    [0, '1.5', 'ABC has no decimal places today: enter a whole number.'],
  ])('says in words what does not fit the %i places of today', async (units, more, words) => {
    today = facts({ units, supplySats: 1000n * ASSET_SATS });
    await openForm();
    type('live-mint-amount', more);
    expect(screen.getByRole('alert').textContent).toBe(words);
    expect(reviewButton().disabled).toBe(true);
  });

  it('says that new decimal places count only from the next time, when both are raised at once', async () => {
    today = facts({ units: 0 });
    await openForm();
    tap('live-mint-units-more');
    type('live-mint-amount', '1.5');
    expect(screen.getByRole('alert').textContent).toBe(
      'What is made now must fit the decimal places ABC has today: enter a whole number. New places count from the next time.',
    );
    expect(reviewButton().disabled).toBe(true);
  });

  it.each(['abc', '.', '-1', '1e3'])('takes no "%s" for an amount', async (more) => {
    await openForm();
    type('live-mint-amount', more);
    expect(screen.getByRole('alert').textContent).toBe('Enter a valid amount, digits and one decimal point only.');
    expect(reviewButton().disabled).toBe(true);
  });

  it('refuses more than 21,000,000,000 in all, and takes exactly that', async () => {
    today = facts({ units: 0, supplySats: 20_999_999_990n * ASSET_SATS });
    await openForm();
    type('live-mint-amount', '11');
    expect(screen.getByRole('alert').textContent).toBe(
      'There can be 21,000,000,000 in all: at most 10 more can be made.',
    );
    expect(reviewButton().disabled).toBe(true);
    type('live-mint-amount', '10');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(reviewButton().disabled).toBe(false);
  });

  it('reads a comma as the decimal point on a phone that writes decimals with one', async () => {
    phoneLanguage('de-DE');
    await openReview(() => type('live-mint-amount', '12,5'));
    expect(buildIssue).toHaveBeenCalledWith(expect.objectContaining({ amountSats: 1_250_000_000n }));
  });

  it('counts a nought typed with a comma as nothing more, whatever its places', async () => {
    phoneLanguage('de-DE');
    await openForm();
    type('live-mint-amount', '0,000');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(reviewButton().disabled).toBe(true);
  });

  it('asks the plan for what was set', async () => {
    await openReview(() => {
      type('live-mint-amount', '12.5');
      tap('live-mint-units-more');
      tap('live-mint-reissuable');
      type('live-mint-ipfs', IPFS);
    });
    expect(buildIssue).toHaveBeenCalledWith({
      type: 'reissue', name: 'ABC', amountSats: 1_250_000_000n, units: 3, reissuable: false, ipfsText: IPFS,
    });
  });

  it.each([
    [new NoOwnerTokenError('ABC!'), 'ABC is no longer yours to change in this wallet. Nothing was changed.'],
    [new AssetLockedError('ABC'), 'ABC is now fixed for good. Nothing was changed.'],
    [new NothingToChangeError(), 'ABC is already like that. Nothing was changed.'],
    [new Error('unknown-asset'), 'The network did not say how this asset stands. Nothing was changed. Try again in a moment.'],
    [new Error('asset-lookup-failed'), 'The network did not say how this asset stands. Nothing was changed. Try again in a moment.'],
    [new Error('input-verify-failed'), 'Your EVR could not be checked against the network. Nothing was changed. Try again in a moment.'],
    [new Error('input-value-mismatch'), 'Your EVR could not be checked against the network. Nothing was changed. Try again in a moment.'],
    [new Error('wallet-changed'), 'The wallet or network changed. Nothing was changed. Start again.'],
    [new Error('ipfs-unreadable'), 'The IPFS text cannot be stored. Correct it or clear it.'],
  ])('says why there is no review in words: %s', async (error, words) => {
    buildIssue.mockRejectedValue(error);
    await openForm();
    type('live-mint-amount', '5');
    fireEvent.click(reviewButton());
    expect((await screen.findByTestId('live-mint-form-error')).textContent).toBe(words);
    expect(screen.queryByTestId('live-mint-review')).toBeNull();
  });

  it.each([
    'electrum-not-connected',
    'request timeout after 15000ms (blockchain.scripthash.listunspent)',
    "Cannot read properties of undefined (reading 'tx_hash')",
  ])('says of no review only that the network could not be read, never "%s"', async (message) => {
    buildIssue.mockRejectedValue(new Error(message));
    await openForm();
    type('live-mint-amount', '5');
    fireEvent.click(reviewButton());
    expect((await screen.findByTestId('live-mint-form-error')).textContent).toBe(
      'This could not be read from the network. Nothing was changed. Check your connection and try again.',
    );
    expect(document.body.textContent).not.toContain(message);
  });
});

describe('an asset that moved after its page was opened', () => {
  // The form holds to these rules itself, so the plan says one only of an asset that is no longer as read.
  it.each([
    'Decimal places can only be added.',
    'The amount has more decimal places than the asset.',
    'The most there can be is 21,000,000,000.',
    // A rule is known by its class: worded another way, it says the same.
    'Places after the point can only be added.',
  ])('is said to have moved, not "%s", and Back looks it up again', async (rule) => {
    buildIssue.mockRejectedValue(new IssueProblemError(rule));
    await openForm();
    type('live-mint-amount', '5');
    fireEvent.click(reviewButton());
    expect((await screen.findByTestId('live-mint-form-error')).textContent).toBe(
      'ABC is not as it was when this page opened. Nothing was changed. Go back to see it as it is now.',
    );
    today = facts({ units: 4 });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(said('live-owned-facts')).toContain('Decimal places4'));
    expect(onChain).toHaveBeenCalledTimes(2);
  });
});

describe('the review of a change', () => {
  it('says what is changed, how many there are now, more and after, and what it costs', async () => {
    await openReview();
    expect(said('live-change-review-name')).toBe('ChangesABC');
    expect(said('live-change-review-now')).toBe('There are now1,000');
    expect(said('live-change-review-more')).toBe('How many more500');
    expect(said('live-change-review-after')).toBe('After this1,500');
    expect(said('live-mint-review-units')).toBe('Decimal places2');
    expect(said('live-mint-review-change')).toBe('Can be changed laterYes');
    expect(screen.queryByTestId('live-mint-review-ipfs')).toBeNull();
    expect(screen.queryByTestId('live-change-review-locks')).toBeNull();
    expect(said('live-mint-review-burn')).toBe('Destroyed for good100 EVR');
    expect(said('live-mint-review-fee')).toBe('Network fee0.00412 EVR');
    expect(screen.getByText('This change destroys 100 EVR for good. It cannot be undone.')).toBeTruthy();
    expect(sendButton().textContent).toBe('Change asset');
    expect(cardLines()).toEqual([
      'Changes: ABC',
      'There are now: 1,000',
      'How many more: 500',
      'After this: 1,500',
      'Decimal places: 2',
      'Can be changed later: Yes',
      'Destroyed for good: 100 EVR',
      'Network fee: 0.00412 EVR',
      'Arrives in: This wallet',
    ]);
  });

  it('marks what changes, says a new IPFS text, and warns that fixing it is for good', async () => {
    today = facts({ units: 0 });
    await openReview(() => {
      tap('live-mint-units-more');
      tap('live-mint-reissuable');
      type('live-mint-ipfs', ` ${IPFS} `);
    });
    expect(said('live-change-review-more')).toBe('How many moreNone');
    expect(said('live-change-review-after')).toBe('After this1,000');
    expect(said('live-mint-review-units')).toBe('Decimal places1 (was none)');
    expect(said('live-mint-review-change')).toBe('Can be changed laterNo (was yes)');
    expect(said('live-mint-review-ipfs')).toBe(`New IPFS${IPFS}`);
    expect(said('live-change-review-locks')).toBe('After this nobody can ever make more of ABC, or change it.');
    // None more of it: nothing arrives, and no line says it does.
    expect(cardLines()).toEqual([
      'Changes: ABC',
      'There are now: 1,000',
      'How many more: None',
      'After this: 1,000',
      'Decimal places: 1 (was none)',
      'Can be changed later: No (was yes)',
      `New IPFS: ${IPFS}`,
      'Destroyed for good: 100 EVR',
      'Network fee: 0.00412 EVR',
    ]);
  });

  // The chain may have moved since the page was opened: what is reviewed is what was planned and signed.
  it('says how many there are now and after by the plan, not by what the page read', async () => {
    await openForm();
    today = facts({ supplySats: 1500n * ASSET_SATS });
    type('live-mint-amount', '500');
    fireEvent.click(reviewButton());
    await screen.findByTestId('live-mint-review');
    expect(said('live-change-review-now')).toContain('1,500');
    expect(said('live-change-review-after')).toContain('2,000');
  });

  it('shows the burn the plan has, not one of its own', async () => {
    buildIssue.mockImplementation(async (request) => planFor(request, 7n * ASSET_SATS));
    await openReview();
    expect(said('live-mint-review-burn')).toBe('Destroyed for good7 EVR');
    expect(screen.getByText('I understand that 7 EVR is destroyed for good and cannot be returned.')).toBeTruthy();
  });
});

describe('the send of a change', () => {
  it('needs the tick and the password', async () => {
    await openReview();
    expect(sendButton().disabled).toBe(true);
    tap('live-mint-tick');
    type('live-mint-password', 'not the password');
    fireEvent.click(sendButton());
    await screen.findByText('Incorrect password');
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('goes out once at two taps, without asking for a free name, and says the asset was changed', async () => {
    await openReview();
    tap('live-mint-tick');
    type('live-mint-password', PW);
    fireEvent.click(sendButton());
    fireEvent.click(sendButton());
    await screen.findByTestId('live-mint-result-made');
    expect(broadcast.mock.calls.map((c) => c[0])).toEqual([RAW]);
    // Asked by the page, and not again: the asset is meant to exist.
    expect(onChain).toHaveBeenCalledTimes(1);
    expect(svc().forgetAssetMeta).toHaveBeenCalledWith('ABC');
    expect(screen.getByText('ABC was changed')).toBeTruthy();
    expect(said('live-mint-wait-note')).toBe('It can be changed again once the next block is in, about a minute from now.');
  });

  it('says it is fixed for good once it has been fixed', async () => {
    const result = await sendAs(() => tap('live-mint-reissuable'));
    expect(result).toContain('ABC was changed');
    expect(said('live-mint-wait-note')).toBe('It is now fixed for good.');
  });

  it('sends nothing when the wallet was locked since the review', async () => {
    await openReview();
    confirmAndSend(() => vi.spyOn(svc(), 'isUnlocked').mockReturnValue(false));
    await screen.findByTestId('live-mint-result-not-made');
    expect(broadcast).not.toHaveBeenCalled();
    expect(screen.getByText('The wallet or network changed after the review.')).toBeTruthy();
  });

  it('holds Back while it is out', async () => {
    let answer: (txid: string) => void = () => {};
    broadcast.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
    await openReview();
    confirmAndSend();
    await waitFor(() => expect(broadcast).toHaveBeenCalled());
    pressEveryBack();
    expect(screen.getByTestId('live-mint-review')).toBeTruthy();
    expect(onBack).not.toHaveBeenCalled();
    answer(TXID);
    await screen.findByTestId('live-mint-result-made');
  });

  it.each([
    ['18: txn-mempool-conflict', 'The network refused it.18: txn-mempool-conflict'],
    ['16: bad-tx-reissue-chaining-not-allowed', 'not in a block yet'],
    ["16: bad-txns-reissue-contextual-Unable to reissue asset: asset_name 'ABC' doesn't exist in the database", 'not in a block yet'],
  ])('says nothing was destroyed when refused: %s', async (reason, words) => {
    broadcast.mockRejectedValue(refusal(reason));
    const result = await sendAs();
    expect(result).toContain('ABC was not changed');
    expect(result).toContain('Nothing was destroyed and no fee was paid.');
    expect(result).toContain(words);
    if (words === 'not in a block yet') {
      expect(result).toContain('Wait for the next block, about a minute, then try again.');
      expect(result).not.toContain('16:');
    }
    tap('live-mint-change');
    expect((byId('live-mint-amount') as HTMLInputElement).value).toBe('500');
  });

  it.each([
    ['more', () => type('live-mint-amount', '500'), 'If it went through, there will be 1,500 ABC.'],
    ['a fixing', () => tap('live-mint-reissuable'), 'If it went through, ABC will say it is fixed for good.'],
    ['places', () => tap('live-mint-units-more'), 'If it went through, ABC will have 3 decimal places.'],
    ['a text', () => type('live-mint-ipfs', IPFS), 'Wait a few minutes before you try anything with it again.'],
  ])('says how to tell whether it went through, when no answer came: %s', async (_, change, tell) => {
    broadcast.mockRejectedValue(new Error('timeout'));
    const result = await sendAs(change);
    expect(result).toContain('Not known yet');
    expect(result).toContain('ABC may or may not have been changed, and the 100 EVR may or may not be gone.');
    expect(result).toContain(tell);
    expect(screen.getByTestId('live-mint-held-note').textContent).toBe(
      'If it has not gone through, this wallet tries it again before it makes your next payment on Evrmore, for as long as the app stays open.',
    );
    expect(screen.queryByTestId('live-mint-change')).toBeNull();
    // What was read of it before may no longer be true.
    expect(svc().forgetAssetMeta).toHaveBeenCalledWith('ABC');
    if (_ === 'more') expect(result).toContain('Done twice, it destroys 100 EVR twice and makes twice as many.');
  });

  it('leaves the tool at Done', async () => {
    await sendAs();
    tap('live-mint-done');
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe('what can be made under an asset', () => {
  it.each([true, false])('is offered with what it destroys, whether the asset can change (%s) or not', async (reissuable) => {
    today = facts({ reissuable });
    open();
    expect((await screen.findByTestId('live-owned-under')).textContent).toContain('ABC/... Destroys 100 EVR.');
    expect(said('live-owned-unique')).toContain('ABC#... Destroys 5 EVR.');
  });

  it.each([
    ['live-owned-under', 100],
    ['live-owned-unique', 5],
  ] as const)('says on the form what making it destroys: %s', async (row, evr) => {
    await openUnder(row);
    expect(screen.getByText(`Making it destroys ${evr} EVR for good, plus a small network fee.`)).toBeTruthy();
  });
});

const nameField = () => byId('live-mint-name') as HTMLInputElement;
const fieldError = () => screen.getByRole('alert').textContent;

async function openUnder(row: 'live-owned-under' | 'live-owned-unique') {
  open();
  fireEvent.click(await screen.findByTestId(row));
}

/** A free name typed, and for an asset under it how many, up to the review. */
async function reviewUnder(row: 'live-owned-under' | 'live-owned-unique', rest: string) {
  await openUnder(row);
  type('live-mint-name', rest);
  if (row === 'live-owned-under') type('live-mint-amount', '10');
  await screen.findByText('This name is free.');
  fireEvent.click(reviewButton());
  await screen.findByTestId('live-mint-review');
}

describe('an asset under it', () => {
  it('has "ABC/" before the field, takes capitals, and asks whether the whole name is free', async () => {
    await openUnder('live-owned-under');
    expect(screen.getByText('ABC/')).toBeTruthy();
    expect(nameField().getAttribute('autocapitalize')).toBe('characters');
    type('live-mint-name', 'sub');
    expect(nameField().value).toBe('SUB');
    await screen.findByText('This name is free.');
    expect(onChain).toHaveBeenLastCalledWith('ABC/SUB');
  });

  it.each(['A/B', 'A#B'])('takes no mark in what is typed: "%s"', async (rest) => {
    await openUnder('live-owned-under');
    type('live-mint-name', rest);
    type('live-mint-amount', '10');
    expect(fieldError()).toBe('Use only capital letters, numbers, dots and underscores.');
    expect(reviewButton().disabled).toBe(true);
    await new Promise((r) => setTimeout(r, 600));
    expect(onChain.mock.calls).toEqual([['ABC']]);
  });

  it('says when the whole name is too long, and lets it be typed to be told', async () => {
    await openUnder('live-owned-under');
    expect(screen.getByText('At most 30 characters with ABC/: capital letters, numbers, dots and underscores.')).toBeTruthy();
    type('live-mint-name', 'X'.repeat(26));
    expect(screen.queryByRole('alert')).toBeNull();
    type('live-mint-name', 'X'.repeat(27));
    expect(fieldError()).toBe('The whole name can have at most 30 characters.');
    expect(nameField().maxLength).toBeGreaterThanOrEqual(27);
  });

  it('says a taken name is taken', async () => {
    taken = ['ABC/SUB'];
    await openUnder('live-owned-under');
    type('live-mint-name', 'SUB');
    type('live-mint-amount', '10');
    await screen.findByText('This name is already taken.');
    expect(reviewButton().disabled).toBe(true);
  });

  it('is planned under the whole name, and its review shows the burn of the plan', async () => {
    await reviewUnder('live-owned-under', 'SUB');
    expect(buildIssue).toHaveBeenCalledWith(
      { type: 'new', name: 'ABC/SUB', amountSats: 10n * ASSET_SATS, units: 0, reissuable: true, ipfsText: '' },
    );
    expect(said('live-mint-review-name')).toContain('ABC/SUB');
    expect(said('live-mint-review')).toContain('I understand that 100 EVR is destroyed for good and cannot be returned.');
    expect(said('live-mint-review-owner')).toBe(
      'Owner tokenABC/SUB! comes with it. Keep it: whoever holds it can change ABC/SUB and make assets under it.',
    );
  });

  it('has no owner token line for a unique one: none comes with it', async () => {
    await reviewUnder('live-owned-unique', 'Card1');
    expect(said('live-mint-review-name')).toContain('ABC#Card1');
    expect(screen.queryByTestId('live-mint-review-owner')).toBeNull();
    expect(said('live-mint-review')).not.toContain('owner token');
    expect(said('live-mint-review')).not.toContain('Owner token');
  });

  it('needs the tick and password, asks for the name again, goes out once and says it was made', async () => {
    await reviewUnder('live-owned-under', 'SUB');
    expect(sendButton().disabled).toBe(true);
    onChain.mockClear();
    confirmAndSend();
    fireEvent.click(sendButton());
    await screen.findByTestId('live-mint-result-made');
    expect(screen.getByText('ABC/SUB was made')).toBeTruthy();
    expect(onChain).toHaveBeenCalledWith('ABC/SUB');
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it('sends nothing when the wallet was switched since the review', async () => {
    await reviewUnder('live-owned-under', 'SUB');
    confirmAndSend(() => vi.spyOn(svc(), 'activeWalletId').mockReturnValue('another'));
    await screen.findByTestId('live-mint-result-not-made');
    expect(broadcast).not.toHaveBeenCalled();
  });

  it('says so when the wallet may no longer make one', async () => {
    buildIssue.mockRejectedValue(new NoOwnerTokenError('ABC!'));
    await openUnder('live-owned-under');
    type('live-mint-name', 'SUB');
    type('live-mint-amount', '10');
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    expect((await screen.findByTestId('live-mint-form-error')).textContent).toBe(
      'ABC is no longer yours to change in this wallet. Nothing was made.',
    );
  });

  it('goes back to the asset, and a review that answers after that opens nothing over it', async () => {
    const built = unanswered<IssuePlan>();
    buildIssue.mockReturnValue(built.answer);
    await openUnder('live-owned-under');
    type('live-mint-name', 'SUB');
    type('live-mint-amount', '10');
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    await waitFor(() => expect(buildIssue).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByTestId('live-owned-under');
    await act(async () => built.sent(planFor(buildIssue.mock.calls[0][0] as IssueRequest)));
    expect(screen.queryByTestId('live-mint-review')).toBeNull();
    expect(onBack).not.toHaveBeenCalled();
  });
});

describe('a unique one', () => {
  it('has "ABC#" before the field, no amount, places or change, and says there is exactly one', async () => {
    await openUnder('live-owned-unique');
    expect(screen.getByText('ABC#')).toBeTruthy();
    expect(screen.queryByTestId('live-mint-amount')).toBeNull();
    expect(screen.queryByText('Decimal places')).toBeNull();
    expect(screen.queryByText('Can be changed later')).toBeNull();
    expect(said('live-mint-unique-note')).toBe('There is exactly one, whole, for good: no more of it can ever be made.');
  });

  it('keeps the letters as typed, so a1 and A1 are two, with a keyboard that does not start in capitals', async () => {
    await openUnder('live-owned-unique');
    expect(nameField().getAttribute('autocapitalize')).toBe('off');
    expect(screen.getByText('At most 31 characters with ABC#. Small and capital letters stay as you type them.')).toBeTruthy();
    type('live-mint-name', 'a1');
    expect(nameField().value).toBe('a1');
    await screen.findByText('This name is free.');
    expect(onChain).toHaveBeenLastCalledWith('ABC#a1');
    type('live-mint-name', 'A1');
    await waitFor(() => expect(onChain).toHaveBeenLastCalledWith('ABC#A1'));
  });

  it('says when the whole name is too long', async () => {
    await openUnder('live-owned-unique');
    type('live-mint-name', 'x'.repeat(27));
    expect(screen.queryByRole('alert')).toBeNull();
    type('live-mint-name', 'x'.repeat(28));
    expect(fieldError()).toBe('The whole name can have at most 31 characters.');
    expect(nameField().maxLength).toBeGreaterThanOrEqual(28);
  });

  it('is planned as exactly one, whole, for good, and reviewed as that', async () => {
    await reviewUnder('live-owned-unique', 'a1');
    expect(buildIssue).toHaveBeenCalledWith(
      { type: 'new', name: 'ABC#a1', amountSats: ASSET_SATS, units: 0, reissuable: false, ipfsText: '' },
    );
    expect(said('live-mint-review-amount')).toContain('Exactly one, for good');
    expect(screen.queryByTestId('live-mint-review-units')).toBeNull();
    expect(screen.queryByTestId('live-mint-review-change')).toBeNull();
    expect(said('live-mint-review')).toContain('I understand that 5 EVR is destroyed for good and cannot be returned.');
    expect(cardLines()).toEqual([
      'Makes: ABC#a1',
      'How many: Exactly one, for good',
      'Destroyed for good: 5 EVR',
      'Network fee: 0.00412 EVR',
      'Arrives in: This wallet',
    ]);
  });

  it('is sent and said to be made', async () => {
    await reviewUnder('live-owned-unique', 'a1');
    confirmAndSend();
    await screen.findByTestId('live-mint-result-made');
    expect(screen.getByText('ABC#a1 was made')).toBeTruthy();
  });
});

describe('under an asset that is itself under one', () => {
  it.each([
    ['live-owned-under', '/'],
    ['live-owned-unique', '#'],
  ] as const)('the new name goes after its whole name: %s', async (row, mark) => {
    taken = ['ABC/SUB'];
    open('ABC/SUB');
    fireEvent.click(await screen.findByTestId(row));
    expect(screen.getByText(`ABC/SUB${mark}`)).toBeTruthy();
    type('live-mint-name', 'X');
    if (row === 'live-owned-under') type('live-mint-amount', '10');
    await screen.findByText('This name is free.');
    expect(onChain).toHaveBeenLastCalledWith(`ABC/SUB${mark}X`);
    fireEvent.click(reviewButton());
    await screen.findByTestId('live-mint-review');
    expect(buildIssue.mock.calls[0][0].name).toBe(`ABC/SUB${mark}X`);
  });
});
