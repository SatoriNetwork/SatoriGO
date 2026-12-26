# Known limitations

Current, honest limitations of the wallet (v1.9.0).

Satori GO is a non-custodial multi-chain wallet. Eight coin networks and four
EVM networks ship in this version, and every one of them has had a funded send
confirmed on mainnet (item 7). Nothing below is marketing.

## Security / trust

1. **No formal external audit.** The code has had repeated internal adversarial
   review, including a security pass over the 1.3.0 changes, but not
   a professional third-party audit. It moves real mainnet funds. **Do a small
   test send before a large one.**
2. **Message signing is not origin-bound.** A malicious site can ask you to sign
   a message worded for a *different* site and reuse the signature there. The
   approval window shows the exact message, so read it. This is inherent to the
   signmessage format, which must stay byte-compatible with Satori.
3. **The Satori pool login is a signature of a timestamp, bound to nothing else.**
   Staking signs the current time with the EIP-191 prefix, as the neuron does. The
   wallet makes that text itself and shows no prompt for it. The prefix keeps it
   from being a transaction, but only the server can bind a login to itself and
   limit how long it is good for.
4. **Passwordless wallets** are a deliberate convenience trade-off: they
   auto-unlock, and sends and signatures require only click-throughs. Opt-in,
   behind an explicit acknowledgement, but for the wallets the Android app
   brings over from its old version: those start this way with nothing ticked.
   Their vault is AES-GCM under an **empty** passphrase, so anyone with access
   to the browser profile on disk can decrypt it without a password. In the
   Android app they open after the phone's own lock, and with nothing asked on
   a phone with no screen lock.
5. **Clipboard clearing is best-effort.** Copying a secret schedules a clear
   within 30 seconds, and leaving the screen that revealed it now clears it
   immediately rather than waiting the timer out. What remains: the timer runs
   in the popup, so closing the popup before it fires leaves the secret in the
   clipboard. That case cannot be fixed here. The Clipboard API only works while
   the document is FOCUSED, which a closing popup no longer is, so a
   clear-on-close handler would always fail; the real fix is an offscreen
   document, which is Chrome-only and needs another permission. OS clipboard
   history or cloud sync may also capture the value before any clear fires.
6. **Public metadata is stored unencrypted** in extension storage: wallet
   addresses, the address book, cached transaction history, approved dApp
   origins and the deposit snapshot. No secrets, but someone with disk access
   learns your addresses, balances and contacts without a password. Partly
   unavoidable, since the background worker needs addresses without an unlock.

## Chains

7. **Every network has a manually verified funded send.** The seven coin
   networks that shipped in 1.3.x were confirmed 2026-08-16; Neoxa, Ethereum
   and Epix were confirmed 2026-08-27, which is what let this release call them
   supported rather than present. Each
   was also verified for parameters, address derivation, address validation,
   balance reading, fee estimation and transaction building against live servers
   and independent sources, and the segwit signing path is proven against a real
   on-chain transaction. The funded sends were run by hand, not by an automated suite, so they are recorded here as manually verified. There is still no automated end-to-end send test on any
   chain, because that would mean broadcasting real transactions from CI. Test
   small first on any chain you have not used yourself.
8. **A script (P2SH) address is paid from Send on Evrmore only.** That is a
   shared wallet's address, and it takes EVR and assets. A site's request is
   refused one, and every other chain refuses one too: there Send pays P2PKH and
   native segwit. Taproot recipients are accepted only on
   chains where taproot is actually active. The wallet signs for no taproot or
   wrapped (P2SH) key, so coins on Bitcoin's are watched and never spent
   (item 15).
9. **Two chains have no segwit at all** (Dogecoin and WojakCoin, by their own
   consensus rules), so a bech32 recipient is refused there. That refusal is a
   safety feature: such an output would be anyone-can-spend.
10. **Some chains share address prefixes, and one check cannot see through it.**
    Bitcoin, Evrmore and Ravencoin all use WIF version byte 128, and BitcoinGold
    and Litecoin both use 176. When you import a private key the wallet checks
    that byte, but it cannot distinguish chains that share it. The check catches
    a key from another family, never one from inside the same family. The import
    screen now SAYS SO when the byte is shared: it names the chain the key will
    be imported as and the other chains that use the same prefix, so a matching
    byte is not mistaken for proof. It does not block the import, because a
    shared byte is not an error.
11. **Mainnet only in practice.** Testnet parameters exist in the source, but
    wallet creation and import are mainnet and no UI exposes a testnet toggle.
12. **Amounts in the ACTIVITY list are the one place a float remains.** Balances
    and the send path are exact: a balance travels from the chain to the screen
    as an integer count of base units, and an amount you type is converted from
    the text directly, both at the chain's own declared scale. Neither rounds at
    any size (the send path used to, silently, past about 90,071,992 coins,
    which is reachable on Dogecoin).

    What is still a number, and why it is not simply "not done yet": an asset
    amount inside a TRANSACTION arrives from the server as a JSON decimal, so it
    has already passed through a double before this wallet sees it. Carrying it
    as an integer from that point on would look rigorous while recovering
    nothing that was lost in transit. Fixing it properly needs the raw response
    text, which the Electrum client does not expose. It affects what an activity
    row DISPLAYS, never what is spent: coin selection reads UTXO values, which
    are integers and are separately verified against the chain.

    One more number by choice: a transaction proposed by a WEBSITE arrives as a
    JSON number, so that path keeps a guard and refuses what it cannot convert
    exactly rather than guessing.
13. **BitcoinGold and WojakCoin are young, thin networks** and the wallet
    marks them as such. BitcoinGold stopped producing blocks for hours at a
    time during development, which leaves a payment unconfirmed through no fault
    of the wallet. The header now reports the age of the chain tip when it goes
    stale, so a stalled chain no longer looks healthy.
