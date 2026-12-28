// The built screens over the real app (src/app.js, its actions and logic), as a person meets them, over the stand-ins of
// testApp.js. What a screen reads is what the logic writes, or a test here fails: each card shows a value the logic
// wrote, and no test reads a field of the state that is not there (parts/testWatch.js).
import { DEFAULTS, ONE, POOL_REEF, RELAY, address, go as goTo, hex, me, open, standUp, takeDown, until } from './testApp.js';
jest.mock('../parts/state.js', () => {
  const real = jest.requireActual('../parts/state.js');
  const { watched } = jest.requireActual('../parts/testWatch.js');
  return { ...real, state: watched(real.state), useAppState: () => watched(real.useAppState()) }; // some screens read `state` itself
});
jest.mock('../parts/models.js', () => {
  const real = jest.requireActual('../parts/models.js');
  return { ...real, box: jest.requireActual('../parts/testWatch.js').watched(real.box, 'box') };
});

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { encodeFunctionData, getAddress } from 'viem';
import * as abi from '../chain/abi.js';
import { DEFAULTS as CHAIN } from '../chain/config.js';
import { safeTx, safeTxHash } from '../chain/safe.js';
import { signDigest } from '../keys/keys.js';
import { signBinding } from '../neuron/market.js';
import { nostrPubkey, signEvent } from '../nostr/event.js';
import { announceEvent, observationEvent, predMetadata, subscriptionEvent } from '../nostr/satori.js';
import { E18, SAFE, SAFE_OWNERS, SPLIT_C } from '../../test/fake-satori.js';
import { state } from '../parts/state.js';
import { absentReads } from '../parts/testWatch.js';

const lc = (a) => a.toLowerCase();
const TWO = address('22');
const ONE_FILE = `satori-${ONE.toLowerCase()}.db`; // ONE's database, as app.js names it
const ALIAS = address('3a');
const REWARD_TO = getAddress(`0x${'7e'.repeat(20)}`);
const PROVIDER = '3'.repeat(63) + '1'; // Nostr secrets made for this test
const PREDICTOR = '4'.repeat(63) + '1';
const BUYER = '5'.repeat(63) + '1';
const SATS = 10n ** 10n;
// What the logic writes only when there is something to say: read where it is absent, and rightly.
const ONLY_WHEN = new Set([
  'central.history.at', // once a backfill has run
  'base.lastCheck.sent', 'base.lastCheck.skipped', 'base.lastCheck.dropped', // the check's outcome is one of sent, skipped or an error
  'work.base', // while the Base flow works
  // the open model: parts/drill.js works these out where the model has none; `as` is a published output's
  'box.detail.algorithms', 'box.detail.description', 'box.detail.kindLabel', 'box.detail.outputs[].as', 'box.list[].outputs[].as',
  'box.retrains.*', // a stream Retrain was not pressed on
  'central.lastPoll.error', 'central.lastPoll.local', 'central.lastSubmit.error', 'day.error', 'devFee.proposal.error', // on a failure
  'game.sent.again', // once the Sent screen is dismissed
  'health.action.dismiss', 'cached.health.action.dismiss', // Home's next-step card alone has one
  'reward.whose', // once the Satori Service has answered
  'game.picks.*', // a stream not called yet
  'daily.last.wallets[].game.retry', 'daily.last.wallets[].offchain.retry', // a part to be tried again
]);

let x;

/** The account holds SATORI and ETH, and every special key, so that every page shows. */
function holdsAll(now) {
  return (s) => {
    s.balance[me] = 25n * E18;
    s.rewards[me] = 3n * E18;
    s.airdrop[me] = 2n * E18;
    s.referral[me] = `0x${'ee'.repeat(20)}`;
    Object.assign(s, { admin: me, appoint: me, wiring: me, publisher: me });
    s.safe.owners = [me, ...SAFE_OWNERS.slice(1)];
    s.splitters[SPLIT_C].slots[0].payee = me;
    s.splitters[SPLIT_C].authority = me;
    s.balance[SPLIT_C] = 8n * E18;
    const round = Math.floor(now / 86_400);
    s.streams[2] = { game: 2, named: false, cadence: 1440, name: 'gold', history: [{ hour: (round - 1) * 24, value: 4n * E18 }, { hour: round * 24, value: 5n * E18 }] };
    s.approved[2] = true;
    s.weights[2] = 3n * E18;
    s.streak[`${me}:2`] = 4;
    s.threshold[2] = 3;
  };
}

