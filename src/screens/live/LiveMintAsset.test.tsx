/**
 * @vitest-environment jsdom
 *
 * Creating an asset destroys coin for good, so each rule of the screen has a
 * test here: what is said as a name is typed, what the review says, what a send
 * needs to go out, and what is told of it afterwards.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, configure, act } from '@testing-library/react';

// Create an asset is offered in the Android app alone (chainTools.ts).
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  isAndroid: true,
}));
vi.mock('../../services/prices', () => ({
  fetchPrices: async () => ({ changes24h: {}, fetchedAt: 0 }),
  parseCoinexTicker: () => undefined,
}));

import { phoneLanguage } from '../../test/phoneLanguage';
import { MemoryStorageAdapter, setStorageForTests } from '../../services/storage';
import { ASSET_SATS, IssueProblemError } from '../../services/chain/assetIssue';
import { NotEnoughCoinError, type IssuePlan, type IssueRequest } from '../../services/chain/assetIssuePlan';
import { CoinSendHeldError, lastSendUnknownText, UnansweredCoinSendError } from '../../services/chain/unansweredSend';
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
/** What "Not known yet" says of the signed bytes the wallet still holds (unansweredSend.ts). */
const HELD =
  'If it has not gone through, this wallet tries it again before it makes your next payment on Evrmore, for as long as the app stays open.';
const IPFS = 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
/** A refusal as the wallet's server words it and the wallet's client hands it on:
 *  the node's reason, then the whole transaction in brackets. */
const refusal = (reason: string) =>
  new Error(`Electrum error: the transaction was rejected by network rules.\n\n${reason}\n[${RAW}] (code 1)`);
const NAV = { tab: 'assets' as const, section: 'home' as const, openTab: () => {}, openSettings: () => {} };

let storeMod: typeof import('../../store/liveStore');
let LiveMintAsset: typeof import('./LiveMintAsset')['LiveMintAsset'];
let IssueReview: typeof import('./mintParts')['IssueReview'];
let LiveChainTools: typeof import('./LiveChainTools')['LiveChainTools'];
let activeChainTools: typeof import('./chainTools')['activeChainTools'];
const state = () => storeMod.useLiveStore.getState();
const svc = () => storeMod.liveService();

let onChain: MockInstance<(name: string) => Promise<unknown>>;
let buildIssue: MockInstance<(request: IssueRequest) => Promise<IssuePlan>>;
let broadcast: MockInstance<(rawHex: string) => Promise<string>>;
let armedAtSend: boolean[];
const onBack = vi.fn();

function planFor(request: IssueRequest): IssuePlan {
  return {
    built: { rawHex: RAW, txid: TXID, feeSats: FEE } as BuiltTx,
    issue: { type: 'new', name: request.name, amountSats: request.amountSats, units: request.units, reissuable: request.reissuable },
    burnSats: 500n * ASSET_SATS,
    feeSats: FEE,
    to: 'own',
  };
}

beforeAll(async () => {
  (globalThis as { WebSocket?: unknown }).WebSocket = NoNetWebSocket;
  storeMod = await import('../../store/liveStore');
  LiveMintAsset = (await import('./LiveMintAsset')).LiveMintAsset;
  IssueReview = (await import('./mintParts')).IssueReview;
  LiveChainTools = (await import('./LiveChainTools')).LiveChainTools;
  activeChainTools = (await import('./chainTools')).activeChainTools;
});

async function wallet(chain: 'mainnet' | 'testnet' | 'ravencoin-mainnet' | 'bitcoin-mainnet' = 'mainnet') {
  setStorageForTests(new MemoryStorageAdapter());
  await state().resetLiveWallet();
  await state().init();
  await state().importWallet(VECTOR_MNEMONIC, PW, 'Mine', chain);
  // The stricter of the two ways to confirm: the tick and the password.
  state().setRequirePasswordToSend(true);
}

