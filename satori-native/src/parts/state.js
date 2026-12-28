// The UI's one reactive state. The app's wiring and the logic write it; the screens read it, through useAppState().
//
// A screen:    const s = useAppState();  then reads s.tab, s.base.alias.eth... and is drawn again on every change.
// The logic:   writes plain properties of `state`, as deep as they are (state.devFee.actionError = 'x', state.game = {...}).
//              Only a write through `state` is seen: not one to an object kept from before it was put in.
// memo() and a list's rows are not drawn by their parent's change when given an object of the state (it stays the same
// object): they call useAppState() too, or a FlatList is given extraData. Outside React: subscribe() in ./reactive.js.
import { reactive, useChanges } from './reactive.js';
import { readPref, readTime, SORT_KEY, NEXT_STEP_KEY } from './prefs.js';

export const state = reactive({
  screen: 'loading', // loading | elsewhere | fatal | damaged (the database file won't open) | setup | finish (an earlier version's wallet: Unlock once) | home
  engine: null, // the database's start: { step: 'open' } (src/db/opfs.js) then { step: 'ready' }; null before it begins
  cached: null, // while loading on a revisit: the last visit's Home (src/ui/prefs.js snapshotOf), painted until live
  lastCard: undefined, // a revisit's: the last visit's card (null: none), held on Home till Base answers (src/ui/home.js card)
  tab: 'home', // game | home | models | streams | wallet | settings (the URL's #game … #settings; #models/<id> opens a model)
  menuOpen: false, // the phone bar's menu (Streams, Wallet, Settings)
  now: Date.now() / 1000, // ticks every 30 s: relative times and the health's thresholds
  fatal: '',
  busy: '', // what is running: '' | 'setup' | 'unlock'
  // the keys
  alias: '', // the alias's Base address
  serviceAlias: '', // the alias the Satori Service knows this app by (docs/design/wallets.md#an-alias-for-each-job)
  contractAlias: '', // the alias on the Satori contract: stake with, the daily batch
  aliasError_offchain: '',
  aliasError_onchain: '',
  retiredKeys: 0, // the earlier aliases and Nostr keys the record keeps (keepRetired): Backup's "Earlier keys"
  keysFrom: '', // where the alias and the Nostr key came from: 'wallet' (derived) | 'random' (docs/design/wallets.md#derived-keys)
  wallet: '', // the wallet's Base address (shown while locked)
  wallets: { active: 1, wallets: [] }, // this app's wallets (src/wallets.js walletsView): the Wallets card, Setup's switch back
  copied: '',
  shareSaid: false, // Share copied the invite link: the line saying what it earns (view.js)
  // health (docs/design/health.md): the activity log's revision, and Home's answer
  activityRev: 0,
  health: null,
  // what the neuron is doing (src/neuron/work.js: { [task]: { task, step, done, total, since } }), and, at a pace a person
  // can read (src/ui/hold.js), the hero's view ({ key, working, status, title, line }) and the action lines
  work: {},
  hero: null,
  actionLine: '', // the wallet's action in progress: its card's line
  networkLine: '', // discover or subscribe, once it lasts a second
  // Models (docs/design/models.md): the list and the open model live in src/ui/models.js's box; these say they changed
  modelsRev: 0,
  modelSort: readPref(SORT_KEY, ['quality', 'name'], 'quality'), // quality | name: this device's choice (src/ui/prefs.js)
  sortOpen: false, // the Sort menu is open
  modelTo: ['network', 'contract', 'relays'], // the filters on (where predictions go); not kept: each visit to the tab starts with all
  modelOpen: '', // the drill-in's model id (#models/<id>), or ''
  modelRev: 0,
  modelOutput: 0, // whose inputs In shows (a model with several outputs)
  modelError: '',
  modelWidth: 320, // the Out block's width: the charts are drawn at it
  modelHover: null, // { out, i }: the chart point under the pointer
  engineWork: null, // the poll's or the Base batch's step, paced as Home's hero: { line, critical }
  retrainRev: 0, // Retrain's statuses changed (they live in src/ui/models.js's box.retrains, out of the reactive state)
  retrainError: '', // why the open model's Retrain could not start
  // central
  central: { url: '', registration: null, lastPoll: null, nextPoll: null, polling: false, lastSubmit: null, pending: 0, paused: false },
  centralDefault: '',
  streams: [],
  sparks: {}, // uuid → its last observations (trend lines)
  streamOpen: '', // the stream whose detail is open (Streams)
  streamPreds: [], // its latest predictions
  chipOpen: '', // Home's chip card open under the chips: '' | 'network' | 'contract' | 'relays'
  contractQr: '', // the address whose QR code it shows
  dayOpen: '', // the strip day opened on Home ('2026-10-24'), '' for none
  day: null, // that day (src/neuron/day.js dayOf), its contract calls with their results; kept while it fades out
  // the Game tab (src/ui/game.js, src/ui/gameflow.js): the streams to play in order, where the player is, their calls
  gameScrub: null, // the Game chart under a finger: { streamId, i, x, y } (src/ui/game.js)
  game: { loading: false, loaded: 0, error: '', rest: false, claimAmount: 0, by: null, round: null, streams: [], queue: [], split: 0, favorites: [], favs: 0, index: 0, picks: {},
    screen: 'play', move: '', sending: false, sendError: '', sent: null },
  // the Streams tab's Contract Streams (src/ui/streams.js; docs/design/base.md#vote): base.voteStreams()'s (loaded: when, ms),
  // the stream whose Vote composer is open (0: none), the vote's step at a readable pace, what it did, or why it could not
  votes: { loading: false, loaded: 0, error: '', balance: null, burned: null, streams: [] },
  voteOpen: 0,
  voteLine: '',
  voteDone: '',
  voteError: '',
  settingsError: '',
  // the reward address (src/neuron/reward.js; Settings): { address, at, error, reading } as last read, what runs ('' | 'save' |
  // 'clear'), its step at Home's pace, the last result's words and error
  reward: { address: null, at: null, error: null, reading: false },
  // the pool this wallet stakes with (src/neuron/pool.js; Service › Pool): as last read, what runs ('' | 'stake' |
  // 'unstake'), the last result's words and error
  pool: { address: null, name: null, commission: null, isPool: false, open: [], worker: null, workerError: null, at: null, error: null, reading: false },
  poolBusy: '',
  poolDone: '',
  poolError: '',
  workerPoolError: '',
  rewardBusy: '',
  rewardLine: '',
  rewardDone: '',
  rewardError: '',
  walletsError: '', // the Wallets card's Add, Switch or Remove failed
  // Nostr (docs/design/nostr.md): the flow's status, the last catalog
  nostr: { pubkey: '', npub: '', maxStreams: 0, centralWrite: false, userRelays: [], relays: [], subscriptions: [],
    watching: { streams: 0, sources: 0, found: 0, left: 0, at: null, error: null }, market: { selling: [], bought: [], error: null } },
  marketBusy: '', // a paid-stream action in flight: 'sell:<stream>' | 'buy:<pubkey>:<stream>' | 'stop:<pubkey>:<stream>' (docs/design/market.md)
  marketError: '',
  // the Dev Fee tab (docs/design/devfee.md): shown only to a wallet in the dev fee's splitters; tree: devFeeOf's; did: the
  // card an action was asked from (its outcome shows there: result, txs, actionError); proposal: Redirect's tally
  devFee: { shown: false, tree: null, error: '', did: '', result: '', txs: [], actionError: '', proposal: null },
  devFeeBusy: '', // a Dev Fee action in flight: '<op>:<splitter>'
  devFeeGiveUp: '', // the splitter whose "Give up the authority" asks first
  // the Admin tab (docs/design/admin.md): shown only to the Satori contract's admin; levers: adminState's; did: the card
  // whose action ran (its outcome shows there)
  admin: { shown: false, address: '', levers: null, error: '', did: '', result: '', txs: [], actionError: '' },
  adminBusy: '', // an Admin action in flight: its op
  // the other special keys' tabs (docs/design/roles.md): of: rolesOf's ({ [id]: { holder, pending, isHolder, isPending,
  // held, values } }); did: the card ('<role>:<action>') whose action ran; ask: the card asking before it acts
  roles: { of: null, error: '', did: '', result: '', txs: [], actionError: '', ask: '' },
  rolesBusy: '', // a special key's action in flight: '<role>:<action>'
  // the Safe tab (docs/design/safe.md): safes: base.safes()'s (null: not read); did: the card whose action ran; ask: the
  // card asking before it proposes
  safe: { safes: null, error: '', did: '', result: '', txs: [], actionError: '', ask: '' },
  safeBusy: '', // a Safe action in flight
  catalog: [],
  // the track record (docs/design/track-record.md): records() as last read (while Streams shows), the scan's step at a
  // readable pace, the open stream's key and its record() (with its pairs), the whole list asked for
  records: [],
  watchLine: '',
  recordOpen: '',
  recordDetail: null,
  recordError: '',
  recordsAll: false,
  catalogQuery: '',
  catalogCounts: null, // the Network Streams card's: { announced, hidden, matching } as the relays announce them, before any check; whole: of every relay's catalog, else of its newest pages
  sale: [], // Market › Find streams for sale: the announcements with a listing, checked
  saleRead: false,
  discovering: false,
  subscribing: '', // `${pubkey}:${stream}` in flight
  networkError: '',
  relaysError: '',
  // Base (docs/design/base.md): the status (window.satori.base()'s shape), what runs, the last action's result
  base: {
    rpc: [], rpcSetting: '', maxFeeSetting: null, maxFeeGwei: null, localFork: false, explorer: null, config: null, error: '', round: null,
    alias: { address: '', eth: null, power: null, predictionPower: null, own: null, batchesLeft: null, lowEth: false, noGas: false, preload: null },
    wallet: { address: '', eth: null, satori: null, stakedWith: null, referral: null, staked: null, inSync: null, shortfall: null, lowEth: false },
    claimable: { rewards: null, drop: null, airdrop: null, total: null }, pendingReferrer: null, inviteLink: '', lastBatch: null, lastCheck: null, nextCheck: null, checking: false,
    play: null, // 'auto' | 'manual' (the Game tab); null until read
  },
  baseBusy: '', // '' | 'refresh' | 'stake' | 'unstake' | 'claim' | 'send'
  baseDid: '', // the last wallet action ('stake' | 'unstake' | 'claim' | 'send'): where its result shows
  baseError: '',
  baseResult: '',
  baseTxs: [], // the last action's transactions: [{ label, hash }]
  sendReview: null, // Send's review step: base.quoteSend()'s { asset, to, amount, fee: { gas, about, max } }, or null
  sendQuoting: false, // the review is being read (the fee's estimate)
  baseRpcError: '',
  // the installed app (docs/design/pwa.md): status().app, status().storage
  app: { installed: false, canInstall: false, update: false, addTo: null },
  nextStepDismissed: readTime(NEXT_STEP_KEY), // Home's next-step card put away (Not now), s
  phone: false, // a phone (a coarse pointer, or a small screen): Home's hero says "Keep Satori open · " while it works
  storage: null, // { persisted, usage, quota }
  daily: null, // the phone app's daily run (src/neuron/daily.js status()), read where that app runs it: Settings' row
  version: '', // browser-<package version>+<git short sha> (main.js; Settings › This device)
  // the database (docs/design/storage.md#recovery): the name a WAL DuckDB could not replay was set aside under
  setAside: null, // the name a database file that would not open was set aside under ("Set aside and start again"), this page load
  setAsideError: '',
  keyGone: null, // this browser's own key gone, its keys sealed with it ("Import the wallet again"): { wallet, connected, unlock, from }, this page load
});

/** The state, for a screen: it is drawn again on every change. A part held by memo() or a list's rows needs its own. */
export const useAppState = () => {
  useChanges();
  return state;
};