beforeEach(() => {
  const now = Math.floor(Date.now() / 1000);
  x = standUp({ arrange: holdsAll(now),
    at: { round: Math.floor(now / 86_400), hour: Math.floor((now % 86_400) / 3600), eth: { [ONE]: 10n ** 17n, [ALIAS]: 10n ** 16n } } });
});

afterEach(async () => {
  await takeDown(); // the screens are unmounted by the testing library's own cleanup, before this
  expect(absentReads().filter((f) => !ONLY_WHEN.has(f.split(' ')[0].replace(/(picks|retrains)\.[\w-]+$/, '$1.*')))).toEqual([]);
});

const settle = () => act(() => new Promise((r) => setTimeout(r, 150)));
const go = async (tab) => { await goTo(x.app, tab); await settle(); };
const press = async (el) => { await fireEvent.press(el); await settle(); };
const type = async (el, text) => { await fireEvent.changeText(el, text); };
const id = (testID) => screen.getByTestId(testID);
/** What the element says, once it says it. */
const says = (testID, what) => waitFor(() => expect(id(testID)).toHaveTextContent(what, { exact: false }), { timeout: 20_000 });
const shows = (what) => waitFor(() => expect(screen.getAllByText(what, { exact: false }).length).toBeGreaterThan(0), { timeout: 20_000 });

// ── the world: what others did before the app opened ──

const signed = (secret, template) => signEvent(template, secret);

/** What others have published: a stream to follow, one for sale, and someone's predictions of the first. */
function announcements(now) {
  const meta = (stream, name, secret, more = {}) => ({ stream_name: stream, nostr_pubkey: nostrPubkey(secret), name, description: `${name}, for this test`,
    created_at: now - 600, cadence_seconds: 3600, tags: [], ...more });
  const sale = { price_per_obs: 1000, metadata: { market: { chain: 84532, contract: CHAIN.channels, token: CHAIN.token, payee: TWO } } };
  return [
    signed(PROVIDER, announceEvent(meta('walk', 'Walk', PROVIDER), now - 500)),
    signed(PROVIDER, announceEvent(meta('tide', 'Tide', PROVIDER, sale), now - 500)),
    signed(PROVIDER, observationEvent({ stream: 'walk', value: '5.5', seq: 1, timestamp: now - 120 })),
    signed(PREDICTOR, announceEvent(predMetadata({ sub: { stream_name: 'walk', provider_pubkey: nostrPubkey(PROVIDER), name: 'Walk', cadence_seconds: 3600,
      pred_created_at: now - 400 }, pubkey: nostrPubkey(PREDICTOR), aliasPubkey: '02ab' }), now - 400)),
  ];
}

/** Two streams we bought, as the market keeps them: one open, one stopped. */
async function seedBought(now, channels) {
  const channel = async () => (await channels.openChannel({ wallet: { evmAddress: ONE }, alias: { evmAddress: ALIAS }, payee: TWO, deposit: 5000n * SATS })).id;
  const open = await channel();
  const stopped = await channel();
  channels.map.get(stopped).closeRequestedAt = now - 3600;
  const bought = (channelId, stream, name, status) => ({ pubkey: nostrPubkey(PROVIDER), stream, name, channel: channelId, price: String(1000n * SATS),
    deposit: String(5000n * SATS), cumulative: String(2000n * SATS), settled: String(1000n * SATS), seq: 2, status, closeAt: status === 'open' ? null : now - 60, grace: 86_400 });
  const db = await x.databases.open(`opfs://${ONE_FILE}`);
  await db.set('market', { prices: {}, settledAt: now, sales: {}, buys: { [open]: bought(open, 'surf', 'Surf', 'open'), [stopped]: bought(stopped, 'wind', 'Wind', 'stopped') } });
  await db.close();
  return { open, stopped };
}

