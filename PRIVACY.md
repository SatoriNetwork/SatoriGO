# Privacy Policy: Satori GO

**Last updated: 24 December 2026**

Satori GO is a non-custodial multi-chain wallet distributed as a browser extension.
This policy describes exactly what data the extension handles, what leaves your
device, and who can see it. It also covers what only the Satori app for Android
does, which holds the same wallet: [shared wallets on Evrmore and payment channels](#5-message-relays-only-for-shared-wallets-on-evrmore-and-for-payment-channels-in-the-android-app),
[the Satori tab](#the-satori-tab-the-satori-app-for-android-only),
[Notifications](#notifications-the-satori-app-for-android-only) and
[Phone data](#phone-data-the-satori-app-for-android-only).

Every statement below was checked against the source code, which is public at
<https://github.com/SatoriNetwork/SatoriGO>. You can verify all of it yourself.

## The short version

- **We do not collect anything from the wallet.** Satori GO has no accounts, no
  sign-up, no analytics, no telemetry, no tracking, no advertising, and no cookies.
  We keep no database of its users and nothing you do in the wallet is tied to an
  identity. Phone data, in the Android app, is apart from the wallet: it sends your
  phone's location to your own neuron. It is off until you turn it on, and what our
  servers keep for it is listed in its section. Shared wallets on Evrmore and
  payment channels, in the Android app, leave sealed notes on [message relays](#5-message-relays-only-for-shared-wallets-on-evrmore-and-for-payment-channels-in-the-android-app),
  two of them ours. The Satori tab, in the Android app, is a part of the app itself:
  turned on for an account, it registers with our Satori Service and publishes what
  it predicts, once a day also while the app is closed, as
  [its section](#the-satori-tab-the-satori-app-for-android-only) says.
- **Your keys never leave your device.** Your recovery phrase and private keys are
  stored only on your own computer, only as AES-256-GCM ciphertext, and are never
  transmitted anywhere: not to us, not to a website, not even to the extension's
  own background process. In the Android app, turning Satori on for an account makes
  two other keys from that account's key and keeps them on the phone for the
  [Satori tab](#the-satori-tab-the-satori-app-for-android-only).
- **For the wallet we run a relay**, described in full below. It never sees
  your keys or your password, but it does see which addresses the wallet is asking
  about, because that is what a relay does.
- **We do not sell or rent your data to anyone**, and the wallet gives us nothing
  to sell.

## What is stored on your device

All data is kept in your browser's local extension storage (`chrome.storage.local`,
and IndexedDB for the Monero scan) and never synced to a cloud by us:

| Data | How it is stored |
|---|---|
| Recovery phrase / private key | **Encrypted only**: AES-256-GCM, key derived with scrypt (N=2¹⁷) from your password. The plaintext exists in memory only while the wallet is unlocked, and is wiped on lock. |
| Your password | **Never stored**, in any form. It is used to derive the decryption key and then discarded. |
| Wallet names, addresses, a code on each wallet of a recovery phrase or private key, address book, shared wallets and their payments, settings, cached balances and transaction history | In plain form (this is not secret data), locally only. The code is a one-way fingerprint of the phrase (with its passphrase, where it has one) or of the private key: no phrase or key can be worked out from it. It does tell whoever reads it which wallets are of the same phrase or key. Shared wallets and their payments stay when you remove the wallet. |
| Payment channels, in the Android app: of each its script (both sides' public keys and the lock), the coins seen in it and the payments signed on it | In plain form, locally only. Whoever reads them sees who pays whom, how much, and when the lock ends. They cannot move the money with them: a claim also takes the private key of the one who is paid, and a take-back the payer's. The channels stay when you remove the wallet. |
| Monero scan data (the payments found for your wallet) | **Encrypted**: AES-256-GCM, with a key derived from that wallet's own private key. Deleted with the wallet. |
| Sites you have approved for dApp connect | Locally, as an `{origin, wallet}` pair. |
| The Satori keys (Android app), for each account Satori is on for: its alias key, its Nostr key, the signed message linking them to the account, the address and the wallet's name | Encrypted with a key held by the Android Keystore, with no password over it, so the daily run can use them while the app is closed. Anything that runs as the app on your phone can read them. They cannot move anything your wallet holds. |
| The Satori tab's database (Android app): streams, their history, predictions, what it has learned, its settings | In plain form, in the app's own files, named by the account's address. |

If you uninstall the extension, the browser deletes this storage. **If you have not
backed up your recovery phrase, your funds are unrecoverable.** We cannot recover
them for you: we have never had access to them.

### Updating from the old version (the Satori app for Android only)

On Android the app installs as an update of the old version, whose files stay on
your phone. They hold your recovery phrases, private keys and wallet names,
encrypted as before with a key protected by the Android Keystore, not with your
password, and, in plain form, among other things its address book, shared wallets
and payment channels. The app reads them and never changes or deletes them.

It adds this, in the app's private storage:

| Data | How it is stored |
|---|---|
| A copy of the old version's shared wallets, their half-signed payments and payment channels | **Sealed** with a key in the Android Keystore. No recovery phrase or private key is in it. |
| Which of the old version's keys have moved in, and what the screen last told you | In plain form. No recovery phrase or private key is in it. |
| The Evrmore and Ravencoin addresses of the moved wallets, and whether anything was found there, until you open that wallet or nothing is found. For a moved Evrmore wallet made from a recovery phrase, also that phrase's first Base address, and whether SATORI was found on Base for the phrase's Evrmore addresses. Opening the wallet does not remove these two: they go once Rewards has shown you SATORI for those addresses or has found that what was there is gone, or once Home has asked about every one of those addresses and found none. They do not go while an Evrmore wallet of that phrase has not been looked through yet, which happens the first time you open it. For a wallet you remove, all of this goes the next time the app starts and shows Home | In plain form. No recovery phrase or private key is in it. |

When you open Shared wallets, those of the old version that a key of the open
wallet is in are also written into the app's own list, in plain form, with the
names they had. When you open Payment channels, the same is done with the old
version's payment channels, with the payments signed on them.

A backup file you save carries that copy too, whether or not you opened Shared
wallets or Payment channels, sealed under the file's password like the rest of
the file. Restoring the file puts what it carries into the app's private storage,
in plain form.

Removing a wallet in the app does not touch the old version's files or that copy:
its phrase or key stays on the phone. Removing an Evrmore wallet does not remove
its Ravencoin wallet, or the other way round. Uninstalling the app, or clearing
its data in Android's settings, deletes all of it.

## What leaves your device, and to whom

A wallet cannot show your balance without asking the network about your addresses,
and it cannot send a transaction without handing it to somebody who will broadcast
it. Everything in this section follows from that.

### 1. The Satori GO gateway (`network.satorigo.app`)

Almost all of the wallet's traffic now goes through one host that we run. It is a
**relay**: it forwards the wallet's questions to blockchain servers and public data
sources, and passes the answers back. It exists so the extension needs permission
for one address instead of a dozen, and so that no service key has to be shipped
inside a public extension where anyone could read it.

The gateway never receives your recovery phrase, your private keys or your
password. It does receive whatever a given question is about, and, like any server
on the internet, your IP address and the time you asked.

| What | When it happens | What the request tells the gateway |
|---|---|---|
| Prices | About once a minute while a wallet window is open and visible | Nothing about you. It is the same lookup for every user. |
| Notices from us (the message banner) | About once a minute while a wallet window is open | Nothing about you. |
| Featured staking pools | When the Satori staking screen opens or is refreshed | Nothing about you. It is the same list for every user and carries no address. |
| Pictures inside a notice | When a notice with a picture is shown | Which notice was displayed. See the correction below. |
| Blockchain bridge for Evrmore, Ravencoin, Bitcoin, Litecoin, Dogecoin, Bitcoin Gold S, Wojak, Neoxa, Bitcoin BLAKE2b, X Coin and Block Zero | Whenever balances or history are read, when you broadcast a transaction, and, on Evrmore, while you type a name for an asset you want to create, when you open one under "Yours to change" in Create an asset, and when a shared wallet's page reads a waiting payment that makes or changes an asset (the server is asked about that asset). Also once a minute in the background if you leave "notify me about incoming funds" on | Identifiers derived from your wallet addresses, the asset names you hold, a name you type for a new asset (it is asked whether the name is free, before anything is created), transaction ids, and the signed transactions you confirmed. |
| EVM networks (Base, BNB Chain, Ethereum, Epix, Avalanche, Robinhood Chain), if you have an account on one, and Base in one case with none (below the table) | Balance and history refreshes, and while you fill in a send form | Your address; the recipient address you type, because the wallet checks whether it is a contract before you send; and the signed transaction. On Base, from a wallet made from a recovery phrase, also addresses made from its Evrmore keys. |
| Token swaps on EVM networks | While you fill in a swap, and when you confirm it | The two tokens, the amount and your address, and the signed transaction. |
| Monero, if you have a Monero wallet | While the wallet window is open and scanning, and when you send | The block height your scan starts from, the blocks being downloaded, the set of outputs a payment is built from (yours mixed with other people's), and the signed transaction. **Not your address and not your view key**: the wallet downloads the blocks and looks for your payments on your device. |
| Zcash, if you have a Zcash wallet | Balance and history refreshes, and when you send | Your wallet's transparent addresses, asked about together, so the gateway can see that they belong to one wallet; transaction ids; and the signed transaction. |
| Bittensor, if you have a Bittensor wallet | Balance refreshes, and while you send | Your account address, and the signed transaction. Activity lists only the sends made from this wallet, from a record kept on your device. |
| NEB, if you have a NEB wallet | Balance and history refreshes, and when you send | Your address in the network's own form, transaction ids, and the signed transaction. |
| Staking information on Epix | Only on the staking screen | Your Epix account address. |
| The token list behind "search for a token" | Once a day per network, when you use the search | Which network's list it wants. **What you type never leaves your device**: the search runs locally over the downloaded list. |
| Token pictures | Once per token the wallet shows | The token's contract address. Not yours. |

The key of an Evrmore address has an address on Base too. On a Base account made
from a recovery phrase, the gateway is also sent the Base address of the Evrmore
key that goes with the account, and, in the Android app, one for every Evrmore
receive and change address the app keeps for the same words. It is asked how
much SATORI each can claim or already holds, each time your rewards are read:
when you open Base, about every five minutes while Home stays open, and when you
open Rewards. So the gateway can see that they belong together, and with your
Base address. After an update from the old version (Android), those addresses are
sent with no Base account too: Home of a moved Evrmore wallet made from a recovery
phrase asks the same about them, once each time the app runs, until SATORI is found
there, or every one of them has answered with none and every Evrmore wallet of the
phrase has been looked through.

Bringing that SATORI to your account sends transactions on Base. Like every
transaction there, they are public: anyone can see that the SATORI of those
addresses went to your account, and so that they belong together.

After an update from the old version (Android), Home also asks Evrmore and
Ravencoin, through the blockchain bridge, whether the moved wallets' first receive
and first change addresses there were used (a single key has one address), also
those of wallets you have not opened. They are asked about together, so the
gateway can see that they belong together. A wallet that gets no answer is asked
about again the next time the app starts.

For every network in this table the gateway passes the question on to a blockchain
server. Some of those servers are ours and some are run by others. The ones run by
others see the question and the gateway's IP address, not yours.

**A correction to what this policy used to say.** An earlier version claimed of the
gateway that "the request carries no parameters at all: it is one plain public
lookup, the same for every user". That was written when prices were the only thing
the gateway served, and it is no longer true of the gateway as a whole. Two things
to be clear about:

- The picture inside a notice is fetched at an address containing a long random
  identifier for that notice. It carries no identifier for you, but it does mean the
  gateway can see that *some install at your IP address displayed that particular
  notice, at that moment*. Notices are targeted by network and by version, so that
  is a small amount of information about your wallet, and we would rather write it
  down than let you discover it.
- Every request the wallet code makes to the gateway carries a short build
  identifier so the gateway can tell its own extension apart from random traffic. It
  is the same value in every copy of a given release. It is not a user id and it
  does not distinguish you from anybody else running the same version.

### 2. Blockchain servers we do not run

If the gateway cannot be reached, the wallet falls back to public blockchain servers
for six networks, so those keep working when our relay does not:
`electrum1-mainnet.evrmorecoin.org` and `electrum2-mainnet.evrmorecoin.org` for
Evrmore, `btc.electrum1.cipig.net` and `btc.electrum2.cipig.net` for Bitcoin,
`ltc.electrum1.cipig.net` and `ltc.electrum2.cipig.net` for Litecoin,
`doge.electrum1.cipig.net` and `doge.electrum2.cipig.net` for Dogecoin,
`electrum.bitcoingold.site` and `electrum.btgscoin.site` for Bitcoin Gold S,
`electrum1.wojakcoin.cash` and `electrum2.wojakcoin.cash` for Wojak.

They see the same thing the bridge sees: identifiers derived from your addresses,
the transactions you broadcast, and your IP address. This is inherent to how every
light wallet works, on every chain. **We do not control these servers and their own
policies apply.**

**Every other network has no public fallback** in this build: Ravencoin, Neoxa,
Bitcoin BLAKE2b, X Coin, Block Zero, Monero, Zcash, Bittensor, NEB and the EVM
networks are read through the gateway or not at all.

For the networks reached through the blockchain bridge you can add your own servers,
including your own machine, in **Settings > Network**.
The gateway bridge itself cannot be removed from that list, but anything you add is
used the same way.

### 3. Satori Network (`satorinet.io`, `network.satorinet.io`)

- **The Network tab.** Opening it fetches the public Satori network statistics
  (predictions, price, holders, distribution). Nothing about you is sent, and nothing is
  fetched unless you open that tab. In the Android app the Satori tab takes its
  place: see [The Satori tab](#the-satori-tab-the-satori-app-for-android-only).
- **Your Satori rewards (`network.satorinet.io`), whenever you open Base.** To show
  whether you have rewards to claim, the wallet asks this server for your reward
  proof each time you open an account on Base, whether or not you hold SATORI, and
  again every five minutes while it stays open. This sends **your Base address**.
  In a wallet made from a recovery phrase it also sends **the Base address of the
  same phrase's Evrmore key**, because older rewards are kept for that address. The
  two requests come from your device together, so the server can see that the two
  addresses belong together. An earlier version of this policy said this server was
  only contacted if you held SATORIEVR; that is no longer true.
- **Satori pool staking (`network.satorinet.io`), if you hold SATORI on Base.** The
  wallet asks which pool your Base address is lending to, as soon as it sees a
  SATORI balance. Joining or leaving a pool additionally sends a signature proving
  you control the address. It is not a blockchain transaction and it moves no funds.
- **Rewards history (`network.satorinet.io`), only on that screen.** The wallet
  downloads Satori's public audit files for each day and works out your figures on
  your device. The request names a date, not your address.

### 4. Safe's service (`api.safe.global`), only for shared wallets on EVM networks

A shared wallet on an EVM network is one of [Safe's](https://safe.global), and its
owners find each other's payments through a service Safe runs, not us.

- **Opening your list of shared wallets** sends your account's address, to ask
  which shared wallets it owns.
- **Opening one**, and refreshing it, sends that wallet's address, to ask what is
  waiting to be signed. It is sent for that again before a new payment is signed,
  and after a signature is put on Safe's list.
- **Signing or rejecting a payment** sends the payment and your signature, where
  the other owners, Safe's own app included, see them.
- **[Notifications](#notifications-the-satori-app-for-android-only) in the Android
  app**, while on, send the address of each shared wallet you added that one of
  your wallets owns, to ask what is waiting, at most once every 3 hours each, also
  while the app is closed.

Safe sees these requests and your IP address. Nothing is sent to it unless you use
shared wallets on those networks, which are in the Satori app for Android alone.

### 5. Message relays, only for shared wallets on Evrmore and for payment channels in the Android app

The members of a shared wallet on Evrmore find that wallet, its payments and each
other's signatures through **message relays**: public servers that keep short notes
and give them to whoever asks. On a payment channel, on Evrmore or Ravencoin, the
payer hands each payment to the one who is paid the same way. These relays are not
the gateway of section 1, which this policy also calls a relay, and they are not
part of Phone data.

**Which ones.** `relay.satorinet.io` and `nostr.satorinet.io`, which are ours, and,
up to eight in all, relays on the Satori network's public list. The app asks
`network.satorinet.io` for that list, in a request that says nothing about you.
**Some of those relays may be run by other people.**

**When.** Nothing is sent to a relay before you open Shared wallets or Payment
channels (Home, Tools, or a tap on a notice about one of them), with one
exception: on a phone where you restored a backup
that holds shared wallets from your list or payment channels that pay you and that
you keep, Notifications, while on, ask about those.

For shared wallets:

- **Opening your list**, or refreshing it, sends the public keys of the open wallet,
  those of all its addresses together, to ask which shared wallets name them. For a
  wallet that can have more than one address the key of its next receive address
  goes with them, one the wallet does not use yet: the old version gave that key
  out. Each shared wallet of yours that you have not hidden and that the relays do
  not have is then told to them, those the old version kept on the phone among them.
- **Opening one**, refreshing it, and opening a payment of it that waits to make
  or change an asset, asks for the notes about its payments. The
  question itself names every member's public key, not only yours. A payment that
  waits on your phone and that the relays do not show is written to them, and so
  is your signature or your no on one they show, a no you said in the old version
  too. One exception: a payment that another member proposed and that only the
  old version kept on your phone is left for their phone to write, since they may
  have taken it back. One whose proposer said no to it there is taken back, and no
  longer waits.
- **Making one, proposing a payment, signing it or saying no to it** writes notes,
  one for every member, yourself included.

For payment channels:

- **Opening your list** sends the public key of the open wallet's first address, to
  ask for the payments made to it and by it. Each later key of the wallet that one
  of your channels is on is asked about too, and no other key is. The questions go
  out together, so a relay can tell that those keys belong together. For channels
  that pay you the payers' public keys are named as well, and the names their notes
  go by there, which a relay holds already and which say nothing of the channel to
  it. Those somebody opened to you and you have not kept are asked about after
  your own, in a question apart, and only the ones on the page: the first 50, and
  50 more each time you tap Show more. Keeping one writes nothing to them; from
  then on it is asked about with your own. Of each channel you pay into that has
  money in it, hidden or not, the relays are told what they lack: the largest
  payment on it, or the channel alone while there is none. Channels the old
  version kept on the phone are among them.
- **Opening one, and adding money to it**, asks the relays, once the money is sent,
  whether they have the channel, and writes a note to the one you pay if they do
  not.
- **Paying, each time, and sending a payment again** asks first whether more was
  paid from another phone with the same words, then writes a note to the one you
  pay.
- **Claiming** asks first for payments made since on that channel, naming the payer's
  key too, and the name its note goes by there. Neither a claim nor taking the money
  back writes a note. After each of these acts, and each time you come back to it,
  your list is read again, which asks as opening it does.

Opening a channel, adding money to it, paying, sending a payment again and claiming
each ask about the key of yours that the channel is on and the one of the wallet's
first address, and about no other key of yours.

**[Notifications](#notifications-the-satori-app-for-android-only)**, while on, ask
the relays for new signatures in your shared wallets, naming your keys and the
other members', also while the app is closed. They ask about every 15 minutes, for
each shared wallet of yours that you have not hidden, in any of your wallets and
not only the open one. They also ask for notes on the payment channels that pay
you and that you keep, naming your keys they pay and the payers'.

**What a relay sees.** In the clear: which public key wrote to which, what kind
of note it is (a shared wallet, a payment, a signature, a no or a channel's
payment), its size, when it was written (a channel's note can carry an earlier
date), and your IP address. So a relay sees which keys share a wallet, and who has
signed or said no. Of a channel it sees which key pays which and when, not how
much. The rest is encrypted. Of a shared wallet only the member a note is for can
read it: the shared wallet's address, how many must sign, the payment with its
amounts and who is paid, the description you give it, and the signatures. Of a
channel only its two sides can: its script, which has the lock and gives its
address, and the payment with its amount and the payer's signatures.
**Anyone can ask a relay for the same notes and see the same.**

**What can be worked out.** A public key gives away its address, and the members'
keys together give away the shared wallet's address. The two keys of a channel give
away its address to whoever tries every length its lock can have, which are few
enough to try. Whoever puts them together can look up on the public chain what each
holds and has paid. A claim or a take-back, once sent, shows a channel's keys, its
lock and what was moved to everyone there.

**The name you give a shared wallet stays on your phone.** No note carries it.

**How long.** A note stays until the relay drops it. The app takes nothing back,
and the notes of a payment that has been sent stay there. On a channel each
payment's note takes the place of the one before it, and the last one stays there
after the money was claimed or taken back.

What a shared wallet or a channel holds is read from the blockchain servers of
sections 1 and 2, as your own balance is. That is so too of the channels somebody
says they opened for you and you have not kept, up to 150 of those each time your
list is read, and 50 more for each time you tapped Show more.

### That is the whole list

There are no other outbound requests, apart from
[Phone data](#phone-data-the-satori-app-for-android-only) and
[what the Satori tab does](#the-satori-tab-the-satori-app-for-android-only) in the Android app. In
particular Satori GO has **no analytics,
no telemetry, no crash or error reporting, no advertising, and no update or
licence check**. Fonts and images are inside the package, so nothing is loaded from
a content delivery network. Links to block explorers and project websites are
ordinary links: nothing is fetched unless you click one, and clicking one opens your
normal browser tab, where that site sees you as any visitor.

## The Satori tab (the Satori app for Android only)

The Satori tab is a part of the app, with screens of its own. No Satori key is
made, and it registers nothing, until you turn Satori on for an account.

**Turning it on.** The app asks when you open the tab with a Base account, and
Settings, then Satori, turns it on or off for the open account. On Yes the wallet
makes two private keys from that account's private key, the alias and the Nostr
key, and signs a message linking the alias to your Base address. Your recovery
phrase and the account's own key are never given to the tab. The same account
always makes the same two, so they come back with your wallet.

**When it runs.** While you are on it, and once a day, started by an alarm the app
sets with Android, also with the app closed or the wallet locked. Turning Daily
predictions off in the tab's settings stops the daily run.

**What it connects to.**

- **The Satori Service** (`network.satorinet.io`, ours) gets the public halves of
  the alias and the Nostr key, your Base address and the signed message, sends the
  data to predict and takes the predictions.
- **Message relays** (today `relay.satorinet.io` and `nostr.satorinet.io`, ours).
  Predictions are published there under the Nostr key. **What is published there is
  public**: anyone can read and copy it.
- **Base**, through a public server (`mainnet.base.org` or
  `base-rpc.publicnode.com`), for balances and the Satori contract, and where the
  alias is staked with, to send its daily calls, which are public like any
  transaction.
- **Safe's service** (`api.safe.global`), from a Safe's page.

It makes no direct links to other neurons. Each server sees your IP address.

**What it can ask your wallet to sign.** No key that can move your wallet's
money reaches the tab. When something needs your wallet's signature, the tab
asks, and the wallet shows the request on its own screen, where you approve or
reject it. Your wallet signs and sends nothing for the tab until you approve.

- A request is a transaction or a message, only on Base, one at a time. The tab
  asks for the account it is open on, and the wallet refuses an account you have
  not turned Satori on for.
- Its buttons ask for these: stake and unstake, a vote, a game you play
  yourself, a claim, a payment channel's settings and taking back what is left
  in it, a new link between the alias and your address, and the dev fee, role,
  Safe and admin actions for those who hold them.
- Read each request before you approve it: a transaction you approve can move
  money, like one a website asks for.
- With the app closed it can ask for nothing.

With its own two keys it signs without asking: what it publishes, its sign-in to
the Satori Service, and the alias's own transactions, whose fees are paid from
the Base ETH you send to the alias. Sending from your wallet is the wallet's own
screen.

**The daily run's ring.** With the tab on for an account, once a first
prediction has set the time of day your run is due, the app registers this phone
with Google's push service (Firebase Cloud Messaging) and tells the Satori
Service the id Google gave it, the phone's time zone, that time of day, when the
next run is set and, for the last few runs, when each was set to start, was woken,
started and ended, and how it ended. It is signed in by the alias of the account
in use, so the Service knows that alias and the phone belong together. It is used
for one thing: where your day's prediction has not come, the Service sends a
message through Google that starts it. From Android 13 the app asks you to let it
send notifications, so that it can show you what such a message did. With the run
off, or predictions to the Service paused, the app tells it no time of day, so
that it sends none.

**What stays on the phone, and for how long.** Turning Satori off, or removing the
account from the app, removes its two keys. The database stays. Turning Satori off
does not unstake. Clearing the app's data in Android's settings, or uninstalling
the app, deletes everything. Cloud backup of the app is off.

**What the old tab stored.** An earlier version of the app showed the Satori
website in this tab. What that site stored on your phone (its alias and Nostr key,
your Base address, its database and, if you set up a wallet inside the site, that
wallet, sealed with the passphrase you gave the site) is not deleted by the
update. It stays on the phone until you clear the app's data or uninstall the app.
The app no longer shows it: a wallet made inside the site is not carried over.

## Notifications (the Satori app for Android only)

The Android app can tell you that money arrived, that a payment of a shared
wallet on an EVM network is waiting for your signature, that another member
signed a payment of a shared wallet on Evrmore, or that a payment channel that
pays you was updated or is to be claimed before its lock ends, also while Satori
is closed. For that the phone looks by
itself. This is off until you turn on "Notify me about money and shared wallets"
in Settings > Notifications and allow Android's notifications.

**When it looks.** About every 15 minutes, the shortest Android allows, whenever
the phone has a network (mobile data too), with the app open, closed or locked,
and again after the phone restarts. Android runs it less often while the phone
sleeps or when Satori has not been opened for days. It also looks right after you
turn it on, and when there is something new to watch. Safe's service is asked
about a shared wallet no more than once every 3 hours.

**What it asks about.** The public addresses of all your wallets in the app, not
only the one you have open. For Evrmore, Bitcoin and the other networks of their
kind: each wallet's first address, and the others it listed while it was open.
For some wallets made from a recovery phrase (the next paragraph says which),
also every address up to the last one used and the 20 after it, change addresses
included where used. For an EVM wallet: your address on every EVM network you
have not hidden. For Zcash: the wallet's transparent addresses. For NEB and
Bittensor: the wallet's address.
For shared wallets on EVM networks: those you added that one of your wallets
owns. For shared wallets on Evrmore: those you keep and have not hidden, that one
of your wallets is in; one that somebody else added you to counts once you keep it.
For payment channels: those you have not hidden that pay one of your wallets; one
that somebody else opened to you counts once you keep it or claim from it.
Monero is not watched.

**Payment channels to claim.** So that it can tell you to claim before a lock
ends, the phone also asks the blockchain servers what is on the address of each
of those channels: the coins there, the latest block and the headers of a few
blocks. About once a day while the end is far, and every time it looks from when
the claim is due soon. For a channel of the old version whose lock is counted in
blocks, the latest block and a few headers are asked every time, and the
channel's address about once a day until then.

**Working out those addresses.** The app does this while it is open and the
switch is on, once for each wallet each time it is started. It does it only for a
wallet made from a recovery phrase that it can open without asking you anything:

- The wallet you have open, and the other accounts of its phrase on that network.
- A wallet under your app password, while the app is unlocked.
- A wallet with no password, if you have an app password: while the app is
  unlocked.
- A wallet with no password, if you have no app password: after your phone's lock
  has let you open one, until the app locks.

A wallet with its own password gets this only while you have it open. The phrase
stays on the phone: the public addresses are made from it first, and the servers
are then asked only which of those addresses have ever been used, one wallet
after another. Finding the last one used means asking about unused ones too: the
first 20 change addresses even where none was ever used, and, on a network where
wallets made from a phrase also had an older kind of address, the first 20
receive addresses of that kind. Where a server does not answer, it is asked again
later. With the
switch off, or with notifications blocked, no wallet is opened and no server is
asked for this.

**Who is asked, and what they see.** The servers in sections 1, 2 and 4 above,
your own where you added some in Settings, and for shared wallets on Evrmore and
payment channels the message relays of section 5 (next paragraph). The servers
see those addresses, or identifiers derived from them, the transactions and
tokens looked up, your IP address and the time. One look asks about all your
wallets within a few minutes, from the same IP address, so a server can tell that
they belong together. Looking sends no transaction and signs nothing. The look
itself, with the app closed, uses no password, recovery phrase or private key:
only the list of public addresses the open app wrote for it.

**Shared wallets on Evrmore, and payment channels.** The members of one, and the
payer of the other, write in sealed notes on [message
relays](#5-message-relays-only-for-shared-wallets-on-evrmore-and-for-payment-channels-in-the-android-app).
The phone asks each relay for the signature notes the other members wrote to you,
and for the notes the payers of your channels wrote to you. The question names
your public keys that are in those shared wallets or that those channels pay, and
the other members' and the payers' public keys, so a relay learns that they
belong together, with your IP address and the time. The phone reads who wrote a
note, when, and its label. It does not open what the note says, which takes a
private key, so it can say that a member signed, never that your signature is
wanted, and that a channel was updated, never that money came or how much. Near
the end of a channel's lock it also goes by when its payer's notes were written,
to tell whether there may be a payment to claim that this phone has not taken in.

**What a notice shows.** The amount, the coin or token, the wallet's name and the
network, with no amount or coin while balances are hidden. A notice of a shared
wallet on an EVM network gives its name and network; one on Evrmore says that
another member signed and names your wallet, and one of a payment channel says
that it was updated and names your wallet, and one to claim a channel asks you to
check it, names your wallet and shows no amount. Where your phone hides private
content on its lock screen, the notice there says only "New alert".

**What stays on the phone.** In the app's private storage, not encrypted: the
list of what to watch (wallet names, public addresses, networks, the tokens and
assets you show or removed, your own servers, your shared wallets' names and
addresses, which of their payments you signed or sent, for shared wallets on
Evrmore your public keys that are in one and the other members', for payment
channels that pay you your public keys they pay and the payers', each one's
script (both sides' public keys and the lock), which of its coins the payment
kept on the phone spends and from when it is to be claimed, and whether balances
are hidden); what has already been seen, so that nothing is told over and over
(transaction ids, balances, a short fingerprint of each signature, of each
channel note with its time, when you were last told to claim a channel, and
whether the lock was then in its last days); and when it last looked. Never your
recovery phrase, private keys or password. Cloud backup of the app is off.

**Turning it off.** Turn the switch off: the looking stops and all of the above is
deleted. Notices already shown stay until you clear them. If you block Satori's
notifications in Android's settings instead, it does not look, but what it kept
stays until you allow them again and turn the switch off, or uninstall the app. A
forced stop of the app also stops it, until you open Satori again.

**Permissions it uses.** Notifications, to show them. Internet and the state of
the network, to look. Starting after a restart of the phone, to go on looking.

## Phone data (the Satori app for Android only)

Phone data sends your phone's location to your own Satori neuron, the computer you
run Satori on. It is off until you turn on "Send my location to my neuron" in
Settings, scan your neuron's code and allow your precise location. The browser
extension and the iPhone app do not have it.

**What is collected.** While it is on, also when the app is closed or not in use:
the phone's position (latitude and longitude) with its accuracy and time, height
and speed when the phone knows them, the battery level and whether it is charging,
whether it is on wifi, mobile data or no network, and a name for the phone made of
its model and four random characters. A point is taken when sending starts, then
when you have moved about 100 metres (about one a minute at most), and once more
after five minutes without moving that far.

**Where it goes.** Each point is sent over HTTPS to the address in your neuron's
code. That is our server, `ingest.satorinet.io`, unless your neuron is set to use
another. It checks the code, encrypts the point to your neuron's key, and passes it
to a message relay (your own if your neuron runs one that we list, otherwise one of
ours), from which your neuron reads it. Our server sees the point while it encrypts
it, and its own key, like your neuron's, can open what it encrypted. The server's
code is not in the repository named above, so what is said of it here cannot be
checked there.

**What our servers keep.** Never a position that is not encrypted. The server
stores your neuron's public key, which relay it uses, the number of its newest
code, and the names of its streams (each holds the phone's model and the four
random characters). It keeps no access log, and holds your IP address only in
memory, to limit abuse. It never reads a point back from a relay.

A relay keeps the newest point of each stream, encrypted, until the next one
replaces it, so the last one stays there after you stop. Anyone can ask one of our
relays for it: they see when it was sent, its size and a label that stays the same
for one stream and names neither you nor the phone, and cannot read it without one
of the two keys above. Turning Phone data off or forgetting the neuron removes
nothing from our server or the relay. What your neuron keeps is on your own
computer and yours to delete.

**What stays on the phone.** Your neuron's code (encrypted with a key in the
Android Keystore), and any points not yet delivered, up to 5,000, in the app's
private storage. Cloud backup of the app is off.

**Stopping it.** Turn the switch off, or tap "Turn off" on the notification: no
more points are taken or sent. "Forget this neuron" also deletes the code and the
points still waiting. Uninstalling the app deletes everything it kept on the phone.

**Permissions it uses.** Precise location, and "Allow all the time" so that it
starts again after a restart of the phone (without it, it works only until the
phone restarts, the app is updated or Android closes it). Notifications, for the
notice that stands while it sends (it works without them). The camera, here to
scan your neuron's code (Send uses it too, to scan an address): no picture is kept
or sent. The position itself comes from Google's location service on your phone,
under Google's own policy.

We do not sell it, share it, or use it for anything but delivering it to your
neuron.

## What websites can see

Websites can request a connection through the `window.evrmore` provider, or, for an
EVM account on Base, Ethereum and the other EVM networks, through the standard
`window.ethereum` provider. Read-only requests such a site makes (a balance, a
contract read) are forwarded to that network's RPC, the same servers the wallet
itself reads through. A site gets
**nothing** until you explicitly approve it in a wallet window, and:

- an approval is bound to **one specific wallet**: switching to a different wallet
  does not expose it to that site; the site must ask again;
- an approved site can read the **address and balances** of the wallet you approved;
- an approved site **can never move funds silently**: every single transaction and
  every message signature opens an approval window that you must confirm;
- a site can never read your recovery phrase or private key. They are not present in
  any part of the extension a website can reach.

You can revoke any site at any time in **Settings > Connected sites**.

## Permissions, and why each is needed

| Permission | Why |
|---|---|
| `storage` | To save your encrypted wallet and settings on your device. |
| `alarms` | To run the optional check for incoming funds. While it is on, the wallet contacts the blockchain bridge about once a minute even with the window closed. It is off-switchable. |
| `notifications` | To show a desktop notification when funds arrive (on by default, off-switchable). |
| Access to `network.satorigo.app` | The gateway described above: prices, notices, the blockchain bridge, and everything the wallet reads and broadcasts on the other networks. |
| Access to `satorinet.io` and `network.satorinet.io` | The Satori network statistics on the Network tab, your Satori rewards and pool staking on Base, and the rewards history. These sites do not send the headers a web page would need to read them, so an extension host permission is the only way. |
| Access to all websites (content script) | Required so the wallet can offer the `window.evrmore` and `window.ethereum` providers to any page that wants to connect, the same mechanism every browser wallet uses. The injected script only relays connection requests; **it does not read page content, and it does not run any code on your behalf.** It also stamps each request with the site's true origin, so a malicious page cannot pretend to be another site. |

## Children

Satori GO is not directed at children under 13 and we do not knowingly handle their
data (the wallet handles no personal data at all, and Phone data only what a person
chooses to send to their own neuron).

## Security, honestly stated

Satori GO is open-source and has had an internal adversarial security review, but it
**has not had a formal external audit**. It handles real funds on a real blockchain.
Use amounts you can afford to lose, and make a small test transaction first. Known
limitations are published at
<https://github.com/SatoriNetwork/SatoriGO/blob/main/KNOWN_LIMITATIONS.md>.

## Changes to this policy

Material changes will be published in this file, with the date at the top updated.
The file's full history is public in the Git repository.

## Contact

Questions about this policy, or a security issue:
**satori@satorinet.io**

For anything exploitable, please report it privately first.