14. **No inscription or token-meta-protocol support** (BGC-20 on BitcoinGold,
    or anything ordinals-based). Those balances live in an off-chain indexer, not
    in the UTXO set, so the wallet cannot see them. **Consequence you should
    know: coin selection treats every UTXO as ordinary money**, so an inscription
    held on a wallet address could be spent as an input. Do not hold inscriptions
    on a Satori GO address.
14a. **X Coin (XFER) is new here and has three limits of its own.**
    - **Lottery rewards: read and signed, with two caveats.** The chain pays a
      lottery winner to a pay-to-pubkey script of a key of the winner's wallet.
      Since 1.7.22 every X Coin key is read under that second script too, the
      address scan counts a key whose only history is rewards, and the send
      path signs those outputs (the signature was checked byte for byte
      against the X Coin node on a test key). Caveat one: the balance includes
      rewards younger than 101 blocks, which cannot be spent yet, so right
      after a win the amount you can send is lower than the balance shown.
      Since 1.7.24 a line under the balance on Home names the amount that is
      still maturing and about how long is left; the time is the block count
      at one block a minute, so it is an estimate. Every pay-to-pubkey output
      is held for the full 101 blocks, a reward or not, because the server
      does not say which is which.
      Caveat two: only keys of the recovery phrase are covered. A node that
      ran before its wallet existed pays a separate key kept in the node's
      `lottery-payout.key` file, which no recovery phrase can derive.
      Caveat three: the X Coin desktop wallet gives the lottery the next
      receive key of the phrase and can move on to another one after a
      restart, so rewards can start landing on an address this wallet has not
      derived yet (seen on a real wallet on 2026-11-18: 285,000 XFER on
      the next key were missing from the balance). Since 1.8.0 the address
      scan is repeated on every unlock of an X Coin wallet, after the first
      balance read. Between unlocks a new key is not noticed; Settings >
      Addresses > Scan for used addresses runs the same scan by hand. The
      repeat is tested with a scripted server, and has not yet been watched
      picking up a real key change.
    - **One kind of send is manually verified, two are not.** A send of XFER paid
      from lottery rewards was confirmed on mainnet on 2026-11-13
      (1.7.23), which is the pay-to-pubkey signing path. A send paid from coins
      on an ordinary address, and a send of an X Coin token, have not had a
      funded test: they use the same code as the other Ravencoin-family
      networks, and parameters, derivation, address validation, asset scripts
      and the fee policy are verified against the chain's source and live
      data. Test small first.
    - **One server.** The wallet reaches X Coin through the Satori GO gateway
      and our own node; no public server exists to fall back to. The
      chain itself depends on a single block-signing node, which is why it
      carries the young-network notice.

## Derivation and history

15. **One account per wallet.** A wallet from a recovery phrase is one account of
    it, under the chain's own purpose (BIP44 on legacy chains, BIP84 on segwit
    ones); on Bitcoin and Litecoin it holds that account's BIP44 legacy coins
    too. Within that, the
    wallet now performs a standard gap-limit scan: importing a seed looks ahead
    for receive addresses that already have history, stopping after 20
    consecutive empty ones, and Settings has a "Scan for used addresses" button
    to run it again. Coins on those addresses are found, shown and spendable.
    Since 1.7.21 the same scan also walks the CHANGE chain, which is where a
    desktop wallet of the same phrase leaves the change of every payment. Change
    addresses found in use are counted in the balance, spendable, and listed in
    Settings as "Change address"; they are never offered for receiving, and
    this wallet still returns its own change to your first address.
    On Bitcoin and Litecoin the scan also looks at the BIP44 legacy addresses,
    whose coins are counted and spendable. On Bitcoin it also looks at the
    wrapped segwit (BIP49) and taproot (BIP86) ones: this wallet cannot sign for
    them, so their coins are in no balance and no send, and Home says how much
    is there.
    On a wallet from before, that scan runs by itself at unlock until every read
    has answered: an unused wallet asks about 100 on Bitcoin and 60 on Litecoin,
    one after another, which took one to two minutes when measured. A lock or a
    closed popup keeps what was answered and the next unlock asks the rest; an
    address answered empty is not asked again by that scan, only by the one
    Settings runs.
    A wallet of words that comes out of a backup file runs it once more when it
    is next opened, every address of it, as coins may have arrived on later
    addresses since the file was saved. An account removed from the end of the
    list comes back with it if it was ever used. EVM accounts are not part of
    this: one first used after the file was saved is found by "Discover accounts"
    in the wallet list.
    When an account has history, the scan also asks about the next one
    (`.../1'/...`), up to 20: each with history becomes a wallet of its own,
    "Account 2" and on, under the same heading in the wallet switcher, where
    "Add account" also makes the next one, once the last one has history, so a
    later scan finds every account. On a chain whose rewards go to a
    rotating key, the scan each unlock runs does not look for accounts; the
    button does.
    What is still NOT discovered: an account behind one that was never used; on
    Litecoin, the wrapped segwit and taproot addresses; and on any chain but
    Bitcoin and Litecoin, a purpose other than the chain's own. The scan reports
    when its answer is only a lower bound
    (addresses it could not read, or a run that hit its ceiling) instead of
    claiming there is nothing more. The ceiling is 500 addresses on each
    receive and change chain.
16. **A BIP39 passphrase is stored with the wallet, so it buys less than one
    kept outside.** You can now set a passphrase when you CREATE a wallet as
    well as when you import one. It is off by default, behind an explicit
    opt-in, must be typed twice, and the recovery-phrase screen stops calling
    the phrase your only backup once you set one. What it does NOT give you is
    deniability: the passphrase is stored encrypted alongside the mnemonic under
    your wallet password, so anyone who can open the vault sees both. A
    passphrase you keep in your head and out of the wallet is a different, and
    stronger, thing. There is also no in-app way to read a passphrase back: the
    reveal screen returns the recovery words only, by design, so a forgotten
    passphrase cannot be recovered from the wallet even with your password.