/** Someone buys our `stream`: a channel to the wallet, and the subscription naming it with their alias's binding. */
async function buyFrom(w, stream) {
  const secret = Uint8Array.from(Buffer.from(hex('6c'), 'hex'));
  const alias = { evmAddress: address('6c'), signDigest: (h) => signDigest(secret, h) };
  const { id: channel } = await w.channels.openChannel({ wallet: { evmAddress: TWO }, alias, payee: ONE, deposit: 5000n * SATS });
  w.relay.publish(signed(BUYER, subscriptionEvent({ stream, provider: nostrPubkey(hex('3b')), subscriber: nostrPubkey(BUYER), now: Math.floor(Date.now() / 1000),
    paymentChannel: { chain: CHAIN.chainId, contract: CHAIN.channels, id: channel, binding: signBinding(alias, channel, nostrPubkey(BUYER)) } })));
}

/** The whole world up: the chain, the Satori Service, the relay and the Safe's service answering, others' doings in them. */
async function world({ before } = {}) {
  const channels = x.answer();
  x.relay.held.push(...announcements(x.now));
  const data = encodeFunctionData({ abi: abi.tokenAbi, functionName: 'setFreezeAuthority', args: [TWO] });
  const tx = safeTx({ safe: SAFE, to: CHAIN.token, data, nonce: '0' });
  x.safe.txs.push({ safe: tx.safe, safeTxHash: safeTxHash(84532, tx), nonce: '0', to: tx.to, value: '0', data, operation: 0, isExecuted: false, confirmations: [] });
  const seeded = await before?.({ now: x.now, channels });
  return { ...x, channels, seeded };
}

/** The app opened in that world and its first reads done. */
async function opened(options) {
  const w = await world(options);
  await open(x.app);
  await until(() => {
    expect(state.screen).toBe('home');
    expect(state.central.lastSubmit?.successful).toBe(2);
    expect(state.base.wallet.satori).toBe('25');
    expect(state.nostr.relays[0]?.state).toBe('open');
  });
  await settle();
  return w;
}

// ── with nothing answering ──

test('a fresh install with the network down draws every page', async () => {
  await open(x.app);
  await settle();
  expect(state.screen).toBe('home');
  for (const tab of ['home', 'game', 'service', 'contract', 'streams', 'models', 'market', 'wallet', 'settings']) {
    await go(tab);
    expect(id(`page-${tab}`)).toBeTruthy();
    expect(screen.queryByText('This page could not be shown')).toBeNull();
  }
  expect(x.errors).toEqual([]);
});

// Unread is not "not staked": whom the wallet stakes with is null until the chain has answered.
test('with the chain not answering, no page says the account is not staked, or asks it to stake or fund', async () => {
  x.chain.rpc.state.down = true;
  await open(x.app);
  await settle();
  await until(() => expect(state.base.error).toBeTruthy());
  expect(state.base).toMatchObject({ signer: false, config: expect.anything(), wallet: { staked: null } });
  // these are the sentences
  const claims = /not staked|sends no predictions|can't be done|can't play|then stake with|until you stake|at least 1 SATORI|Preload gas|needs a little Base ETH/i;
  const said = () => screen.queryAllByText(claims, { includeHiddenElements: true }).map((e) => [e.props.children].flat().join(''));
  const seen = {};
  for (const tab of ['home', 'game', 'contract', 'wallet']) {
    await go(tab);
    if (tab === 'home') {
      await press(id('chip-contract'));
      expect(screen.queryByTestId('chip-checks')).toBeNull(); // nor an empty band where its checks would be
    }
    seen[tab] = said();
  }
  expect(seen).toEqual({ home: [], game: [], contract: [], wallet: [] });
  expect(screen.queryByTestId('contract-status', { includeHiddenElements: true })).toBeNull(); // no heading over no checks
});

test('a fresh install, Satori on for no account, says nobody invited', async () => {
  x.on.length = 0;
  await open(x.app);
  await settle();
  expect(id('first-account')).toBeTruthy();
  expect(screen.queryByTestId('setup-invited')).toBeNull();
  expect(x.errors).toEqual([]);
});

test.each([
  ['base', 'Base RPC'],
  ['relays', 'Your relays (Nostr; one per line, ws:// or wss://)'],
])('Home\'s "Open Settings" for %s opens Advanced at that setting', async (section, field) => {
  await open(x.app);
  await settle();
  await act(async () => { x.app.actions.act({ do: 'go', tab: 'settings', section }); });
  await settle();
  expect(screen.getByLabelText(field)).toBeTruthy();
});