beforeEach(async () => {
  await wallet();
  armedAtSend = [];
  onBack.mockClear();
  onChain = vi.spyOn(svc(), 'assetOnChain').mockResolvedValue(null);
  buildIssue = vi.spyOn(svc(), 'buildIssue').mockImplementation(async (request) => planFor(request));
  broadcast = vi.spyOn(svc(), 'broadcast').mockImplementation(async () => {
    armedAtSend.push(svc().allowBroadcast);
    return TXID;
  });
  vi.spyOn(svc(), 'forgetAssetMeta');
  vi.spyOn(state(), 'refresh').mockResolvedValue(undefined as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  state().stopAutoRefresh();
  cleanup();
});

const type = (testId: string, value: string) => fireEvent.change(screen.getByTestId(testId), { target: { value } });
const reviewButton = () => screen.getByTestId('live-mint-review-open') as HTMLButtonElement;
/** Every line of the review's card, as it reads. */
const cardLines = () =>
  [...screen.getByTestId('live-mint-review').querySelectorAll('.sum-row')].map((r) => `${r.children[0].textContent}: ${r.children[1].textContent}`);
const sendButton = () => screen.getByTestId('live-mint-send') as HTMLButtonElement;

function openForm() {
  render(
    <NavProvider value={NAV}>
      <LiveMintAsset onBack={onBack} />
    </NavProvider>,
  );
  fireEvent.click(screen.getByTestId('live-mint-new'));
}

/** The form filled with a free name, up to an open review. */
async function openReview(fields: { name?: string; amount?: string } = {}) {
  openForm();
  type('live-mint-name', fields.name ?? 'NEWTHING');
  type('live-mint-amount', fields.amount ?? '1000');
  await screen.findByText('This name is free.');
  fireEvent.click(reviewButton());
  await screen.findByTestId('live-mint-review');
}

/** Tick, password, and the last tap. `before` runs between the two. */
function confirmAndSend(password = PW, before: () => void = () => {}) {
  fireEvent.click(screen.getByTestId('live-mint-tick'));
  type('live-mint-password', password);
  before();
  fireEvent.click(sendButton());
}

describe('as a name is typed', () => {
  it('says what is wrong with a name the chain does not allow, without asking the network', async () => {
    openForm();
    expect(screen.getByText('3 to 30 characters: capital letters, numbers, dots and underscores.')).toBeTruthy();
    expect(screen.getByText('A file or note about the asset, kept with it.')).toBeTruthy();
    type('live-mint-amount', '10');
    for (const [typed, words] of [
      ['AB', 'A name has 3 to 30 characters.'],
      ['MY ASSET', 'Use only capital letters, numbers, dots and underscores.'],
      ['.DOT', 'A dot or underscore cannot start or end a name.'],
      ['A..B', 'Dots and underscores cannot be next to each other.'],
      ['EVR', 'That name is reserved.'],
      // Something under an asset is made from that asset, with its own price said: not from here.
      ['ABC/SUB', 'Use only capital letters, numbers, dots and underscores.'],
      ['ABC#a', 'Use only capital letters, numbers, dots and underscores.'],
    ]) {
      type('live-mint-name', typed);
      expect(screen.getByRole('alert').textContent).toBe(words);
      expect(reviewButton().disabled).toBe(true);
    }
    await new Promise((r) => setTimeout(r, 600));
    expect(onChain).not.toHaveBeenCalled();
  });

  it('asks the network whether the name is free, in capitals', async () => {
    openForm();
    type('live-mint-amount', '10');
    type('live-mint-name', 'newthing');
    expect((screen.getByTestId('live-mint-name') as HTMLInputElement).value).toBe('NEWTHING');
    expect(reviewButton().disabled).toBe(true);
    await screen.findByText('This name is free.');
    expect(onChain).toHaveBeenCalledWith('NEWTHING');
    expect(reviewButton().disabled).toBe(false);
  });

  it('says a taken name is taken, and does not go on to the review', async () => {
    onChain.mockResolvedValue({ units: 0, reissuable: true });
    openForm();
    type('live-mint-amount', '10');
    type('live-mint-name', 'TAKEN');
    await screen.findByText('This name is already taken.');
    expect(reviewButton().disabled).toBe(true);
    fireEvent.submit(reviewButton().closest('form')!);
    expect(buildIssue).not.toHaveBeenCalled();
  });

  it('does not go on while the network has not said the name is free', async () => {
    onChain.mockRejectedValue(new Error('offline'));
    openForm();
    type('live-mint-amount', '10');
    type('live-mint-name', 'NEWTHING');
    await screen.findByText('The name could not be checked. Check your connection.');
    expect(reviewButton().disabled).toBe(true);
  });

  it('asks again, at a tap, for a name that could not be checked', async () => {
    onChain.mockRejectedValueOnce(new Error('offline'));
    openForm();
    type('live-mint-amount', '10');
    type('live-mint-name', 'NEWTHING');
    await screen.findByText('The name could not be checked. Check your connection.');
    fireEvent.click(screen.getByTestId('live-mint-name-again'));
    await screen.findByText('This name is free.');
    expect(onChain.mock.calls).toEqual([['NEWTHING'], ['NEWTHING']]);
    expect(reviewButton().disabled).toBe(false);
    expect(screen.queryByTestId('live-mint-name-again')).toBeNull();
  });

  it('says what is wrong with an amount', async () => {
    openForm();
    type('live-mint-name', 'NEWTHING');
    await screen.findByText('This name is free.');
    type('live-mint-amount', '0');
    expect(screen.getByRole('alert').textContent).toBe('The amount must be more than 0.');
    type('live-mint-amount', '21000000001');
    expect(screen.getByRole('alert').textContent).toBe('The most there can be is 21,000,000,000.');
    expect(reviewButton().disabled).toBe(true);
  });

  it('says the way out when an amount has more digits after the point than the decimal places chosen', async () => {
    openForm();
    type('live-mint-amount', '1.5');
    expect(screen.getByRole('alert').textContent).toBe('Enter a whole number, or add decimal places below.');
    fireEvent.click(screen.getByTestId('live-mint-units-more'));
    expect(screen.queryByRole('alert')).toBeNull();
    type('live-mint-amount', '1.55');
    expect(screen.getByRole('alert').textContent).toBe(
      'Too many digits after the point: add decimal places below, or enter at most 1.',
    );
    for (let places = 1; places < 8; places++) fireEvent.click(screen.getByTestId('live-mint-units-more'));
    type('live-mint-amount', '1.123456789');
    expect(screen.getByRole('alert').textContent).toBe('An asset has at most 8 digits after the point.');
  });
});

describe('an IPFS text', () => {
  it('that cannot be read is refused: nothing is built without it', async () => {
    openForm();
    type('live-mint-name', 'NEWTHING');
    type('live-mint-amount', '10');
    await screen.findByText('This name is free.');
    type('live-mint-ipfs', 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi');
    expect(screen.getByRole('alert').textContent).toContain('This is not an IPFS hash');
    expect(reviewButton().disabled).toBe(true);
    fireEvent.submit(reviewButton().closest('form')!);
    expect(buildIssue).not.toHaveBeenCalled();
  });

  it('that can be read goes into the plan as typed, and is shown in the review', async () => {
    openForm();
    type('live-mint-name', 'NEWTHING');
    type('live-mint-amount', '10');
    type('live-mint-ipfs', IPFS);
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    await screen.findByTestId('live-mint-review');
    expect(buildIssue.mock.calls[0][0].ipfsText).toBe(IPFS);
    expect(screen.getByTestId('live-mint-review-ipfs').textContent).toContain(IPFS);
    expect(screen.getByTestId('live-mint-review-ipfs').children[1].className).toBe('sum-val mono');
    expect(cardLines()).toEqual([
      'Makes: NEWTHING',
      'How many: 10',
      'Decimal places: None: whole ones only',
      'Can be changed later: Yes: more can be made',
      'Owner token: NEWTHING! comes with it. Keep it: whoever holds it can change NEWTHING and make assets under it.',
      `IPFS: ${IPFS}`,
      'Destroyed for good: 500 EVR',
      'Network fee: 0.00412 EVR',
      'Arrives in: This wallet',
    ]);
  });
});

describe('an amount typed with a comma', () => {
  it('is read as with a point on a phone that writes decimals with one: the places asked for, and what is made', async () => {
    phoneLanguage('de-DE');
    openForm();
    type('live-mint-name', 'NEWTHING');
    type('live-mint-amount', '1000,5');
    expect(screen.getByRole('alert').textContent).toBe('Enter a whole number, or add decimal places below.');
    fireEvent.click(screen.getByTestId('live-mint-units-more'));
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    await screen.findByTestId('live-mint-review');
    expect(buildIssue).toHaveBeenCalledWith(expect.objectContaining({ amountSats: 100_050_000_000n, units: 1 }));
    expect(screen.getByTestId('live-mint-review-amount').textContent).toBe('How many1,000.5');
  });

  it('is refused on one that writes them with a point', () => {
    phoneLanguage('en-US');
    openForm();
    type('live-mint-amount', '1000,5');
    expect(screen.getByRole('alert').textContent).toBe('Enter a valid amount, digits and one decimal point only.');
  });
});

describe('the review', () => {
  it('says what is made, how many, whether it can change, what is destroyed and the fee', async () => {
    openForm();
    type('live-mint-name', 'NEWTHING');
    type('live-mint-amount', '1000.5');
    fireEvent.click(screen.getByTestId('live-mint-units-more'));
    fireEvent.click(screen.getByTestId('live-mint-units-more'));
    expect(screen.getByText('One can be split down to 0.01')).toBeTruthy();
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    await screen.findByTestId('live-mint-review');

    expect(buildIssue).toHaveBeenCalledWith({
      type: 'new', name: 'NEWTHING', amountSats: 100_050_000_000n, units: 2, reissuable: true, ipfsText: '',
    });
    expect(screen.getByTestId('live-mint-review-name').textContent).toBe('MakesNEWTHING');
    expect(screen.getByTestId('live-mint-review-amount').textContent).toBe('How many1,000.5');
    expect(screen.getByTestId('live-mint-review-units').textContent).toBe('Decimal places2');
    expect(screen.getByTestId('live-mint-review-change').textContent).toBe('Can be changed laterYes: more can be made');
    expect(screen.getByTestId('live-mint-review-burn').textContent).toBe('Destroyed for good500 EVR');
    expect(screen.getByTestId('live-mint-review-fee').textContent).toBe('Network fee0.00412 EVR');
    expect(screen.getByTestId('live-mint-review').textContent).toContain('I understand that 500 EVR is destroyed for good and cannot be returned.');
    expect(cardLines()).toEqual([
      'Makes: NEWTHING',
      'How many: 1,000.5',
      'Decimal places: 2',
      'Can be changed later: Yes: more can be made',
      'Owner token: NEWTHING! comes with it. Keep it: whoever holds it can change NEWTHING and make assets under it.',
      'Destroyed for good: 500 EVR',
      'Network fee: 0.00412 EVR',
      'Arrives in: This wallet',
    ]);
    expect((screen.getByTestId('live-mint-review-burn').children[1] as HTMLElement).style.color).toBe('var(--danger)');
  });

  it('with "Require password to send" off, says plainly what is destroyed where the tick was, and sends at one tap', async () => {
    state().setRequirePasswordToSend(false);
    await openReview();
    const review = screen.getByTestId('live-mint-review');
    expect(screen.getByTestId('live-send-notice').textContent).toBe('This destroys 500 EVR for good. It cannot be returned.');
    // Said once, as on a shared wallet's review: the line of the card, and the box under it. No box over them.
    expect(review.textContent?.match(/500 EVR/g)).toHaveLength(2);
    expect(screen.getByTestId('live-mint-review-burn').textContent).toContain('500 EVR');
    expect(review.querySelector('.banner.warning')).toBeNull();
    expect(screen.queryByTestId('live-mint-tick')).toBeNull();
    expect(screen.queryByTestId('live-mint-password')).toBeNull();
    // The card with those words, and the buttons.
    expect(sendButton().closest('.send-cta')?.children).toHaveLength(2);

    fireEvent.click(sendButton());
    await screen.findByTestId('live-mint-result-made');
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it('says an asset that cannot be changed is fixed for good', async () => {
    openForm();
    type('live-mint-name', 'NEWTHING');
    type('live-mint-amount', '7');
    fireEvent.click(screen.getByTestId('live-mint-reissuable'));
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    await screen.findByTestId('live-mint-review');
    expect(buildIssue.mock.calls[0][0].reissuable).toBe(false);
    expect(screen.getByTestId('live-mint-review-change').textContent).toBe('Can be changed laterNo: fixed for good');
    // Its owner token changes nothing of it, and still makes assets under it.
    expect(screen.getByTestId('live-mint-review-owner').textContent).toBe(
      'Owner tokenNEWTHING! comes with it. Keep it: whoever holds it can make assets under NEWTHING.',
    );
  });

  it('says how much EVR is missing when there is not enough, and opens no review', async () => {
    buildIssue.mockRejectedValue(new NotEnoughCoinError(500n * ASSET_SATS, FEE, 120n * ASSET_SATS));
    openForm();
    type('live-mint-name', 'NEWTHING');
    type('live-mint-amount', '10');
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    const said = (await screen.findByTestId('live-mint-form-error')).textContent;
    expect(said).toContain('You have 120 EVR, so 380.00412 EVR is missing');
    expect(said).toContain('500 EVR that is destroyed and a network fee of 0.00412 EVR');
    expect(screen.queryByTestId('live-mint-review')).toBeNull();
  });
});

describe('the send', () => {
  it('needs the tick and the password', async () => {
    await openReview();
    expect(sendButton().disabled).toBe(true);
    confirmAndSend('not the password');
    await screen.findByText('Incorrect password');
    expect(broadcast).not.toHaveBeenCalled();
    expect(svc().allowBroadcast).toBe(false);
    type('live-mint-password', 'not the passwor');
    expect(screen.queryByText('Incorrect password')).toBeNull();
  });

  it.each(['passwordless', 'noSendPassword'] as const)('asks the tick alone of a wallet that is %s', async (kind) => {
    storeMod.useLiveStore.setState({ wallets: state().wallets.map((w) => ({ ...w, [kind]: true })) });
    await openReview();
    expect(screen.queryByTestId('live-mint-password')).toBeNull();
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('live-mint-tick'));
    fireEvent.click(sendButton());
    await screen.findByTestId('live-mint-result-made');
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it('goes out once, armed, and says the asset was made and cannot be sent until the next block', async () => {
    await openReview();
    confirmAndSend();
    await screen.findByTestId('live-mint-result-made');
    expect(broadcast.mock.calls.map((c) => c[0])).toEqual([RAW]);
    expect(armedAtSend).toEqual([true]);
    expect(svc().allowBroadcast).toBe(false);
    expect(svc().forgetAssetMeta).toHaveBeenCalledWith('NEWTHING');
    expect(screen.getByText('NEWTHING was made')).toBeTruthy();
    expect(screen.getByTestId('live-mint-wait-note').textContent).toContain('cannot be sent until the next block');
    expect(screen.getByText(TXID)).toBeTruthy();
  });

  it('asks for the name again just before it, and sends nothing when the name was taken meanwhile', async () => {
    await openReview();
    onChain.mockClear();
    onChain.mockResolvedValue({ units: 0, reissuable: true });
    confirmAndSend();
    await screen.findByTestId('live-mint-result-not-made');
    expect(onChain).toHaveBeenCalledWith('NEWTHING');
    expect(broadcast).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-mint-nothing-burned').textContent).toBe('Nothing was destroyed and no fee was paid.');
  });

  it('sends nothing when the name cannot be asked for again', async () => {
    await openReview();
    onChain.mockRejectedValue(new Error('offline'));
    confirmAndSend();
    expect((await screen.findByTestId('live-mint-send-error')).textContent).toContain('nothing was sent');
    expect(broadcast).not.toHaveBeenCalled();
    expect(svc().allowBroadcast).toBe(false);
  });

  it('held up by an earlier send whose answer was lost, says so in the wallet\'s words and can be tried again', async () => {
    // The wallet hands nothing new over until it knows what became of that one.
    broadcast.mockRejectedValueOnce(new CoinSendHeldError(lastSendUnknownText('Evrmore')));
    await openReview();
    confirmAndSend();
    expect((await screen.findByTestId('live-mint-send-error')).textContent).toBe(lastSendUnknownText('Evrmore'));
    expect(screen.queryByTestId('live-mint-result-unknown')).toBeNull();
    expect(svc().allowBroadcast).toBe(false);
    fireEvent.click(sendButton());
    await screen.findByTestId('live-mint-result-made');
    expect(broadcast).toHaveBeenCalledTimes(2);
  });

  it('sends nothing on a second tap', async () => {
    let finish: (txid: string) => void = () => {};
    broadcast.mockImplementation(() => new Promise<string>((resolve) => (finish = resolve)));
    await openReview();
    confirmAndSend();
    fireEvent.click(sendButton());
    await waitFor(() => expect(broadcast).toHaveBeenCalledTimes(1));
    fireEvent.click(sendButton());
    finish(TXID);
    await screen.findByTestId('live-mint-result-made');
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it.each(['sent', 'refused'] as const)('Back while it is unanswered changes nothing, and the screen tells it was %s', async (end) => {
    const node = unanswered<string>();
    broadcast.mockReturnValue(node.answer);
    await openReview();
    confirmAndSend();
    // Out: handed to the network, not answered. The line that says so shows sooner, from the press.
    await waitFor(() => expect(broadcast).toHaveBeenCalled());
    expect(screen.getByTestId('live-mint-sending')).toBeTruthy();

    pressEveryBack();
    expect(screen.getByTestId('live-mint-review')).toBeTruthy();

    if (end === 'sent') {
      node.sent(TXID);
      await screen.findByTestId('live-mint-result-made');
    } else {
      node.refused(refusal('18: txn-mempool-conflict'));
      await screen.findByTestId('live-mint-result-not-made');
    }
  });

  it('is held from the press, while its password is still being checked', async () => {
    const check = unanswered<boolean>();
    const real = state().verifyPassword;
    storeMod.useLiveStore.setState({ verifyPassword: () => check.answer });
    try {
      broadcast.mockResolvedValue(TXID);
      await openReview();
      confirmAndSend();

      pressEveryBack();
      expect(screen.getByTestId('live-mint-review')).toBeTruthy();

      check.sent(true);
      await screen.findByTestId('live-mint-result-made');
    } finally {
      storeMod.useLiveStore.setState({ verifyPassword: real });
    }
  });

  it.each([
    ['another wallet', () => vi.spyOn(svc(), 'activeWalletId').mockReturnValue('another')],
    ['another chain', () => vi.spyOn(svc(), 'network').mockReturnValue('ravencoin-mainnet')],
    ['a locked wallet', () => vi.spyOn(svc(), 'isUnlocked').mockReturnValue(false)],
  ])('sends nothing with %s on screen since the review', async (_, change) => {
    await openReview();
    confirmAndSend(PW, change);
    await screen.findByTestId('live-mint-result-not-made');
    expect(broadcast).not.toHaveBeenCalled();
    expect(screen.getByTestId('live-mint-nothing-burned')).toBeTruthy();
  });

  it('opens no review when the wallet changed while it was being built', async () => {
    buildIssue.mockImplementation(async (request) => {
      vi.spyOn(svc(), 'activeWalletId').mockReturnValue('another');
      return planFor(request);
    });
    openForm();
    type('live-mint-name', 'NEWTHING');
    type('live-mint-amount', '10');
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    expect((await screen.findByTestId('live-mint-form-error')).textContent).toContain('The wallet or network changed');
    expect(screen.queryByTestId('live-mint-review')).toBeNull();
  });
});

describe('the review of an asset, on a screen that has not moved on', () => {
  it('MONEY: a send that went out is not made again by a tap that comes before it has', async () => {
    state().setRequirePasswordToSend(false);
    const plan = planFor({ type: 'new', name: 'NEWTHING', amountSats: 10n * ASSET_SATS, units: 0, reissuable: true, ipfsText: '' });
    const reviewed = { walletId: svc().activeWalletId(), chainId: 'evrmore-mainnet' as const, plan, ipfsText: '' };
    const sent = vi.fn();
    // A screen that stays, as one does till it is drawn again.
    render(
      <IssueReview reviewed={reviewed} warning="" action="Create" onBack={() => {}} onSent={sent}>
        {null}
      </IssueReview>,
    );
    await act(async () => void fireEvent.click(sendButton()));
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    await act(async () => void fireEvent.click(sendButton()));
    await waitFor(() => expect(sendButton().disabled).toBe(false));
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

describe('what is told after the send', () => {
  it.each([
    ['Asset with this name is already in the mempool', 'Someone else took this name first'],
    ["asset_name 'NEWTHING' has already been used", 'Someone else took this name first'],
    ['bad-txns-inputs-missingorspent', 'The network refused it'],
  ])('not made and nothing destroyed, when the network refuses it (%s)', async (words, said) => {
    broadcast.mockRejectedValue(refusal(words));
    await openReview();
    confirmAndSend();
    const result = await screen.findByTestId('live-mint-result-not-made');
    expect(screen.getByTestId('live-mint-nothing-burned').textContent).toBe('Nothing was destroyed and no fee was paid.');
    expect(result.textContent).toContain(said);
    // Nothing is held of one that was refused.
    expect(screen.queryByTestId('live-mint-held-note')).toBeNull();
  });

  it('shows the reason the network gave for a refusal, and nothing of the transaction', async () => {
    broadcast.mockRejectedValue(refusal('18: txn-mempool-conflict'));
    await openReview();
    confirmAndSend();
    const result = await screen.findByTestId('live-mint-result-not-made');
    expect(screen.getByTestId('live-mint-refused-words').textContent).toBe('18: txn-mempool-conflict');
    expect(result.textContent).not.toContain(RAW);
    expect(result.textContent).not.toContain('code 1');
  });

  it.each([
    ['no answer', new UnansweredCoinSendError('Evrmore', TXID)],
    ['an error of another kind', new Error('socket closed')],
    ['a transaction the network already has', refusal('txn-already-in-mempool')],
  ])('not known yet after %s, with no way to try again', async (_, error) => {
    broadcast.mockRejectedValue(error);
    await openReview();
    confirmAndSend();
    const result = await screen.findByTestId('live-mint-result-unknown');
    expect(result.textContent).toContain('may or may not have been made');
    expect(result.textContent).toContain('Do not make it again now');
    expect(screen.getByTestId('live-mint-held-note').textContent).toBe(HELD);
    expect(screen.queryByTestId('live-mint-nothing-burned')).toBeNull();
    // The one button leaves the screen.
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('data-testid') ?? b.getAttribute('aria-label'))).toEqual([
      'Back',
      'live-mint-done',
    ]);
    fireEvent.click(screen.getByTestId('live-mint-done'));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledTimes(1);
  });

  it('lets a refused name be changed, and shows it as taken', async () => {
    broadcast.mockRejectedValue(refusal('Asset with this name is already in the mempool'));
    await openReview();
    confirmAndSend();
    await screen.findByTestId('live-mint-result-not-made');
    fireEvent.click(screen.getByTestId('live-mint-change'));
    expect((screen.getByTestId('live-mint-name') as HTMLInputElement).value).toBe('NEWTHING');
    expect(screen.getByText('This name is already taken.')).toBeTruthy();
    expect(reviewButton().disabled).toBe(true);

    // Another name, reviewed afresh, can be sent.
    broadcast.mockClear();
    broadcast.mockResolvedValue(TXID);
    type('live-mint-name', 'OTHERNAME');
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    await screen.findByTestId('live-mint-review');
    confirmAndSend();
    await screen.findByTestId('live-mint-result-made');
    expect(screen.getByText('OTHERNAME was made')).toBeTruthy();
    expect(broadcast).toHaveBeenCalledTimes(1);
  });
});

describe('on another chain', () => {
  it('offers nothing', async () => {
    await wallet('ravencoin-mainnet');
    render(
      <NavProvider value={NAV}>
        <LiveMintAsset onBack={onBack} />
      </NavProvider>,
    );
    expect(screen.getByTestId('live-mint-unavailable').textContent).toBe('Assets can be created on Evrmore only.');
    expect(screen.queryByTestId('live-mint-new')).toBeNull();
  });

  it('is there on the Evrmore test network', async () => {
    await wallet('testnet');
    render(
      <NavProvider value={NAV}>
        <LiveMintAsset onBack={onBack} />
      </NavProvider>,
    );
    expect(screen.getByTestId('live-mint-new')).toBeTruthy();
  });
});

describe('the way to it', () => {
  it('is a row on the tools page of Evrmore, which opens it and gets it back', async () => {
    render(
      <NavProvider value={NAV}>
        <LiveChainTools onBack={onBack} />
      </NavProvider>,
    );
    const row = screen.getByTestId('live-chain-tool-mint');
    expect(row.textContent).toBe('Create an assetA token of your own, under a name you choose');
    fireEvent.click(row);
    expect(screen.getByTestId('live-mint-menu')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Back'));
    expect(screen.getByTestId('live-chain-tool-mint')).toBeTruthy();
  });

  it('is offered on Evrmore and its test network, and on no other chain or kind of wallet', async () => {
    const offered = () => activeChainTools().some((tool) => tool.id === 'mint');
    for (const [chain, there] of [['mainnet', true], ['testnet', true], ['ravencoin-mainnet', false], ['bitcoin-mainnet', false]] as const) {
      await wallet(chain);
      expect(offered(), chain).toBe(there);
    }
    await wallet('mainnet');
    vi.spyOn(svc(), 'activeWalletFamily').mockReturnValue('evm');
    expect(offered()).toBe(false);
  });
});

describe('a review that answers late', () => {
  async function askForReview() {
    openForm();
    type('live-mint-name', 'NEWTHING');
    type('live-mint-amount', '1000');
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    await waitFor(() => expect(buildIssue).toHaveBeenCalled());
  }

  it('opens nothing once the form was left', async () => {
    const built = unanswered<IssuePlan>();
    buildIssue.mockReturnValue(built.answer);
    await askForReview();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await act(async () => built.sent(planFor(buildIssue.mock.calls[0][0] as IssueRequest)));
    expect(screen.queryByTestId('live-mint-review')).toBeNull();
    expect(screen.getByTestId('live-mint-menu')).toBeTruthy();
  });

  it('shows the IPFS text it was built with, not what the field holds by then', async () => {
    const built = unanswered<IssuePlan>();
    buildIssue.mockReturnValue(built.answer);
    openForm();
    type('live-mint-name', 'NEWTHING');
    type('live-mint-amount', '1000');
    type('live-mint-ipfs', IPFS);
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    await waitFor(() => expect(buildIssue).toHaveBeenCalled());
    type('live-mint-ipfs', 'QmT5NvUtoM5nWFfrQdVrFtvGfKFmG7AHE8P34isapyhCxX');
    await act(async () => built.sent(planFor(buildIssue.mock.calls[0][0] as IssueRequest)));
    expect((await screen.findByTestId('live-mint-review-ipfs')).textContent).toContain(IPFS);
  });
});

describe('a name typed with a tag', () => {
  it('keeps the small letters after the #', async () => {
    openForm();
    type('live-mint-name', 'abc#Tag7a');
    expect((screen.getByTestId('live-mint-name') as HTMLInputElement).value).toBe('ABC#Tag7a');
  });
});

describe('the form of a new asset', () => {
  it('says what making it destroys', () => {
    openForm();
    expect(screen.getByText('Making it destroys 500 EVR for good, plus a small network fee.')).toBeTruthy();
  });
});

describe('yours to change', () => {
  // A second wallet's words: BIP39's own vector.
  const OTHER_MNEMONIC = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
  const TODAY = { units: 0, reissuable: true, supplySats: 1000n * ASSET_SATS };
  const ONE = ASSET_SATS;

  beforeEach(() => {
    // The chain knows the assets whose token is held here; any other name is free.
    onChain.mockImplementation(async (name) => (['ABC', 'XYZ'].includes(name) ? TODAY : null));
  });

  /** What the wallet's last read found, as the store holds it. */
  function holds(assets: Record<string, bigint>) {
    act(() => {
      storeMod.useLiveStore.setState({
        assets: Object.entries(assets).map(([name, amountBase]) => ({
          name, amountBase, scale: 8, decimals: 0, isNative: false,
        })),
      });
    });
  }

  function openMenu() {
    render(
      <NavProvider value={NAV}>
        <LiveMintAsset onBack={onBack} />
      </NavProvider>,
    );
  }

  const menu = () => screen.getByTestId('live-mint-menu');
  /** The names in the rows of the section, top to bottom. */
  const rows = () =>
    Array.from(menu().querySelectorAll('[data-testid^="live-mint-yours-"] .row-title'), (title) => title.textContent);
  const openPage = async (name: string) => {
    fireEvent.click(screen.getByTestId(`live-mint-yours-${name}`));
    await screen.findByTestId('live-owned-facts');
  };
  const pageName = () => screen.getByRole('heading', { level: 2 }).textContent;

  it('is not there when no asset is the wallet\'s to change: the menu says nothing of it', () => {
    holds({ EVR: 500n * ONE, ABC: 5n * ONE });
    openMenu();
    expect(menu().textContent).toBe(
      'An asset is a token of your own on Evrmore, under a name nobody else can use. Making one destroys EVR for good.' +
        'New assetA name of your own, and how many to make. Destroys 500 EVR.',
    );
    expect(menu().querySelectorAll('button')).toHaveLength(1);
  });

  it('has a row for the one held, under its heading and without the "!"', () => {
    holds({ EVR: 500n * ONE, ABC: 1000n * ONE, 'ABC!': ONE });
    openMenu();
    expect(screen.getByText('Yours to change')).toBeTruthy();
    expect(rows()).toEqual(['ABC']);
    expect(menu().textContent).not.toContain('!');
  });

  it('has one that was hidden from the wallet\'s list', () => {
    holds({ ABC: 1000n * ONE, 'ABC!': ONE });
    act(() => state().removeAssets(['ABC', 'ABC!']));
    expect(state().hiddenAssets).toEqual(expect.arrayContaining(['ABC', 'ABC!']));
    openMenu();
    expect(rows()).toEqual(['ABC']);
  });

  it('has none for a holding of zero', () => {
    holds({ 'ABC!': 0n });
    openMenu();
    expect(screen.queryByText('Yours to change')).toBeNull();
    expect(rows()).toEqual([]);
  });

  it('goes by the token, not by how much of the asset is held', () => {
    holds({ ABC: 5n * ONE, 'ABC!': 0n, XYZ: 0n, 'XYZ!': ONE });
    openMenu();
    expect(rows()).toEqual(['XYZ']);
  });

  it('is in the order of the names as shown, one under another asset by its whole name', () => {
    holds({ 'ZED!': ONE, 'AB_C!': ONE, 'ABC/SUB!': ONE, 'AB!': ONE });
    openMenu();
    expect(rows()).toEqual(['AB', 'AB_C', 'ABC/SUB', 'ZED']);
  });

  it('opens the page of the one tapped', async () => {
    holds({ 'ABC!': ONE, 'XYZ!': ONE });
    openMenu();
    await openPage('XYZ');
    expect(pageName()).toBe('XYZ');
    expect(onChain).toHaveBeenCalledWith('XYZ');
    expect(onChain).not.toHaveBeenCalledWith('ABC');
  });

  it('is where Back from the page goes', async () => {
    holds({ 'ABC!': ONE });
    openMenu();
    await openPage('ABC');
    fireEvent.click(screen.getByLabelText('Back'));
    expect(rows()).toEqual(['ABC']);
    expect(onBack).not.toHaveBeenCalled();
  });

  it('is left, with the whole tool, at Done after a send from the page', async () => {
    holds({ 'ABC!': ONE });
    openMenu();
    await openPage('ABC');
    fireEvent.click(screen.getByTestId('live-owned-unique'));
    type('live-mint-name', 'Card1');
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    await screen.findByTestId('live-mint-review');
    confirmAndSend();
    await screen.findByTestId('live-mint-result-made');
    expect(onBack).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('live-mint-done'));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  // While the wallet's own change is on its way the token is in the air: the page, and what it tells, stays.
  it('does not take an open page away when a read of the balances comes without its token', async () => {
    holds({ 'ABC!': ONE });
    openMenu();
    await openPage('ABC');
    holds({ EVR: 1n });
    expect(pageName()).toBe('ABC');
    expect(screen.getByTestId('live-owned-facts')).toBeTruthy();
  });

  it.each(['mainnet', 'testnet', 'ravencoin-mainnet'] as const)(
    'does not leave the page of one wallet\'s asset standing when the wallet is switched: to one on %s',
    async (chain) => {
      // An import does not wait for the list of wallets, which is where the active one's id comes from.
      await state().loadWallets();
      const first = state().activeWalletId!;
      await state().importWallet(OTHER_MNEMONIC, PW, 'Other', chain);
      await state().loadWallets();
      const other = state().activeWalletId!;
      expect(other).not.toBe(first);
      await state().switchWallet(first);
      holds({ 'ABC!': ONE });
      openMenu();
      await openPage('ABC');
      await act(() => state().switchWallet(other));
      expect(state().activeWalletId).toBe(other);
      expect(screen.queryByTestId('live-owned-facts')).toBeNull();
      if (chain === 'ravencoin-mainnet') {
        expect(screen.getByTestId('live-mint-unavailable')).toBeTruthy();
        return;
      }
      holds({ 'XYZ!': ONE });
      expect(rows()).toEqual(['XYZ']);
    },
  );
});

describe('when no review of a new asset can be opened', () => {
  async function pressReview(error: Error) {
    buildIssue.mockRejectedValue(error);
    openForm();
    type('live-mint-name', 'NEWTHING');
    type('live-mint-amount', '10');
    await screen.findByText('This name is free.');
    fireEvent.click(reviewButton());
    const said = (await screen.findByTestId('live-mint-form-error')).textContent;
    expect(screen.queryByTestId('live-mint-review')).toBeNull();
    return said;
  }

  it.each([
    'electrum-not-connected',
    'request timeout after 15000ms (blockchain.scripthash.listunspent)',
    "Cannot read properties of undefined (reading 'tx_hash')",
  ])('says only that the network could not be read, never "%s"', async (message) => {
    expect(await pressReview(new Error(message))).toBe(
      'This could not be read from the network. Nothing was made. Check your connection and try again.',
    );
    expect(document.body.textContent).not.toContain(message);
  });

  it('says a rule of the chain in its own sentence, and that nothing was made', async () => {
    expect(await pressReview(new IssueProblemError('A name has 3 to 30 characters.'))).toBe(
      'A name has 3 to 30 characters. Nothing was made.',
    );
  });

  it('says a fee past the ceiling is the small amounts\' doing, not the network\'s', async () => {
    const error = new Error('fee-too-high: 200000000 sats exceeds the 100000000-sat safety ceiling (possible hostile fee estimate)');
    expect(await pressReview(error)).toBe(
      'This would gather so many small amounts that its network fee would be too high. Nothing was made. Send larger amounts of EVR to this wallet first.',
    );
  });
});