17. **Transaction history is capped at the newest 2000 entries per address.**
    Extension storage is a shared 10 MB budget, and an address with tens of
    thousands of transactions would exhaust it and freeze the cache. Balances are
    unaffected: they come from the server, not the cache. The Diagnostics screen
    in expert Settings shows current storage use.
18. **Some servers refuse very large addresses** with "history too large". The
    wallet now says so instead of showing an empty list, but it cannot work
    around it: that address's history is unavailable from that server.
    On a chain only the Satori GO gateway serves, a payment whose own
    transaction, or one it spends from, is too big for the gateway to send
    (over 1 MiB) counts in the balance but is missing from Activity, which says
    it is incomplete.
19. **Fee estimation is server-reported, then clamped per chain.** It is not a
    mempool-aware fee market. Several chains return the same figure for every
    target, so no fast/normal/slow choice is offered there, and at least three
    chains report estimates *below* their own relay floor, which is why the floor
    comes from the chain parameters instead.

## Satori Network features

20. **Pool staking is an off-chain registration, on Base.** Joining or leaving
    signs in to network.satorinet.io and registers your Base address as a lender.
    **No funds move, no gas is paid and your SATORI never leaves your wallet.** The
    wallet cannot verify the pool's behaviour or your rewards; it shows what that
    server reports. Pool staking on Evrmore has ended and SATORIEVR is the old
    token. Claiming rewards is a real Base transaction: it pays a network fee in ETH
    from the claiming address, and the wallet shows the amount the contracts report.
    Rewards history per day is worked out from Satori's public audit files, which
    are downloaded whole (about 0.7 MB a day) when you open that screen; it is not
    on-chain, and the screen says so when it differs from the contract's total. It
    starts at 2 Nov 2026, the first day of the Base drop. Claims listed there come
    from this address's Activity, so the old Evrmore key's claims are not listed.
    SATORI held on-chain by a neuron's stake or delegation stays locked until that
    ends: the wallet shows the lock and refuses to send, but it cannot end a
    delegation. That is done in the neuron.
    To show what is waiting, opening Base sends the account's address to that server,
    whether or not it holds SATORI. A seed wallet also sends the Base address of its
    Evrmore key, at the same index as the account, where rewards earned on Evrmore
    may sit. Claims from that address and moves off it are not listed in Activity.