// ── each page's cards show what the logic wrote ──

test('Home', async () => {
  await opened();
  await says('health-title', state.health.title);
  await says('home-satori', '25');
  await says('home-wallet', '0.1 ETH');
  await says('claimable-amount', '5');
  await says('claimable-parts', '3 rewards');
  expect(screen.getAllByTestId(/^day-\d{4}-\d\d-\d\d$/)).toHaveLength(14);
  await says('chip-text-network', state.health.channels.network.text);
  await says('chip-text-contract', state.health.channels.contract.text);
  await says('chip-text-relays', state.health.channels.relays.text);
  await press(id('chip-network'));
  await says('network-card', 'Sent today');
  await press(id('chip-contract'));
  await says('contract-card', 'Automatic');
  await press(id('chip-relays'));
  await says('relays-card', 'Connected');
  await press(screen.getByTestId(`day-${new Date().toLocaleDateString('en-CA')}`));
  await says('day-network', 'Sent 2 predictions');
  await press(screen.getByText('Activity'));
  expect(screen.getAllByTestId('feed-item').length).toBeGreaterThan(0);
  await says('app-wallet', 'Savings');
  await press(id('share'));
  expect(x.platform.share).toHaveBeenCalledWith(expect.objectContaining({ url: expect.stringContaining(ONE) }));
});

test('Satori Service: its cards, and Save of a reward address and of a pool', async () => {
  const w = await opened();
  await go('service');
  await says('service-status', 'Satori Service');
  await says('service-setting', 'sends the predictions back');
  await press(screen.getByText('Service Streams · 2'));
  await says('network-line', 'Sent 2 predictions');
  await press(screen.getByText('Details'));
  await says('registered', 'peer-77');
  await says('last-poll', '2 streams');
  await says('last-submit', '2 of 2 accepted');
  await says('history', 'rows');
  await press(screen.getByText('Bitcoin'));
  await says('t1', /\d/);
  expect(screen.getAllByTestId('stream-prediction').length).toBeGreaterThan(0);
  await says('service-alias', ALIAS);
  await says('central-url', DEFAULTS.central);
  await says('reward-none', 'rewards go to your wallet');
  await says('pool-now', 'No pool');
  await says('pool-open', 'Reef');
  await says('worker-pool-now', 'Anchor');

  await type(screen.getByLabelText('New reward address'), lc(REWARD_TO));
  await press(id('reward-save'));
  await says('reward-line', `Saved: the Satori Service sends this app's rewards to ${REWARD_TO}`);
  expect(w.service.kept.reward).toBe(REWARD_TO);
  await says('reward-address', REWARD_TO.slice(0, 6));
  expect(screen.getByLabelText('New reward address').props.value).toBe('');

  await press(id('pool-pick'));
  expect(screen.getByLabelText('Pool address').props.value).toBe(POOL_REEF);
  await press(id('pool-stake'));
  await says('pool-done', `Staked with Reef (${POOL_REEF})`);
  expect(w.service.kept.pool).toBe(POOL_REEF);
  await says('pool-now', 'Reef');
  await says('pool-now', '5% fee');

  await press(id('worker-pool-leave'));
  await says('worker-pool-now', 'None');
  expect(w.service.kept.worker).toBeNull();
});

test('Satori Contract and Wallet', async () => {
  await opened();
  await go('contract');
  await says('contract-status', 'Satori contract');
  await says('play-setting', "Not staked: staking can't be done in the app yet. The app sends no predictions");
  await says('base-alias-words', '0.01 ETH');
  await says('base-check', /\d/);
  await says('alias', ALIAS);
  await says('base-referral', `0xEe`.slice(0, 2));
  await says('base-invite', ONE);
  await press(screen.getByTestId('play-setting-manual'));
  await waitFor(() => expect(id('play-setting-manual').props.accessibilityState.selected).toBe(true));

  await go('wallet');
  await press(screen.getByText('Show address and QR code'));
  await says('base-receive-address', ONE);
  await says('base-wallet-satori', '25');
  await says('base-wallet-eth', '0.1');
  await says('base-preloaded', '0.01');
  expect(screen.queryByTestId('wallet-preload-card')).toBeNull(); // not staked, and the app can't sign the stake
  await says('base-staking', 'Not staked');
  await says('base-claimable', '3 SATORI rewards');
  await press(screen.getByText('Details'));
  await says('base-chain', `round ${state.base.round}`);
  await says('base-rpc', 'rpc.test');
  expect(screen.getAllByTestId('wallet-row')).toHaveLength(1);
  await says('wallets', 'Savings');
  // no signer: the card says why and offers neither act
  await says('base-stake-note', "Not staked: staking can't be done in the app yet.");
  expect(screen.queryByTestId('base-stake')).toBeNull();
  expect(screen.queryByTestId('base-unstake')).toBeNull();
});

test('Streams and Market: a stream followed, predicted and sold, a buyer and what was bought', async () => {
  const w = await opened({ before: ({ now, channels }) => seedBought(now, channels) });
  const walk = nostrPubkey(PROVIDER);
  const mine = nostrPubkey(hex('3b'));
  const sent = (kind, d) => w.relay.sent.filter((e) => e.kind === kind && e.tags.some((t) => t[0] === 'd' && t[1] === d));
  await go('streams');

  await press(screen.getByText(/^Contract Streams ·/));
  await until(() => expect(screen.getAllByTestId('vote-stream').length).toBeGreaterThan(0));
  await says('votes-status', 'voted in all');
  await shows('gold');
  expect(screen.queryByTestId('vote-open')).toBeNull(); // a vote is the wallet's to sign, and there is no signer
  expect(Number(state.votes.balance)).toBe(25);

  await press(screen.getByText(/^Network Streams ·/));
  await until(() => expect(screen.getAllByTestId('catalog-row')).toHaveLength(2));
  await says('catalog-summary', 'announced');
  await says('catalog-price', 'SATORI each');
  await press(screen.getByText('Predict'));
  await until(() => expect(sent(34600, 'walk_pred')).toHaveLength(1));
  expect(sent(34602, `walk:${walk}`)).toHaveLength(1);

  await press(screen.getByText('Published Network Streams · 1'));
  await says('sub', 'Walk');
  await says('sub', '5.5');
  await press(screen.getByTestId('sub-predict')); // Stop predicting
  await until(() => expect(sent(34600, 'walk_pred').at(-1).tags).toContainEqual(['status', 'deleted']));
  await says('sub-predict', 'Predict');
  await press(id('sub-predict'));
  await until(() => expect(sent(34600, 'walk_pred').at(-1).tags).not.toContainEqual(['status', 'deleted']));
  await says('sub-predict', 'Stop predicting');

  await press(screen.getByText(/^Prediction Streams ·/));
  await until(() => expect(screen.getAllByTestId('record').length).toBeGreaterThan(0));
  await says('records-status', 'Watching');
  await press(within(screen.getAllByTestId('record')[0]).getByRole('button'));
  await says('record-detail', 'Walk');

  await go('market');
  await says('sell-state', 'Free');
  await type(screen.getByLabelText(/^Price per value of walk_pred/), '0.00002');
  await press(screen.getByText('Sell'));
  await says('sell-state', '0.00002');
  expect(sent(34600, 'walk_pred').at(-1).content).toContain('"price_per_obs":2000');
  await says('market-totals', '1 selling');
  await says('market-totals', '1 buying');
  await buyFrom(w, 'walk_pred');
  await until(() => expect(screen.getAllByTestId('buyer')).toHaveLength(1));
  await says('buyer-text', '0 SATORI paid · into the wallet');
  expect(screen.getAllByTestId('bought-row')).toHaveLength(2);
  await shows('Surf');
  await says('market-bought', '0.00001 SATORI each');

  // what only the wallet signs: the buyer's payout, a grace period and what is left taken back
  const [details] = screen.getAllByText('Channel details');
  await press(details);
  await type(screen.getByLabelText('Address its payments go to'), TWO);
  await press(screen.getByText('Set'));
  await says('market-error', "This can't be done in the app yet.");
  expect(screen.getByLabelText('Address its payments go to').props.value).toBe(TWO);
  await press(screen.getByText('Set days'));
  await says('market-error', "This can't be done in the app yet.");
  await press(screen.getByText('Take back'));
  await says('market-error', "This can't be done in the app yet.");

  // Stop is the alias's to sign: the channel is asked to close
  await press(screen.getByText('Stop'));
  await until(() => expect(w.channels.calls).toContain('requestClose'));
  expect(w.channels.map.get(w.seeded.open).closeRequestedAt).not.toBeNull();
  await until(() => expect(screen.queryByText('Stop')).toBeNull());

  await press(screen.getByText('Make free'));
  await says('sell-state', 'Free');

  await go('streams');
  await press(screen.getByTestId('unsubscribe'));
  await says('relay-streams', 'Published Network Streams · none yet');
  expect(sent(34602, `walk:${walk}`).at(-1).tags).toContainEqual(['action', 'unsubscribe']);
  expect(sent(34600, 'walk_pred').at(-1).tags).toContainEqual(['status', 'deleted']);
  expect(sent(34600, 'walk_pred').at(-1).pubkey).toBe(mine);
});