21. **The Satori Network tab reports, it does not verify.** Its figures come from
    satorinet.io, are cached briefly, and a failing endpoint leaves its own tile
    showing "n/a" rather than blanking the screen. Nothing there is cross-checked
    against the chain. That is the extension's tab. **In the Android app the tab
    is the website app.satorinet.io itself** (see PRIVACY.md), with two limits:
    - Its first load downloads about 24 MB, mostly the relays' list of streams. A
      later one asks only for what was announced since: about 0.4 MB within 6 hours
      of the last and about 2 MB after, plus the site's own files when it has
      changed (measured 2026-12-23 in Chrome at a phone's width, not on a phone).
      It loads the first time the tab is opened after the app starts.
    - Android never grants the site persisted storage, so it may clear what the
      site keeps when the phone runs short of space. Connecting again brings back
      the same alias and Nostr key, not the history and models it had.
22. **Assets are Evrmore-only, and there are two unrelated kinds of staking.**
    Five of the eight UTXO chains have no asset layer at all, and the wallet says
    so rather than showing an empty asset list. (Neoxa has one, but the wallet
    cannot read it until its server is live, item 35.) *Pool* staking has ended
    (item 20). *Native* staking is a different feature on a different
    family: it exists only on an EVM chain whose registry row declares it, which
    today is Epix alone, and the wallet offers no Stake action anywhere else.
    Both are gated on a capability, never on a chain name, so a chain that gains
    either gets it by adding a row.
    - **Native staking figures come from the chain's LCD and can lag a block or
      two.** Staked amounts, unbonding entries and above all pending rewards are
      read from the chain's Cosmos REST endpoint, which indexes slightly behind
      the head: right after a stake, unstake or claim the numbers on screen can
      still be the previous block's. They catch up on the next refresh. Amounts
      that go INTO a transaction are not taken from there: the unstake and move
      amounts are read from the staking module itself at the moment the action is
      built, so a figure that is one block stale can never become the amount that
      is signed.
    - **Rewards are shown, not compounded.** Claiming withdraws the pending
      rewards to the account; the wallet does not restake them for you, and it
      has no automatic or scheduled claiming.
    - **An Activity row says which validator only once the wallet has read the
      transaction itself.** The chain's history source reports a staking
      transaction without its instructions, so the wallet reads the transaction
      from the chain to find out what it did, and remembers the answer. A
      staking action you make in the wallet is labelled at once. One that the
      wallet cannot read right now (the chain unreachable at that moment) is
      still listed, without the label, and is labelled on a later refresh. The
      validator's name comes from the chain's validator list; before that list
      has loaded, the row shows the validator's address instead.
    - **Unbonding cannot be cancelled from the wallet.** The chain supports
      cancelling an unbonding entry, and Satori GO does not expose it yet. Once
      an unstake is confirmed, the coins are locked for the chain's unbonding
      period (21 days on Epix today) and the wallet offers no way to reverse it.
    - **A validator's behaviour is not verified.** The commission, voting power
      and jailed flag are what the chain reports. A validator can raise its
      commission, be jailed, or be slashed after you stake with it, and the value
      of a delegation moves with that. The wallet reports; it does not advise.

## Wallet behaviour

23. **The browser extension's deposit notifications watch only each wallet's
    primary address**, and the poll is skipped while a wallet window is open, to
    avoid competing with the foreground for the server connection. Funds arriving
    at a secondary address raise no notification, though the balance still shows.
24. **The browser extension's notification latency** is up to about a minute, and
    only while the browser is running. (The Android app's notifications are
    item 50.)
25. **USD prices are third-party and incomplete.** They come from the Satori GO
    gateway, which reads CoinGecko and SafeTrade on its side; the wallet itself
    contacts no exchange. A ticker the gateway has no source configured for
    still has no price (SATORIEVR, the old token on Evrmore, has no market and
    shows no fiat value), and a ticker missing from one answer keeps the value
    already on screen rather than blanking. Balances are unaffected either way;
    only the fiat figure is missing. The gateway is a single point of failure
    for prices: while it is unreachable, no price refreshes.
26. **WojakCoin's explorer link is verified by a human, not by this project's
    tooling.** Its host answers 403 to automated requests, including a real
    headless browser, so the URL format was confirmed by a person opening a
    transaction page. Every other chain's explorer was verified here against a
    live transaction.
27. **The native coin and SATORIEVR cannot be removed** from the Evrmore asset
    list. The native coin pays every fee, and SATORIEVR is the asset this wallet
    exists for.
28. **The toolbar popup cannot be dragged.** The browser pins it under the
    extension icon, which is why there is an "open in a separate window" button.
    **A password-protected wallet must be unlocked again in that window**: each
    browsing context decrypts its own copy of the key in memory, and keys are
    deliberately never shared through the background worker.
29. **Popup height** is capped at 600 px by the browser; the layout targets
    400 x 620 and clamps to the available height.

## Platform

30. **Firefox MV3 works but has no automated smoke.** The Firefox build has a
    real Gecko manifest with an event-page background rather than a service
    worker, `strict_min_version` 128.0 chosen from verified compatibility data,
    and it declares that the wallet collects no data. `addons-linter` passes with
    zero errors, and the build installs as a temporary add-on on real Firefox.
    A full release has been clicked through manually on Firefox. What is
    missing is an **automated** Firefox end-to-end gate: the Chrome live and dApp
    smokes remain the only automated ones, so Firefox regressions rely on manual
    re-testing.
31. **Firefox host permissions can be revoked per site.** A revoked host makes
    only that host's requests fail: prices and the Satori tab render "n/a" and a
    pool join surfaces an error, none of which crash or retry-loop. Balance reads
    use the Electrum protocol over `wss:`, gated by CSP rather than host
    permissions, so they keep working regardless. There is no permission-request
    UI.
32. **The Firefox deposit-poll gate uses a different mechanism than Chrome**,
    because Firefox lacks the API Chrome uses to detect an open wallet window.
    It is a connection-contention optimization, not a security control. Worst
    case: a notification is delayed. No funds are affected.
33. **The dApp approval window shows no standing connection state.** Every
    screen of the wallet itself now shows one: the wallet, Activity and Settings
    tabs with a label, and the narrower screens (Send, Receive, transaction and
    asset detail, staking, the address book, every Settings sub-screen) with a
    dot, because at 400 px wide their header slot is about 40 px and a labelled
    pill clipped "Synced" down to "Sy". Hovering it, or a screen reader, gives
    the full state, and all of them derive from one function so they cannot
    disagree. The approval window is the exception and stays one on purpose: it
    is a separate surface that never loads the wallet store and opens its own
    connection, so this indicator would report the state of an empty store,
    which is worse than none in the window where you authorise a transaction.
    It reports connection trouble in its own words instead, but only when you
    act, so an offline wallet is not visible there until you try.

## Connectivity

34. **Ravencoin reaches the chain only through the Satori GO gateway, and has no
    fallback.** In a release build every chain's server connections go through
    the gateway, one host, with our own node behind it rather than contacted
    directly, and each chain keeps its usual public servers listed behind the
    gateway as the fallback, so an outage there costs it the gateway and nothing
    more. Ravencoin has none, and that is deliberate: every generally available
    Ravencoin server runs plain upstream ElectrumX, which rejects the asset
    calls this wallet depends on, so a mid-failover reconnect onto one would
    silently report wrong asset balances and history instead of failing. While
    the gateway is unreachable, Ravencoin is offline: balances do not refresh
    and sends cannot be built. The gateway row in Settings > Network cannot be
    removed; adding your own Ravencoin server there is the only fallback
    available today.
35. **Neoxa reaches the chain through ONE server, which is not ours, over a
    hop that is not encrypted.** Neoxa carries the Ravencoin asset protocol, so
    it needs an asset-aware server: a plain one answers the first call and then
    fails every asset call, which is worse than none. There is no public
    asset-aware server to borrow (the project publishes a Blockbook indexer and
    an asset API instead, and the host named `electrum.neoxa.net` answers on no
    Electrum port), so like Ravencoin it is wired to the Satori GO gateway alone,
    with no fallback (item 34).

    The server behind that gateway route was supplied by a third party rather than run
    by the project. It was probed before it was trusted: it reports Neoxa's own
    genesis hash, so it is not the wildcard host that answers Neoxa hostnames
    with Bitcoin, and it answers the asset dialect including the asset-scoped
    balance reads. It also offers no TLS port, which was established three ways
    (a port sweep, an attempted Electrum handshake on the only other open port,
    and the server's own advertised service list), so the gateway's hop to it is
    plaintext across the internet.

    What that does and does not mean: nobody on that path can forge a signature,
    and none of them can make this wallet accept a bad broadcast, because the
    wallet compares the answer to the transaction id it computed itself. They
    can lie about a balance or a history, and with no fallback there is nothing
    to cross-check against. This was accepted knowingly (2026-08-27) while
    an SSL port is requested from the operator.
36. **Neoxa and BitcoinGold share an address prefix, and no check can see
    through it.** Both use base58 version byte 38, so a Neoxa address and a
    legacy BitcoinGold address are indistinguishable strings: pasted into the
    wrong network's send screen, either is accepted as well-formed. This is
    unlike the shared prefixes in item 10, which affect only key import. Three
    things limit it: BitcoinGold hands out native segwit addresses, so its
    legacy form almost never appears; the two chains derive different keys from
    one recovery phrase, so no wallet holds both silently; and coins sent this
    way are not destroyed, since the recipient's key controls that address on
    either chain, though recovering them means importing the key by hand. Check
    the network before you paste.

37. **WojakCoin reaches the chain WITHOUT the gateway, so it does not get the
    privacy the other networks do.** Its operator rate-limits our gateway's
    address: from that one address a plain `server.version` is answered with
    ElectrumX's `excessive resource usage` before the session does any work.
    That is the per-source limit working as intended rather than a fault, and
    our design is what trips it, because every wallet reaches a network from
    the gateway's single address and a small public server sees one IP behaving
    like a crowd. It is not stable either: measured on 2026-08-28, one of the
    two hosts refused while the other answered, and twenty minutes later both
    refused.

    What this costs you: WojakCoin works, because the wallet falls back to
    connecting to its public servers directly from your own browser, which is
    the same path it used before the gateway existed. What is lost is the
    privacy benefit, since those servers see your address and your IP. Every
    other coin network prefers the gateway and only falls back on an outage.

    Two fixes are in motion. The operator has been asked to raise the limit for
    the gateway's address, which would restore the bridge as it stands. And our
    own WojakCoin node is being stood up, which removes the
    problem rather than negotiating with it: our own server behind the gateway,
    the way Evrmore and Ravencoin already work, with no third party's per-source
    limit in the path. It goes in once it has finished syncing. Until one of
    those lands, this is where WojakCoin stands, and it is written down rather
    than left for someone to infer from a listing that promises otherwise.

## Not implemented (ideas, not promises)

38. **Bitcoin BLAKE2b is new and thin, and its replay protection is one-way.**
    The chain is Bitcoin's history under the Knots BLAKE2b proof of work, with
    little mining power behind it, one public Electrum server (Fulcrum, reached
    only through the gateway bridge: it has no browser-usable listener), one
    thin price source (the NonKYC market, still listed there as BTCB2/USDT).
    The wallet shows the ticker XBT, which the exchanges have moved to; note
    that some older exchanges use XBT for Bitcoin itself. Every send
    the wallet makes there is signed with SIGHASH_UNIFIED, so it is invalid on
    Bitcoin; but a Bitcoin spend of a pre-fork coin, from any wallet, also moves
    the BLAKE2b twin of that coin until the BLAKE2b side has been sent to
    yourself once.

39. **Monero scans only while the wallet window is open, and received Monero
    is spendable only after 10 confirmations.** (Funded sends both ways were
    confirmed on 2026-10-02.) Monero locks every new output, the
    change of your own send included, for 10 blocks, about 20 minutes; until
    then Home shows the amount as "unlocking". Reading a Monero balance needs the view key, which
    stays in the open wallet window, so the browser extension has no desktop
    notifications for incoming Monero and a long-closed wallet catches up when it
    is opened. The
    scan is bounded by the restore height: a wallet imported without its real
    creation date, or a phrase used with Monero elsewhere before, scans from
    that point and costs about 24 KB and a fraction of a second per block. The
    Monero engine is a WebAssembly build of the official Monero code
    (monero-ts), which needs 'wasm-unsafe-eval' in the extension's CSP and adds
    about 3.6 MB to the package.

40. **Zcash is transparent-only.** (Funded sends both ways were confirmed
    on 2026-10-02.) The wallet shows one t1 address per phrase and watches at
    least twenty on each of the receive and change chains, so a balance on it is
    public, like Bitcoin. Shielded pools and
    unified addresses are not supported: a u1 recipient without a transparent
    part and a zs1 recipient are refused, and a coinbase (mining) output in the
    watch set is shown but can never be spent from this wallet, which is the
    protocol's rule. The address scan looks further by the same gap of 20: it runs
    by itself at unlock until all its reads answer (not at all for a phrase made
    here), has no button in Settings, and on an unused wallet asks about
    340 history reads, because the gateway answers history one address and 200,000
    blocks at a time. It asks eight a second, under the gateway's limit, so it
    takes about 45 seconds; cut short by a lock or a closed popup, it goes on at the
    next unlock past what was already answered. Activity still lists only
    /0/0 and addresses that hold, or have held while watched, a coin. Reads and sends go through the Satori GO
    gateway to public lightwalletd servers, which therefore see the wallet's addresses. The
    browser extension has no desktop notifications for incoming Zcash.

41. **Bittensor shows only the sends made from this wallet.** (Funded sends
    were confirmed on 2026-10-02.) The balance is always read from the network,
    but incoming transfers are not listed: v1 records local sends and links to
    the full history on taostats.io. Staking, delegation and the Bittensor EVM
    layer are out of scope. Sending is blocked with a notice if the network
    changes its transaction format before the wallet is updated; balance and
    receive keep working. That happened once: the network's runtime 502 added
    an extension, `CheckPqBinding`, which blocked sending in 1.8.0; this
    version knows it. No funded send has been made on runtime 502. The browser
    extension has no desktop notifications for incoming TAO.

42. **window.ethereum is new and has had no funded test on mainnet yet.**
    A transaction a site requests is simulated before it can be confirmed. The
    approval names the ordinary token calls (a transfer, an allowance, an
    approval for a whole collection) and warns when an allowance is unlimited.
    For any other contract call the wallet cannot tell what it does: it shows the
    recipient, the amount, the size of the calldata and its first four bytes, not
    a decoded description. Typed data is shown as raw JSON with a warning when it
    looks like a token permit. A site you have connected gets the same account
    again without a new approval window; to give it a different account,
    disconnect it in Settings > Connected sites first. Turning Default browser
    wallet on or off applies when a page is reloaded. `eth_sign`, contract
    deployment and adding networks the wallet does not know are refused.

43. **The in-wallet swap reaches Uniswap v3 pools only, and has had no funded
    test on mainnet yet.** It is offered on Base, Ethereum, BNB Chain and
    Avalanche. The wallet does its own routing: the direct pool, or two pools
    through the chain's wrapped coin or its main dollar token (USDC, or USDT on
    BNB Chain). Liquidity that exists only on Uniswap v2, v4 or UniswapX, or on
    another exchange, is not reached, so a better price may exist elsewhere and
    some tokens have no route at all. Swaps are exact-input only (you choose
    what you pay, not what you receive). A token that takes a fee on transfer is
    refused by the simulation. A token that requires its allowance to be reset
    to zero before it can be changed (USDT on Ethereum) can refuse the approval
    when an older, smaller allowance to the router is still in place. Swapping a
    coin for its own wrapped token is not offered. The price impact is measured
    against the pool's own price, not against the wider market: a pool that is
    itself mispriced reads as no impact. The "least you receive" protects
    against the price moving between review and confirmation, up to the
    slippage you chose, and the swap fails (the fee is still paid) when it
    cannot be met. Token names found by search come from a public token list;
    the symbol and decimals shown are then read from the contract itself.
    On Ethereum and BNB Chain a pending swap is public before it confirms, and
    trading bots can move the price against it, up to the slippage chosen; the
    wallet says so there and offers no slippage above 1%, but it does not send
    swaps through a private relay. The quote, like a balance, is what the
    network node reports: a node that understated it would set the minimum too
    low. A quote's reads are packed into single requests through the
    standard Multicall3 contract (read only, never sent a transaction), so a
    token whose own code fails badly enough to sink the packed read gets no
    quote. The deadline is counted from the chain's clock, and a reviewed swap
    has to be priced again after two minutes. An approval that is confirmed and
    then not followed by its swap leaves Uniswap's router allowed that exact
    amount and no more. Where a token supports a signed permit (EIP-2612, with
    a domain version of 1 or 2 that matches what the token publishes), the
    wallet asks first, and on a yes the allowance is signed before the review
    opens (the review needs it to simulate the swap) and sent inside the swap,
    so there is one transaction. That yes is a button, not the password: the
    signature allows only Uniswap's router, only that exact amount, for 20
    minutes, and updating the price of a reviewed permit swap signs a fresh one
    without asking again; a token without one, with its own permit dialect,
    or an account the token treats as a contract wallet (an EIP-7702
    delegation) gets the two-step approval instead. The wallet cannot tell whether a token it does not
    vouch for can be sold again after it is bought. The wallet's own swap fee
    is 0 and switched off in this build; the code for it is present (the fee
    would come off the token received, through the router's own fee call,
    which caps it at 1%) and SATORI bought on Base is exempt from it.

44. **NEB is weeks old, and sending it from this wallet has had one funded
    test.** The transaction format was checked against several hundred real NEB
    transactions and the address derivation against the NEB project's own
    wallet, and on 2026-12-14 NEB was received and sent with Satori GO.
    That is a single test on a young network whose rules still change at
    announced heights, so start with small amounts. The address of a wallet made from a recovery phrase comes from
    Satori GO's own derivation (SLIP-0010 Ed25519, coin type 5129538): the NEB
    project's wallet has no recovery phrases, so it opens that address only
    from the secret key Settings can show. One address per wallet. One payment
    at a time: the network refuses to spend an unconfirmed output, so Send
    waits for the last payment's block, and for up to an hour when the answer
    to a send was lost on the way. Mining rewards cannot be spent for 100
    blocks. One payment holds at most 255 outputs, so a wallet that received
    more than that (a miner's) empties in several payments. Closing a key,
    attaching it to a post-quantum key and multisig are not offered, and an
    address that other software closed or attached cannot be sent from here.
    Payments to post-quantum addresses (neb1q...) work only once the network
    reports them active. Balances come from the gateway's NEB node and
    Activity from its history index: when the index is behind, the balance is
    still current and Activity says so. There is no public block explorer to
    link to. The price comes from a single exchange.

45. **Block Zero is young, and has had one funded test.** It is a 2026
    Bitcoin Core fork with a short history, and it is reached only through the
    Satori GO gateway and the one server behind it: the project runs no public
    Electrum server, so when the gateway cannot reach it, Block Zero shows as
    offline. There is no market price for BLOZ, so balances show without a
    fiat value. Addresses are native segwit (bz1q...) at m/84'/1112297306'/0'/0/i:
    the project registers no coin type and its own wallet has no recovery
    phrase, so the coin type is Satori GO's own choice. On 2026-12-18
    BLOZ was received and sent with Satori GO; mining rewards paid to a
    wallet address have not been tried. Start with small amounts.

46. **The released browser extension (1.9.1) keeps and shows less than this app
    does.**
    - A backup file it saves holds your wallets alone, and a file saved here and
      restored into it brings your wallets alone: no shared wallet of either
      kind, no payment under way, no payment channel and none of what the old
      version kept of shared wallets and channels. So a file it saved does not
      bring them to a new or emptied phone. A phone that still has them keeps
      them when such a file is restored on it.
    - Account 2 and up of a Bitcoin-family phrase open there on Account 1's
      address and coins, under their own names, and a send from one spends
      Account 1's coins.
    - Coins on Bitcoin and Litecoin legacy addresses, on Ravencoin addresses
      under Bitcoin's path (m/44'/0'), on Receive addresses past the 100th and
      on Zcash addresses past the first 10 receive and 5 change ones are not
      shown there, and cannot be spent there.
    - So keep a backup file that this app saved.
    - Without one, some can still come back from the relays: payment channels
      with their latest payments, and Evrmore shared wallets, without their
      names, with their payments under way. Not an Evrmore shared wallet of the
      old version before a member has opened Shared wallets with it in this app,
      not a payment that waited on one there before the member who proposed it
      has opened that shared wallet in this app (or a member has signed it or
      said no to it here), not a payment channel of the old version before the one
      who pays into it has opened Payment channels in this app, and not one on
      another of the wallet's keys than its first. No end is set for how long: the
      app puts no expiry on what it tells the relays, and the relay setup that
      Satori publishes (SatoriNetwork/satori-relay, strfry.conf) drops none of
      it for its age. Nothing promises that a relay runs that setup or keeps
      anything. A shared wallet on an EVM network shows again, without its name,
      where Safe's service names it for your account.
    - Installing 1.9.1 over a build of this code loses none of this: what it
      does not show is there again after updating.

47. **A coin send whose answer was lost, refused at the next press by another
    server that has not seen its coins, counts as not sent**, though the first
    server may have passed it on (on Base the account's nonce holds it).

48. **Updating from the old version (the Satori app for Android) does not bring
    everything with it.**
    - Its address book is not brought over.
    - A member of a shared wallet who is still on the old version does not see what
      is made or signed in this app, and this app does not see what they make or
      sign there. Every member has to update.
    - The same goes for the two sides of a payment channel. Who is still on the old
      version sees no channel opened in this app and no payment made in it. This
      app sees of theirs only what the old version had on this phone when it was
      updated. Pay through a channel only once the other side has updated.
    - A shared wallet or payment channel of the old version made with the key of an
      address more than 20 after the last one the wallet has here is said to be of
      another wallet. Tap New address on Receive, then open Shared wallets or
      Payment channels again, until it is listed.
    - Coins on a Receive address that comes after 20 or more unused ones in a row
      are not found by the scan (item 15). Each tap of New address on Receive
      reads one more address: tap until the one with the coins is reached. Tapping
      never reaches a Ravencoin address under Bitcoin's path (m/44'/0'), which some
      other wallets use: for coins on one, open the same words in a wallet that
      uses that path.
    - Home's line that a wallet was used on Evrmore or Ravencoin too looks only at
      its first addresses there, so no line does not mean nothing is there. Open
      the wallet on that chain to see.
    - On a phone set up from a backup or copy of another, the old version's keys
      cannot be opened. Add the wallets with the words or keys you wrote down.
    - The app password does not keep the old version's wallets from someone who
      can unlock the phone: **Forgot your password?** brings them in again after
      the phone's own lock, and a phone with no screen lock keeps them from
      nobody. The old version's files are never deleted, so that no key can be
      lost.
    - When **Forgot your password?** brings them in, the other wallets the app
      password locked leave the app. They stay on the phone, still locked, but no
      screen opens them. One of the same words (with no passphrase) or the same
      key as a wallet that came in can be added again from it. The rest need their
      words or key, or a backup file saved before then (one saved under that
      password asks for it, or for its recovery code).
    - Not only after an update: the relays give at most 500 messages at once. When
      more than that has been sent to a wallet, a shared wallet somebody has just
      made with it may not be listed, nor a payment channel from a payer none of
      whose channels you keep. Both lists say so. A shared wallet made here from the
      same keys and the same number that must sign is the same one. A channel is listed
      once its payer makes a new payment on it, which comes before what was sent
      until then. Sending an earlier payment again does not bring it forward.

49. **A shared wallet (Safe) does not show or sign everything here.**
    - A token that is not on this wallet's own list is not shown among what a
      shared wallet holds, unless a waiting payment names it. Add the token to
      your wallet to see it.
    - A signature of an owner that is itself a contract (another shared wallet,
      for one) cannot be checked here: it is not counted, and such a payment
      cannot be passed on as text when no other owner signed it. An approval
      that owner gave on the chain is counted.
    - This app signs and sends only for Safe's own contracts of versions 1.3.0,
      1.4.1 and 1.5.0, and only payments of the coin or of a token, and
      rejections. Another version is only shown, and not all of it may be: what
      can spend from it without a signature (a module) may not be named. A
      payment that runs another contract's code, pays a fee out of the shared
      wallet, changes the shared wallet itself, lets another spend its token,
      calls a contract for anything else or pays the zero address is only shown
      too.
    - Safe's own list may be short of a payment or a signature made here when its
      server does not answer: this phone keeps it, and the text or QR carries it.
    - Of two payments with the same number only one can ever be paid. Before a new
      one is signed Safe's list is asked again, but two owners who sign within the
      same seconds, or pass payments by text alone, can still give two payments one
      number. Where both are read, the page shows both until one is paid; then the
      other leaves the list, and no history of it is kept here. A new payment can
      also be given a number already taken when Safe's server does not answer as
      it is signed: the number is then the next free one this phone knows of, and
      the app may say only after signing that the server did not answer. It can
      happen too when more than 50 payments wait on Safe's list, or one of them
      carries more than 128 KB of data: the app does not read them all, and the
      page says that some are not shown.

50. **The Android app's notifications do not tell everything, or at once.**
    - The phone looks about every 15 minutes. Android runs it less often while
      the phone sleeps or when Satori has not been opened for days. After a
      forced stop in Android's settings it does not look until the app is opened.
    - Monero is not watched.
    - On EVM networks a token that is not yet on your wallet's list is not told.
    - On Bitcoin, money that comes to the wrapped segwit (BIP49) or taproot
      (BIP86) addresses of your words is not told.
    - On Bitcoin and the other networks of its kind, a wallet with a password of
      its own is watched at its first address only, until you open it with the
      switch on. An address there with more history than its server will list is
      not watched.
    - Zcash is told only once it is in a block.
    - For TAO there is no list of what came in, so a notice says how much the
      balance rose since the last look. What was sent in between is taken off,
      and where nothing is left over there is no notice.
    - Money paid into a shared wallet is not told, only that a payment of it is
      to be signed or was signed. Safe's service is asked about a shared wallet on
      an EVM network at most once every 3 hours, so that notice can be hours late.
    - A shared wallet on Evrmore is watched only once Shared wallets has listed it on
      this phone and, where somebody else added you to it, once you keep it there.
      What a member signed before you turned the notices on may not be told.
    - A notice can still come of what you have already read of a payment channel
      or a shared wallet: if it came onto the page while the app was behind
      another app, as the result of a payment you just sent can; if you closed
      the app, opened it again and read something else of the kind before the
      phone had looked; or if the payer's message of a channel nothing is paid
      on yet was found only by the search for channels others opened.
    - What a page has drawn counts as read, also what is further down than you
      have scrolled, so no notice of it comes afterwards.
    - A very big wallet on a slow server can take longer to read than one look
      has. What came in since the last look that got through is then told late,
      by the next one that does.
    - The server takes only so many questions a second from one internet
      connection, so a look at a wallet of many accounts goes more slowly: about
      12 seconds for 21 accounts on the six EVM networks, and half a minute for
      42. Its notices are not put off for that. Only where the server goes on
      refusing, as other use of the same connection can make it, is something left
      to the next look: after a few seconds of it a payment's notice, after 20
      the accounts not yet read.

51. **Payment channels, in the Android app, need looking after.**
    - What was paid to you waits in the channel until you claim it. Claim it before
      the lock ends: from then on the payer can take back all that is still in the
      channel, what they paid you included. With notifications on, the Android app
      tells you to check a channel once the list in Payment channels would call for
      the claim. That comes one time, once more 3 days before the lock ends (3 x
      1440 blocks for a lock counted in blocks) where the first came earlier and
      something is still to be claimed, and again only after a new message from the
      payer. Do not count on it. The phone looks about every 15 minutes at best,
      and a phone asleep for days is promised nothing. A channel is watched only
      once Payment channels has listed it on this phone and, where somebody else
      opened it, once you keep it there. A channel you have hidden is not watched.
      Of a payment the phone has not taken in yet it goes by when the payer's phone
      says it was written, so one whose clock is more than an hour slow can be
      missed. And the notice can come with nothing left to claim.
    - Anyone who has your key can open a channel to you. The list shows those apart,
      under your own, until you tap Keep on my list or claim from one. Until then
      no notice comes of one, not even when to claim. What is paid to you there is
      yours to claim, kept or not.
    - On a new phone set up from the recovery phrase alone, every channel that pays
      you stands there again until you keep it. A backup file brings back which you
      kept, unless it has no app password and is added to a phone that has wallets.
    - When many are opened to you, not all of them are looked up at once, nor is there
      room for all of them on the phone: in each wallet, on each network, those you
      have not kept take 2 MB at most, about 2,000 of the usual size, 900 bytes. The
      list says how many are not on it, and how many took too long to read. To make
      room, hide those you do not know, as hidden ones go first: at the next look one
      that was left out comes back from the relays, if its message is among the 500
      they give at once (item 48). Then keep it, as one you hid can come back too, no
      longer hidden, and take its place.
    - On Evrmore anyone can send EVR or assets to a channel's address. They become part
      of the payer's money there, and whoever sent them cannot take them back. When
      there are many assets, the fee can be more than what comes back, and your wallet
      pays the rest. The review shows the fee before you agree.
    - Each amount's lock runs from its own block. If you take your money back soon
      after its lock ends, what was sent to the channel later is left out.
    - On Ravencoin a channel holds RVN only. An asset sent to a channel's address
      there is lost.
    - Pay from one phone at a time. Where two phones with the same recovery phrase
      pay on one channel while the relays are out of reach, only the larger payment
      counts, and nothing tells you that the other did not arrive.
    - A claim made while not every relay answered, or while the network did not say
      how far an asset can be split, can take less than the last payment made on the
      channel. Its review says so before you agree. The rest is not lost. It is back
      in the channel, under Left to pay, but nobody is told, and it has to be paid again. On a
      channel that takes no more payments it is under Left in the channel, and paying
      it again takes a new channel.

52. **Safe's service takes only so many requests from one internet address
    (shared wallets on EVM networks).**
    - It takes 5,000 in 30 days. While notifications are on, the Android app asks
      it about a shared wallet as often as every 3 hours, which is 240 in 30
      days, and the shared wallet screens ask as well.
    - Phones on one mobile carrier can share an address. About 20 shared wallets
      with notifications on, one counted for each phone that watches it, can use
      the 5,000 up between them. The screens then say that Safe's service is taking
      no more requests from this internet connection for now.
    - This app uses the service without a key, which Safe offers for trying it
      out, so Safe may lower the limit or ask for a key. Shared wallets then
      still work by address, and payments by text or QR code.
53. **Bringing SATORI from your Evrmore addresses, in the Android app, looks only
    at the addresses the app knows.**
    - It is offered on a Base account made from a recovery phrase, for the
      Evrmore addresses of that phrase.
    - An Evrmore wallet never opened may have more addresses. They are found when
      you open it, and the app says so until then.
    - An address past the gap the scan stops at (item 15), or of a wallet you
      removed, is not looked at. The one that goes with the account always is.
    - The account pays the network fees in ETH.

Paying P2SH addresses on chains other than Evrmore, taproot key ownership, inscription and BGC-20
awareness, gap-limit address discovery, BIP39 passphrases at wallet creation,
QR-code scanning, 24 h price change, an in-wallet asset explorer,
hardware-wallet support, and an automated Firefox end-to-end suite.