test('Models: the list and one model', async () => {
  await opened();
  await go('models');
  await until(() => expect(screen.getAllByTestId('model-row')).toHaveLength(2));
  await says('engine-kinds', '2');
  await shows('Bitcoin');
  await press(screen.getByText('Bitcoin'));
  await says('model-title', 'Bitcoin');
  await says('model-out', '101.5');
  expect(screen.getAllByTestId('model-destination')[0]).toHaveTextContent('Service', { exact: false });
  expect(screen.getAllByTestId('model-input').length).toBeGreaterThan(0);
  expect(screen.getAllByTestId('model-line').length).toBeGreaterThan(0);
  expect(screen.getAllByTestId('model-destination').length).toBeGreaterThan(0);
});

test('Game, played by hand', async () => {
  await opened();
  await act(async () => { await x.app.actions.setPlay('manual'); });
  await go('game');
  await until(() => expect(state.game.loaded).toBeGreaterThan(0));
  await settle();
  await says('game-name', 'gold');
  await says('game-balance', '25');
  await says('game-streak', '4');
  await says('game-latest', '5');
  await says('game-claimable', '5');
});

test('Game: calls sent from the section are said sent', async () => {
  await opened();
  await act(async () => { await x.app.actions.setPlay('manual'); });
  x.chain.s.delegateOf[me] = lc(ALIAS); // staked with this app, as SUBMIT needs, once it no longer plays by itself
  await act(async () => { await x.app.actions.baseRefresh(); });
  await go('game');
  await until(() => expect(state.game.loaded).toBeGreaterThan(0));
  await settle();
  for (let call = 0; call < state.game.queue.length; call++) await press(id('game-up'));
  await press(id('game-send'));
  await says('game-sent', '2 Predictions submitted');
  await says('game-sent', 'They will be scored in 24 hours.');
  expect(screen.getByTestId('game-sent-calls')).toHaveTextContent('gold', { exact: false });
});

test('staked with this app: the batch it sends by itself is on the Satori contract page, with its link', async () => {
  x.chain.s.delegateOf[me] = lc(ALIAS);
  await opened();
  await go('contract');
  await until(() => expect(state.base.lastBatch?.hash).toBeTruthy());
  await says('base-last-batch', 'game 1 ↑, game 2 ↑');
  const { hash } = state.base.lastBatch;
  expect(within(id('base-last-batch')).getByRole('link', { name: `${hash.slice(0, 6)}…${hash.slice(-4)}` })).toBeTruthy();
  await says('base-last-batch', `${state.base.lastBatch.hash.slice(0, 6)}…`);
});

test('a prediction stream\'s record draws what came against what was predicted', async () => {
  await opened();
  await go('streams');
  await press(screen.getByText(/^Network Streams ·/));
  await until(() => expect(screen.getAllByTestId('catalog-row')).toHaveLength(2));
  await press(screen.getByText('Predict'));
  await press(screen.getByText(/^Prediction Streams ·/));
  await until(() => expect(screen.getAllByTestId('record').length).toBeGreaterThan(0));
  // a prediction counts when it arrived before its outcome, by the second
  const at = Math.floor(Date.now() / 1000);
  const arrives = (who, stream, value, seq, timestamp) => act(async () => {
    x.relay.publish(signed(who, observationEvent({ stream, value, seq, timestamp })));
    await new Promise((r) => setTimeout(r, 1100));
  });
  for (const k of [0, 1]) {
    await arrives(PREDICTOR, 'walk_pred', `${6 + k}`, k + 1, at + 100 * k + 50);
    await arrives(PROVIDER, 'walk', `${5 + k}`, k + 2, at + 100 * (k + 1));
  }
  const theirs = () => screen.getAllByTestId('record').find((r) => !within(r).queryByText(/yours|mine/i));
  await press(within(theirs()).getByRole('button'));
  await shows(/outcomes, from/);
  expect(id('record-chart')).toBeTruthy();
});

test('Settings', async () => {
  x.kv.set('daily', { on: true, minute: 600 }); // the run keeps a time of day, and writes what it did
  await opened({ before: async () => {
    const db = await x.databases.open(`opfs://${ONE_FILE}`);
    await db.set('nostr_relays', ['wss://mine.test']);
    await db.set('base_rpc_url', `${DEFAULTS.rpc}/mine`);
    await db.set('base_max_fee_gwei', 3);
    await db.close();
  } });
  await go('settings');
  await says('version', 'android-1+abc');
  expect(id('storage')).toHaveTextContent('Storage: kept', { exact: true });
  await says('daily-text', 'about');
  await says('daily-when', 'Last run');
  await says('daily-wallets', 'Satori Service: sent 2 predictions');
  await says('keys-note', 'derived from your wallet');
  await says('wallet', ONE);
  await says('nostr-pubkey', nostrPubkey(hex('3b')));
  await press(screen.getByText(/^Advanced/));
  expect(screen.getAllByTestId('relay')).toHaveLength(2);
  await shows(RELAY);
  expect(screen.getByLabelText('Your relays (Nostr; one per line, ws:// or wss://)').props.value).toBe('wss://mine.test');
  expect(screen.getByLabelText('Base RPC').props.value).toBe(`${DEFAULTS.rpc}/mine`);
  expect(screen.getByLabelText('Max fee (gwei)').props.value).toBe('3');
});

test('the pages of the special keys', async () => {
  await opened();
  await until(() => {
    expect(state.devFee.shown).toBe(true);
    expect(state.admin.shown).toBe(true);
    expect(state.roles.of?.wiring.held).toBe(true);
    expect(state.safe.safes?.length).toBe(1);
  });
  await go('devfee');
  await says('devfee-splitter', 'Splitter');
  await says('devfee-share', '50% of this splitter');
  await says('devfee-claimable', '4 SATORI');
  expect(screen.getAllByTestId('devfee-tree-box').length).toBeGreaterThan(0);
  expect(screen.getAllByTestId('devfee-tree-member').length).toBeGreaterThan(0);
  await press(screen.getByText(/^Redirect Splitter/));
  await says('devfee-redirect', 'of this splitter');
  await type(screen.getByLabelText('Redirect it to'), TWO);
  await press(id('devfee-redirect-check'));
  await says('devfee-tally', /\d% agree of \d+% needed/);
  await says('devfee-authority', 'Redirect it alone');

  await go('admin');
  expect(screen.getAllByTestId('admin-cap').length).toBeGreaterThan(0);
  await says('admin-games', 'gold');
  await says('admin-relayer-now', 'None');
  await says('admin-fee-now', '0.001 SATORI');
  await says('admin-reporter-now', 'Off');

  for (const [role, fact] of [['split', '50%'], ['schedule', '846'], ['publisher', '0x1212'], ['appoint', ONE.slice(0, 6)], ['wiring', '0xc7']]) {
    await go(role);
    await until(() => expect(screen.getByTestId(`tab-page-${role}`)).toHaveTextContent(fact, { exact: false }));
  }

  await go('safe');
  await says('safe-address', SAFE.slice(0, 4));
  await says('safe-threshold', '3 of 5 owners');
  await says('safe-tx', 'Transaction 0 · 0 of 3 signed');
  expect(screen.getAllByTestId('safe-fact').length).toBeGreaterThan(0);
});
