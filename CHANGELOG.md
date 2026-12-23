# What's new in Satori GO

Satori GO is a non-custodial multi-chain wallet made by Satori Network. Your keys
are generated and stored on your own device, encrypted with your password, and
they never leave it.

This file starts at 1.3.0. Earlier releases are recorded in the repository's tags
and release commits.

---

## 1.9.1

### Prices

- SATORI on Base now shows its own price from the Satori GO gateway.
- SATORIEVR, the old Satori token on Evrmore, no longer shows a fiat value,
  because it has no market left.

### Recovery phrase

- Show recovery phrase no longer splits a word across two lines, which could
  make a 12-word phrase look like 13 words when copied by hand.

### Import

- Import private key is no longer labelled as Satori only.

---

## 1.9.0

### NEB

- NEB (neuralenginebyte.org) is a new network in the list. Create or import a
  NEB wallet from a recovery phrase, add NEB to a wallet you already have, or
  import a NEB secret key as a wallet of its own. One address per wallet;
  change from a payment returns to it.
- Receive, send (25%, 50%, 75% or Max of the balance), and a full Activity list with received payments and
  mining rewards. Mining rewards show as maturing until the network lets them
  be spent.
- The network fee is shown before you confirm and is the exact fee paid.
- One payment at a time: the network does not allow spending an unconfirmed
  output, so Send waits until your last payment is in a block.
- Settings can show the NEB secret key of the address, in the form the NEB
  project's own wallet imports.
- NEB is a very young network. Start with small amounts.

### Block Zero

- Block Zero (bloz.org, BLOZ) is a new network in the list. Create or import a
  Block Zero wallet from a recovery phrase, or add Block Zero to a wallet you
  already have.
- Receive to a native segwit address (bz1q...), send, and see your payments in
  Activity, with links to the Block Zero explorer.
- No price is shown for BLOZ yet: balances appear without a fiat value.
- Block Zero is a young network. Start with small amounts.

### Sending

- Sending no longer asks for your password and an "I understand" tick. The
  review screen shows the recipient, the amount and the fee, and one click on
  its button sends. This applies to every send, swap, stake and claim, and to
  a site's send request approved in the open, unlocked wallet.
- To be asked again, turn on Require password to send in Settings, Locking:
  it brings back both the password and the tick.
- While the wallet is unlocked, auto-lock is what protects it, so keep it set
  to a time that suits you.

### Choosing a network

- Creating or importing a wallet now shows the chosen network on one line that
  opens a list with a search box, in place of the large grid of buttons.

### Connections

- The wallet keeps fewer server connections open. A connection to a network
  that nothing is using is closed after 45 seconds and reopened when needed,
  and the background check for incoming funds reads one network at a time.
- When a server refuses a connection, the wallet waits before trying again (1,
  2, 4 seconds and so on, up to 30) instead of retrying at once on every read.
  Pressing refresh tries immediately. This removes the case where the network
  opened last showed as offline for a minute.

### Monero

- During the first scan of a new wallet the home screen now says that the
  balance appears when the scan finishes, in place of an empty grey block, and
  the block number follows the scan.
- The status next to the block number says Syncing while a scan is running. It
  no longer says Synced above a progress bar that is still moving.

### Bittensor

- Sending TAO works again. The network added an entry to its transaction
  format and the wallet, by design, refused to sign a format it did not know.
  The new entry adds no bytes to a transaction; the wallet now lists it.

### Staking

- The pool list can place pools chosen by Satori GO first. The rest of the
  list is ordered as before: named pools first, then by commission.

### Adding a network

- A wallet that has its own password is told how to stop being asked for it
  each time a network is added: set an app password in Settings, Security.

---

## 1.8.0

### Swap inside the wallet

- A new Swap button on Base, Ethereum, BNB Chain and Avalanche swaps one token
  for another through Uniswap, without leaving the wallet. Pick what you pay
  with and what you want, and the wallet finds the best Uniswap v3 route, shows
  what you receive, the least you can receive, and how much your swap moves the
  price.
- The wallet builds the swap itself and only ever calls Uniswap's own router. No
  outside service composes the transaction, and Satori GO takes no fee.
- Swapping a token (not the network's own coin) needs Uniswap allowed exactly
  the amount you are swapping, never more. For tokens that support it, SATORI
  and USDC among them, the wallet asks whether to sign that permission; on a
  yes it travels inside the swap, so it is one transaction, and nothing is
  signed before you answer. For the others, or if you prefer, it is two steps:
  an approval, then the swap.
- After a swap you are back on Home, where a bar follows it until the network
  confirms it, and says so if it failed.
- A swap that would move the price a lot, or whose price impact cannot be
  measured, needs a separate confirmation. A token the wallet cannot vouch for
  is marked, with its contract address.
- A swap you have reviewed for more than two minutes has to be priced again
  before it can be confirmed, and its deadline runs on the network's clock, not
  your computer's.
- On Ethereum and BNB Chain, where pending swaps are public, the wallet says so
  and offers no slippage above 1%.
- Getting a price is a few small network requests, not dozens, and waiting for
  an approval to confirm checks only that approval.

### X Coin

- The wallet now looks for newly used addresses of your recovery
  phrase every time you unlock it, not only when you import. The X Coin
  desktop wallet can move the lottery to a new address of the same phrase,
  and rewards won there were missing from the balance until you added the
  address by hand.

## 1.7.25

- Switching to a network this wallet is not on yet now offers a choice: open
  a wallet you already have on that network, picked from a list, or add the
  network to the current wallet as before.
- Enter confirms wherever you type your password: a send, a claim, staking, a
  request from a site, and the password and backup screens. It does nothing
  while the confirm button itself is unavailable.

## 1.7.24

- X Coin: Home now says how much of your balance is lottery rewards that are
  still maturing, and about how long until they can be sent.

## 1.7.23

- A calmer look: flat buttons with no gradients or glow, and a plainer header
  with the network name, its status dot and your wallet and address centred.
- The balance is larger and bolder.
- When staking rewards are waiting, Claim sits on the SATORI row itself.
- The Satori Network line at the bottom of Home stays at the bottom, and
  follows the last row when the list is long.
- The screen that asks you to set an app password is easier to read.

## 1.7.22

- New network: X Coin (XFER). Receive and send XFER and its tokens. X Coin is a
  young network and the wallet marks it as such.
- X Coin lottery rewards count in your balance and can be sent. A reward can be
  spent about 100 minutes after it was won; until then it shows in the balance
  but is left out of a send.
- Importing a recovery phrase that was used in a desktop wallet now also finds
  coins left on its change addresses, on every coin network. Settings, "Scan for
  used addresses" runs the same search for a wallet you already imported.
- The New label in the network list now marks X Coin only.

## 1.7.1

- Fixed: some websites, Uniswap among them, could stay blank the first time you
  opened them with Satori GO installed, and only loaded after a refresh. They
  now load the first time.
- After a transaction you approve for a website, such as a swap, your balances
  update as soon as the network confirms it, without waiting for the next refresh.

## 1.7.0

### Base and Ethereum websites

- Websites built for MetaMask can now connect to your Satori GO account on Base,
  Ethereum and the other EVM networks: connect, switch network, sign a message or
  structured data, and request a transaction. Each one asks for your approval, and
  a transaction is simulated and priced by the wallet before you confirm it.
- Satori GO shows up in a site's wallet list next to MetaMask. A new setting,
  Default browser wallet (Settings, Connected sites), decides whether Satori GO or
  your other wallet answers sites that only look for one.
- Connected sites lists Base and Ethereum connections too, and Disconnect works for
  them the same way.

### A clearer wallet

- Wallet names are shown in full: the name has its own line in the header, the
  wallet list and the lock screen, and menus no longer cover what is under them.
- The wallet screen leads with what your wallet is worth, with the coin balance
  under it. Connection status is one dot beside the network name.
- Switching wallets shows the wallet you are opening straight away.
- Send shows what is available and what the amount is worth as you type. The
  token screen shows value, unit price and the 24 hour change.
- Activity names who a transfer came from or went to when you know them, and
  folds away incoming transfers of tokens you have not listed. One tap shows them.
- Rename and Remove for a wallet sit behind one button in the wallet list.
- Receive has a full Copy address button.
- Choosing a network when you create or import a wallet is a short list with a
  search field, so the recovery phrase field stays in view.
- The version number is shown on the lock screen.
- A connected website now gets your account at once when it asks again. To let a
  site use a different account, disconnect it in Settings, Connected sites.

---

## 1.6.0

### Satori on Base

- SATORI on Base is now the default Satori token, with its price in the wallet.
- Pool staking works on Base. Joining or leaving a pool is a signed registration
  with the Satori server: no fee, and your SATORI stays in your wallet.
- Claim your Satori rewards, airdrop and prediction rewards from the new Rewards
  screen. Each claim is a Base transaction and pays a small fee in ETH.
- A blinking status on the wallet screen and a note on the SATORI screen tell you
  when something is waiting to be claimed, and how much.
- A wallet made from a recovery phrase also reads the Base address of its Evrmore
  key, where older rewards are kept, and can claim from it and move its SATORI to
  your main address.
- Activity tells claimed rewards, airdrop and prediction rewards apart from
  ordinary transfers.
- The SATORI screen shows when tokens are locked and until when, and sending them
  is refused in plain words until the lock ends.
- Rewards history lists what you earned each day and whether it has been claimed.
- A private key in WIF form, such as one from Evrmore, can now be imported on an
  EVM network. It stays the same key, on that network's address format.

### Fixes

- Sending to a MetaMask smart account no longer warns that the address is a
  contract. It is an ordinary wallet that has delegated to one.
- A double click on the final Send, Stake or Claim button can no longer send twice
  while the password is being checked.

### Privacy

- Opening Base now sends your Base address to the Satori server to look up your
  rewards, even if you hold no SATORI. See PRIVACY.md.

## 1.5.2

### Satori moved to Base

- SATORIEVR is now marked as the old token, with a note naming the official
  SATORI token on Base. You can still send and receive it.
- Pool staking on Evrmore is switched off, because the Satori server no longer
  accepts Evrmore addresses. Staking on Base is not in this version.

## 1.5.1

### Adding a network

- A wallet that uses the app password no longer asks for the password again
  when you add a network while it is unlocked. The new network is protected by
  the same app password; the panel says so. Wallets that still have their own
  password ask for it as before.

### Fixed

- Enabling Base or another EVM network on a wallet imported from a private key
  failed with "An EVM private key is 64 hex characters". The same key is now
  reused on the EVM network, as the screen says.
- Locking the wallet at the exact moment a wallet was being moved to the app
  password could store it under the wrong key. The lock is now detected and
  nothing is written; the wallet keeps its own password and stays usable.

## 1.5.0

### Bitcoin BLAKE2b ticker

Bitcoin BLAKE2b is now shown as XBT, the ticker the exchanges use for it. The
address, balances and history are unchanged; only the label differs.

### Zcash

A new network: Zcash, marked new in the chain list. Add it to any wallet made
from a recovery phrase through the network switcher: the transparent address is
derived from the same phrase at the standard Zcash path, so Zashi, YWallet,
Trust Wallet and Ledger show the same address for it. Transparent addresses
only: payments to them are public, like Bitcoin, and shielded Zcash is not
supported. Send accepts t1, t3 and tex1 recipients and refuses shielded and
unified addresses with a clear message. The fee is the network's fixed rule
(ZIP-317), shown exactly at review, and a send is valid for about 50 minutes
before it fails and can be sent again. Balances, history and sends go through
the Satori GO gateway to public lightwalletd servers. A send that expires is
reported on the home screen as not sent, with a Send again button; a send the
gateway could not confirm it received is kept as pending and looked up, never
sent twice; and the coins a just-sent transaction spends are held back from the
next send until the network has seen it.

### Bittensor

A new network: Bittensor, marked new in the chain list. Add it to any wallet
made from a recovery phrase through the network switcher: the account is
derived from the phrase the way btcli and polkadot.js derive a coldkey, so they
show the same address for it. Receive, balance and send in v1: the fee comes
from the network at review, a send keeps the account open, and Max sends the
rest of the balance. Activity lists the sends made from this wallet and links
to the full history on taostats.io; a pending send is followed to its final
state even after the window that sent it was closed, and one the network let
expire is marked so. Balances and sends go through the Satori GO gateway;
sending is blocked with a clear notice if the network changes its transaction
format before the wallet is updated.

### Fixed

- A Zcash or Bittensor wallet added from the EVM account and another network
  added from the Evrmore wallet now count as the same recovery phrase in the
  network switcher, instead of offering to add a network that already exists
  (or adding a duplicate Evrmore wallet).
- Hiding Zcash, Bittensor, Monero or an EVM network in Settings now survives
  closing and reopening the wallet.
- The block explorer URL typed for a Zcash, Bittensor, Monero or EVM wallet is
  saved for that network, no longer overwriting the last UTXO network's.
- Settings > Security on a Zcash or Bittensor wallet no longer offers "Show
  private key" (there is none to show; the button answered "Incorrect
  password" to the right password).
- Avalanche Activity now lists incoming payments. The history service sends
  them without a time on that network, and the wallet used to skip such rows
  while the balance already showed the money; it now reads the time from the
  block itself.
- A custom block explorer saved on Bitcoin BLAKE2b or on an EVM network no
  longer replaces the one saved for Evrmore.

### Easier to use

- Favourite networks. A star on every row of the network list puts that
  network in a Favourites group at the top, in the order you choose.
- The network list has a search box (name, ticker or website) and shows the
  networks this wallet already has above the ones you can add.
- Balances and prices in US dollars, euros or Polish zloty, chosen in
  Settings > Appearance.
- Confirm & Send is always visible on the review screen, on every network,
  without scrolling.
- Monero shows its first sync as a progress bar with blocks and the time
  left, says how long a new payment stays locked, and can start a restore
  from the date the phrase was first used with Monero.
- Every transaction's details open it in the network's block explorer.
- Links to CoinGecko, SafeTrade, satorinet.io and each network's website are
  now blue and easier to spot, and the Satori Network line at the bottom of
  the wallet links to satorinet.io.
- Max on Bittensor explains that it keeps the network's minimum balance on the
  account.

### Avalanche

A new EVM network: Avalanche C-Chain, marked new in the chain list. The same
EVM account works on it, with USDC and USDt listed by default.

### Robinhood Chain

A new EVM network: Robinhood Chain, marked new in the chain list. Gas is paid
in ETH, the same EVM account works on it, and the Global Dollar (USDG) is
listed by default.

### Monero

A new network: Monero, marked new in the chain list. Add it to any wallet made
from a recovery phrase through the network switcher: the Monero wallet is
derived from the same phrase the way Cake Wallet's BIP39 option does, so Cake
shows the same wallet for it (a Ledger or Trezor restored from the phrase shows
a different one). An existing Monero wallet can also be imported from its 25
words with its creation date or block height.

Monero has no public balance to look up. The wallet scans the chain itself,
in a background worker of the wallet window, and only while the window is
open; the first scan runs from the day Monero was added (or from the date you
gave at import). The scan is saved as it goes, encrypted with a key derived
from the wallet's own keys, so reopening the wallet picks up where it left off.
Blocks come through the Satori GO gateway, so the Monero node only ever sees
the gateway.

Receive shows the primary address and a list of subaddresses, with "New
subaddress" for a fresh one per sender. Send takes a recipient, an amount (MAX
sweeps the unlocked balance) and a fee priority (Unimportant, Normal,
Elevated); the review shows the fee the wallet computed and refuses any fee
above 0.05 XMR. Home shows the unlocked balance, the amount still unlocking,
and the scan's progress. Settings shows the restore height, "Rescan from
height", and the 25 recovery words with the height beside them.

Desktop notifications for incoming Monero are not available: reading a Monero
balance needs the wallet's view key, which never leaves the open wallet
window.

### Wallets stay with their recovery phrase

The network switcher now acts on the active wallet's own recovery phrase. A
network the phrase already has a wallet on switches to that wallet; one it
does not yet have offers to add it for this phrase, even when another phrase
on the device already has that network. Before, picking such a network could
land on another phrase's wallet. A wallet imported from a single key or from
25 Monero words belongs to no phrase and keeps the earlier behaviour.

A Monero wallet imported from its 25 words is now shown for what it is: its
own "25 words" tag in the wallet lists, and Diagnostics says it was imported
rather than printing a derivation path it never had.

The address book shows only the contacts that can receive on the network in
use; contacts saved on other networks stay in the book and show when that
network is active.

## 1.4.2

### Bitcoin BLAKE2b

A new network: Bitcoin BLAKE2b, the Bitcoin Knots proof-of-work fork that split
from Bitcoin at the end of August 2026. It is marked new in the chain list. It
is Bitcoin's history under a different proof of work, so your Bitcoin addresses
are also your addresses there, and a coin you held before the fork sits at the
same address on both chains.

Sends on it are signed with the fork's own signature format (SIGHASH_UNIFIED),
which Bitcoin does not accept, so nothing you send there can be replayed onto
Bitcoin. The other direction is not in the wallet's hands: spending a pre-fork
coin on Bitcoin moves its BLAKE2b twin too, unless you have first sent the
BLAKE2b coins to yourself once. The send review says so.

The network is young, with little mining power, and reaches the wallet through
one server behind the Satori GO gateway. Its price comes from the NonKYC
BTCB2/USDT market.

---

## 1.4.1

### Connecting to a website works the way you would expect

A website that talks to the wallet (Satori Signals, for example) is now always
offered an Evrmore wallet. Before, the wallet handed the site whichever chain
happened to be open, so with Bitcoin open the site received a Bitcoin address,
could not use it, and reported that it could not reach the wallet. Opening the
wallet and switching back to Evrmore was the accidental workaround.

That is gone. The connection request lists your Evrmore wallets and you pick
the one to connect. The site then stays connected to that wallet, whatever you
switch to in the wallet meanwhile, until you disconnect it in Settings >
Connected sites. A site is connected to one wallet at a time. To move a site to
another wallet, press its connect button again: with more than one Evrmore
wallet the request opens with the connected one preselected in a dropdown and
you choose. The request stays a single screen however many wallets you have.

### Requests open the wallet in the side panel

With the wallet in side panel mode (the default on Chrome and Edge), pressing a
site's connect or sign button slides the wallet out in the side panel and shows
the request there, the way MetaMask does. If the wallet is already open, the
request appears in the open window instead of in a separate popup on top of it.

Unlock once. When the wallet is locked, a site's request to sign or send waits
behind the lock screen, with a note saying which site is waiting, instead of
putting a second password box over it. Once you unlock, the request appears
and a signature needs no password again. A send still follows the wallet's own
send rule. When you are done, you are back in the unlocked wallet.

The popup is still used in popup mode, and when a site asks without you
clicking anything, because the browser only lets a click open the side panel.
It now opens in the same place every time, the top right corner of the browser
window that asked, and the message-signing request fits it without scrolling.

Closing the wallet while a request is waiting counts as declining it. The site
is told so, and its next request opens a fresh approval instead of being
refused. A request whose window vanished without an answer also expires on its
own after fifteen minutes.

---

## 1.4.0

### The wallet opens in the side panel now

On Chrome and Edge the wallet docks in the browser's side panel by default and
stays open while you browse, instead of closing the moment you click away. The
toolbar icon opens it there.

If you prefer the old popup, Settings > Appearance > Window turns it off, and
that choice sticks. The control is no longer hidden behind the expert detail
level, because it is now the only way back to the popup. Firefox still starts in
the popup: its sidebar works, but getting there depends on a background listener
in a way Chrome's does not, so it stays opt-in from the same row.

### If you forget your app password, there is now a way back

Until this release a forgotten app password had exactly one answer, and it was a
poor one: start again on a fresh install and re-import every wallet from its
recovery phrase. That brings back the coins and nothing else. It does not bring
back a wallet you imported from a private key you never wrote down, and it does
not bring back your wallet names, your token lists, your hidden assets or the
extra receive addresses you had derived.

There is still nothing on any server. Satori GO holds no account for you, has no
e-mail on file and stores nothing about your password anywhere but your own
computer, so a "reset my password" link of the kind every website has is not
merely missing, it is impossible. Both of the new routes are ones you keep
yourself.

**A recovery code.** In Settings, under Recovery, you can create a code of 32
characters. Enter it on the lock screen behind "Forgot your password?" and you
choose a new password and go straight in, with every wallet, every name and
every setting exactly as it was. The code is shown once and never again, and it
keeps working no matter how many times you change your password afterwards. It
is written in an alphabet with no I, no L, no O and no U, so the characters
people misread when copying by hand cannot appear, and you can type it in any
case, with or without the dashes.

Be clear about what it is: anyone holding that code can open your wallet without
your password. It is not a convenience. Keep it away from where you keep the
password, and do not photograph it.

**A backup file.** Also under Recovery, Satori GO can write a single encrypted
file holding every wallet on this device, with its own password that you choose
at the time. That password is deliberately not your app password: a file
encrypted with the thing you forgot would be useless in the one situation it
exists for. The file names nothing on the outside. Someone who finds it learns
that it is a Satori GO backup and when it was made, and not one thing more, not
even how many wallets are inside.

The recovery code answers "I forgot my password". The file answers "my computer
is gone", which the code cannot, because the code lives on the computer. Keep
the file somewhere else.

Restoring a file replaces everything currently in the extension, so before it
does anything Satori GO shows you what is in the file and names, one by one, the
wallets on this device that the file does not have. Those are what a restore
would remove. Where it is safe, and only where it can be proved safe, you are
offered the gentler option of adding just the wallets you are missing instead.

Your wallets' recovery phrases remain the final backup, and the one that works
even when the extension itself is gone. Settings says so plainly.

### The lock screen says less

The first screen you see now shows a larger Satori mark, the name, one line, and
one field called Password. The heading, the tagline and the sentence explaining
what the password was for are gone: the screen asks for one thing, and it no
longer spends four lines saying so. "Forgot your password?" sits under the
Unlock button.

### Settings is arranged in three groups

Settings had grown to ten rows in one flat column, which meant reading all of
them to find any of them. They are now grouped under Wallet, Security and App.

Recovery has a row and a screen of its own, instead of being the last block of
the longest screen in Settings, which is the worst place for the thing you go
looking for when something has gone wrong. It is not hidden behind the Expert
detail level either, because losing a password is not an expert activity.

A few names changed to say what they actually do. "Transactions" was a button
that exports your history, so it is now "Export history". "Network & Explorer"
and "Visible networks" both began with the same word for two unrelated jobs, so
they are now "Servers & explorer" and "Networks". The block that reveals your
recovery phrase and private key was called "Backup", which since this release
also means the backup file, so it is now called what it shows. The notification
for incoming funds moved out of Security, where it never belonged, into its own
Notifications screen. The address book joins the Wallet group.

### Two settings that asked the same question

Settings had a general "Require password to send" and, for a wallet opened by
your app password, a separate "Ask for the password when sending". They read as
a duplicate, and worse, turning the general one on did nothing for a wallet that
was set to send with nothing typed, with no word anywhere saying why.

Both are still there, because they govern different things and removing either
would change who gets asked for a password. What is new is that each now states
the other. The general setting says when the wallet you are on sits outside it,
and names that wallet; the wallet's own setting says that it overrides the
general one.

### A wallet with no password now asks you for one, once

Satori GO has always let you create a wallet with no password at all. It is
convenient, and it is also the one thing in the wallet that leaves your recovery
phrase readable by anyone who can use your computer: there is nothing to type, so
there is nothing stopping them opening it and spending from it.

From this release, if you have a wallet like that and no app password, Satori GO
asks you to set an app password when it opens, and waits until you do. The screen
says which wallets it is talking about and what it will change. Wallets that
already have their own passwords do not bring up this screen at all, and nothing
about them changes.

Because setting a password you might later forget is a real risk of its own, the
screen offers your recovery phrase FIRST. Those wallets can still be read with
nothing typed at that moment, which is exactly the problem being fixed, so this
is your last easy chance to write the words down. The offer stays on screen while
you choose the password, so you are never asked for a password without a way to
save what you have.

When you set it, only the wallets that had no password move over. They are then
opened by your app password, and they go on sending without asking for one, just
as they did. Wallets with their own passwords are not touched: each asks for its
own password once, the next time you open it, and then moves over too. In the
meantime you have both to remember, and the screen says so rather than leaving
you to find out at a lock screen. Forgetting the app password does not lock you
out of those wallets, because their own passwords still open them.

While that screen is up, a site asking Satori GO to connect, sign or send is
refused with a note telling you to set the password first. Nothing is approved
and nothing is sent.

### One password for the whole wallet, if you want it

Satori GO has always given every wallet its own password. That is still exactly
how it works, and nothing about your wallets changes unless you ask for it.

If you would rather type one password instead of several, Settings > Security
now offers an app password. Once it is set, opening Satori GO asks for that one
password, and you pick a wallet after it.

Your existing wallets move over one at a time, and only when you open them: the
next time you unlock a wallet with the password it already has, it moves to the
app password, and after that the app password opens it. A wallet you never open
stays exactly as it is, keeps its own password, stays in your list, and still
opens the day you come back to it. If you prefer to leave one where it is, the
prompt has a box for that.

Read this part before you set it: there is no way to recover an app password. If
you lose it, the wallets it protects can only be restored from their recovery
phrases, which is what those phrases have always been for. Removing the app
password is not supported in this release; you can change it at any time, and
changing it locks the wallet so you sign in again with the new one.

A wallet you created with no password at all is a real improvement here: once it
moves over it is protected by your app password like any other. It also keeps
sending without asking for a password, which the prompt now says before you
agree to it, the wallet list shows with a "Sends without pw" badge, and Settings
> Security lets you switch off whenever you want.

That switch runs one way for free and one way for a price. Turning the check
back ON, so a send asks for your app password again, takes one tap. Turning it
OFF means money can leave the wallet with nothing typed, so it asks for your
current app password and for you to tick that you understand the risk, which is
what removing a wallet's own password has always cost.

If you open the app lock screen from a wallet's own lock screen, the wallet now
locks properly on the way there, so that screen is a real gate rather than a
picture of one.

Two more things, both about not being locked out. If you set an app password and
some wallet never moved over, the app lock screen can hand you straight to that
wallet's own password, so a forgotten app password never strands a wallet it
never protected. And if you remove every wallet from the device, the app password
goes with them, so the next wallet you create is yours to give a password to
rather than being gated behind the old one.

### Two windows, each on its own wallet

Satori GO can be open in more than one place at once: the toolbar popup, the side
panel and a detached window are separate windows over the same wallets. If two of
them were on different wallets, the second one could change what the first one
did.

The one worth naming: asking for another receive address showed you an address
belonging to the wallet you were looking at, but counted it against the other
wallet, so the wallet that owns that address never knew it existed and never
looked for coins on it. Changing a wallet's password could land on the other
wallet instead. Removing a wallet could lock the wrong window, or leave one
holding a wallet that was no longer there.

Each window now stays on the wallet you opened in it, whatever the other windows
are doing, and every one of those actions goes to that wallet.

### When another window got there first

Two windows can also try to save a change at the same moment. One of them is
refused, and nothing of it is written, which is exactly right. What the wallet
told you about it was not.

Changing a wallet's password said your current password was wrong, when it was
not. Creating or importing a wallet showed you the word "store-conflict".
Renaming a wallet, switching wallet and removing a wallet reported success for
something that had not happened.

They all say the same true thing now: another window changed your wallets,
nothing was changed, please try again.

### A first screen with some life in it

The screen you meet before there is any wallet, and the lock screen behind it,
now sit on a slow drift of connected points in the Satori accent, and they hold
perfectly still if your system or the wallet is set to reduce motion.

### Satori GO reaches EVM networks

This is the largest addition in 1.4.0. Alongside the UTXO networks it has always
had, Satori GO now works on EVM networks: Ethereum, Base, BNB Chain and Epix.

**One account across all of them.** An EVM account is not per network. The same
seed gives you the same address on every EVM chain, exactly as MetaMask does, so
switching network changes what you are looking at and never which address you
are. One seed can hold several accounts (Account 1, Account 2 and so on), they
are added on demand, and Satori GO finds the ones you have already used rather
than making you remember how many there were. The wallet switcher folds each
seed into one row with its accounts underneath, and past eight rows it grows a
search box that matches on name or address.

**Tokens.** You can add an ERC-20 token by contract address, search the network's
public token list by name or symbol, or import what the account already holds.
Import offers two doors and says which is which: "Import trusted" takes only the
tokens Satori GO will vouch for, and "Import all" takes everything with a
balance, which on a busy address means airdrop and spam tokens too. Sending a
token works the same way as sending a coin, including the fee estimate and the
review step.

**Fees and history.** EVM fees are estimated per network with a cap, so a chain
having a bad minute cannot quietly propose an enormous fee. History comes from a
block explorer's API where the network has one, and where it does not, or where
it has fallen behind the chain, Activity says so instead of showing you an empty
list and letting you assume the worst.

Everything reaches these networks through the Satori GO gateway, on the same
terms as the coin networks: no third-party service sees your address directly
from your browser, and there is no API key on your machine to leak.

### The chain list says which chain you mean

Several networks share a name with a better known coin, so every row in the
network switcher now shows the project's own website under its name. That line
is often the only thing that tells two similarly named chains apart, and the EVM
networks carry one now as well.

Networks that are new here are marked "New" beside the name. Two different
things can earn that mark and the wallet does not confuse them: a network that
is genuinely young and thin also raises a caution notice when you open it,
because such a chain can stop producing blocks and leave a payment waiting,
while a network that is simply new to Satori GO gets the mark and no warning. A
mature chain is not called risky just because we added it recently.

With this many networks the list no longer fits the window, so it scrolls.

### Smaller things

Switching wallet, account or network takes you to the Wallet tab, because after
a switch the first thing you want is the balance rather than whatever screen you
happened to be on. Activity says it is loading instead of looking empty while it
reads. In Send, the list of your own wallets folds into a dropdown once there
are more than four, rather than filling the screen with chips.

### Adding a token no longer needs its contract address

The Add token screen searches the network's public token list as you type. Type
a name or a symbol, pick the match, and the contract address is filled in for
you. Adding by address still works, and is still the only way to add a token
that is not on any list.

### Stake EPIX in the wallet

Epix accounts can now stake from inside Satori GO. Open the EPIX asset and press
Stake: the screen shows what you have staked, what it has earned, and every
bonded validator with its commission and voting power, biggest first (jailed
validators are hidden until you ask for them).

Stake also sits beside Send and Receive on the main screen, with a line under
the balance saying how much you have staked and what it has earned once there
is any (your spendable balance stays the big figure), and the validator list can
be ordered by voting power, by commission (cheapest first) or by name.

You can stake with a validator, move a stake from one validator to another,
unstake, and claim your rewards. Every one of those is a real transaction, so
each goes through the same review step and the same confirmation control a send
does: you see the validator's name AND its full address, the amount, and the
exact fee before anything is signed.

Unstaking is the one to read twice. The coins are locked for the chain's
unbonding period (21 days on Epix today), they earn nothing while they are
locked, and they cannot be sent or moved until it ends. The wallet reads that
period from the chain and states it on both the form and the review, so the
figure you see is the chain's own, not a number we wrote down once.

Staked amounts and pending rewards are read from the chain and can lag a block
or two behind a transaction you just made.

Activity says which of your transactions staked, unstaked, moved a stake or
claimed rewards, with which validator and for how much, instead of listing them
as anonymous contract calls.

### Prices come from the Satori GO gateway

Prices come from the Satori GO gateway (CoinGecko and SafeTrade behind it); the
wallet no longer contacts those services directly. One request a minute, to one
host, instead of a separate call per market to two exchanges. The wallet asks
for no permission to reach any exchange any more: `api.coinex.com` and
`safe.trade` are gone from its permissions, replaced by the gateway.

Two things follow from it. EVR shows a fiat value again, which it lost when the
exchange market the wallet could read was delisted. And the credit line the
price sources ask for is in Settings > About.

### Your coins connect through the Satori GO gateway

The wallet's server connections now go through the Satori GO gateway, the same
single host the prices already come from. Our own node sits behind it, so the
wallet no longer reaches it directly, and Settings > Network lists the gateway
as a required server that cannot be removed. Servers you add yourself still work
exactly as before, and are tried after it.

Every coin now prefers the gateway and keeps its usual public servers listed
behind it as the fallback, so an outage on our side costs you the gateway and
nothing else. Ravencoin and Neoxa are the two exceptions, and it is deliberate:
neither has a public server this wallet can safely use, because the generally
available ones do not speak the asset protocol those two networks need, and
falling back to one would show wrong asset balances instead of failing. Both
therefore go through the gateway alone and are offline while it is unreachable.
If you run your own server for either, you can add it in Settings > Network.

### A token has to be listed, not only have a picture

Satori GO now vouches for a token only when it appears in its network's public
token list AND has a picture in the token registry, so a token that merely has an
image served for it is shown as unlisted and keeps its letter badge, and the
"Import trusted" button imports by exactly that same rule.

### A token cannot wear a badge it gave itself

Token names are now drawn without emoji, tick marks, invisible characters or
text-direction tricks and are cut to a sensible length everywhere the wallet
shows them, and the wallet's own warning has become a filled "unlisted" pill
instead of a small triangle, so a token that writes a green tick into its own
symbol can no longer shout louder than the wallet does.

### The privacy policy says what the wallet actually does

PRIVACY.md has been rewritten to describe every request the wallet makes today,
including the gateway's blockchain bridge, the notices and their pictures, and
what an EVM account sends, and it corrects two claims that had gone out of date.

### Balances on the list are readable again

A balance on the asset list and in the hero now shows at most six significant
digits (truncated, never rounded up), the way MetaMask rounds its list. An
18-decimal balance such as 999.999579999999999979 EPIX used to be printed in
full and pushed the fiat value under the 24h chip. Hover the figure for every
digit; the asset detail screen and Send keep the full precision.

### The transaction id you see is your own

When you send, the wallet now checks that the server's answer names the very transaction it signed, and if the answer names anything else it looks your transaction up on the network before deciding what to tell you, so a server can no longer hand you someone else's transaction id.

### Notices from Satori Network on your home screen

Satori Network can now show a short notice above the coin on your home screen, one at a time, with a colour for its kind and a link where it helps; you can close the ones that allow it, and a closed notice stays closed.

When there is more than one notice they take turns in the same spot every three seconds (they hold still while your pointer is on them, and while your system asks for less motion), a notice can carry a picture above its text, a notice you closed comes back only if Satori Network sends that one out again, the coin now sits just under a notice instead of floating in the space below it, and a token list too long for the window says so with a scrollbar and a small arrow that go away when you reach the end.

Every notice now says plainly that it is a message from Satori Network, shows the site a link really leads to next to whatever that link is called, ends with a fixed reminder that Satori GO will never ask for your recovery phrase, and can always be folded away to a single line, so a notice can never hold your screen or pass itself off as the wallet talking.

### Your tokens stay on screen when the network is busy

Your token list and its balances are now remembered on your device, so opening
the wallet shows what it last knew straight away instead of starting empty, and
a read that fails or comes back incomplete leaves every token where it was
(with the usual "network unreachable" notice above it) rather than dropping the
list to the coin alone; a token disappears only when a read that actually
answered for it says the balance is gone.

### More of your tokens fit on the small window

On the toolbar popup the coin, the balance and the Send / Receive row now take
less height once you hold a few tokens, so about six rows of the list are
visible at a glance instead of one, while the roomier layout stays exactly as it
was in the side panel and on a short list. The list is tighter there too, with
slightly smaller type and shorter rows, and nothing on that screen drops below a
size you can comfortably read. The header, the screen's edges and the tab bar
give up their spare padding on that window as well, which fits a seventh row
without shrinking a single letter, a control or the coin.

### Activity pages, and goes further back

A token's own Activity list is now paged the same way the main Activity tab is,
and on the last page both offer "Load older" to fetch history further back than
the first page your network's history service returns, one page per press, with
a plain line saying so when there is nothing older left to fetch.

### Put your token list in the order you want it

The pencil beside "Assets" turns the list into an edit mode where each token
gets a handle you can drag (or move with the arrow keys) to set the order, which
is remembered per account and per network, and a tick box so you can select
several and remove them from the list in one go.

### Neoxa joins the network list

Neoxa (NEOX) is now one of the networks you can pick when you create or import a
wallet. It works the way the others do: its own receiving address, its own block
explorer, its own fee rules, and its own place in the header switcher.

Neoxa carries the same kind of asset layer Evrmore and Ravencoin have, so like
Ravencoin it reaches the chain through one server rather than a public pool: a
server that got assets wrong would not fail loudly, it would show you a balance
of zero for something you hold. That server is now connected, so balances,
history and sending all work.

## 1.3.3

### Open the wallet in the browser's side panel (experimental)

Settings > Expert > Appearance > Window has a new switch, "Open as side panel".
With it on, the next click on the toolbar icon opens Satori GO docked in the
browser's side panel, where it stays open while you browse, instead of the
popup that closes when you click elsewhere. Turn it off to get the popup back.
Chrome and Edge only (Firefox has no such API for extensions). This adds the
`sidePanel` permission on Chrome and Edge; it carries no access to any site or
data, it only lets the wallet register itself as a side panel.

Firefox: the same switch uses Firefox's sidebar. With it on, the toolbar
icon toggles the Satori GO sidebar (it is also in View > Sidebar).

### A header in the usual order

The network picker sits on the left, the wallet name with its address in the
centre, the actions on the right, the way most wallets lay it out. Nothing
overlaps at any width, including a narrow side panel.

### A calmer lock screen

The lock screen shows the wallet you are about to unlock and the password
field, nothing else. "Change" opens the full list of wallets and accounts on
its own screen, with room to read every name.

### Confirm your recovery phrase

Creating a wallet now ends with a short check: three of the twelve words, in
their places, before the wallet opens. It takes ten seconds and catches the
backup that was never actually written down. Importing a phrase is unchanged.

### Warnings before you send

The send screen now tells you when you are sending to an address for the
first time, when an address looks like one you have used before but is not
the same (the pattern address-poisoning scams rely on), and, on EVM chains,
when the address is a contract rather than a wallet. They are warnings, not
blocks; the decision stays yours.

### A face for every account, one address, days in Activity

Every wallet and account has its own small round mark drawn from its address,
so two accounts never look alike in a list. The address sits once, under the
wallet name in the header, and a click copies it. Activity groups its rows by
day.

### A tidier token list

Tokens are ordered by what matters: the chain's own coin first, then holdings
with a known value, then the rest of your holdings, with unlisted tokens
after listed ones and empty balances at the end. An eye button next to "Add
token" (a filter mark) hides zero balances (and remembers); the eye beside
the balance hides every amount on the screen, for when someone is looking
over your shoulder. Rows no longer carry a remove
cross; a token is removed from its own screen. Where a price is known, a
24 hour change sits next to the fiat value.

### Rename wallets from the switcher

Every row in the wallet switcher has a pencil: rename a wallet right there,
Enter saves, Escape cancels. Settings > Wallets still renames too.

---

## 1.3.2

Work done while 1.3.0 was in store review. Nothing here changes what the
wallet asks of your browser: the permissions are untouched.

### The connection state follows you

Every screen in the wallet now shows whether it is actually connected. The main
tabs say it in words; the narrower screens, where a label would not fit, show a
coloured dot that names its state when you hover it. An empty Activity list used
to be ambiguous, since "you have no transactions" and "we could not reach the
network" looked exactly the same. They all read one signal, so they cannot
disagree with each other.

### A copied recovery phrase is cleared sooner

Copying your recovery phrase or a private key already started a 30 second
countdown to wipe it from the clipboard. Now leaving the screen wipes it
straight away, instead of waiting the countdown out. Copying something ordinary
afterwards, an address for instance, is never wiped by this: only the secret is.

Closing the wallet window immediately after copying still skips the wipe, and
that one is not fixable in an extension. The browser only lets a page touch the
clipboard while it is on screen and in focus, which is precisely what a closing
window is not.

### Amounts are exact, at each network's own scale

An amount beyond about 90 million coins could not be converted exactly, and the
send path quietly used the rounded figure. On the networks here that is a real
number rather than a theoretical one: Dogecoin's supply is measured in hundreds
of billions.

The amount you type is now converted straight from the text you entered, so
nothing is rounded on the way and any size is exact. The wallet also reads how
many decimal places a network actually has from that network's own settings,
instead of assuming eight everywhere, which is what makes the above true rather
than merely usually true.

Balances take the same route. They now travel from the network to the screen as
an exact count, instead of being turned into an ordinary decimal number on the
way, so a large balance keeps its last digits and a wallet holding the same coin
on several addresses adds them up exactly rather than nearly.

You get better refusals too. Typing more decimal places than a coin has now says
exactly that, instead of a general complaint about the amount. And a transaction
proposed by a website, the one case where the amount does not come from you, is
still checked before anything is built.

### Coins on addresses the wallet had not derived

Importing a recovery phrase now looks ahead for addresses of that same phrase
that already hold coins, stopping after twenty empty ones in a row, and Settings
has a "Scan for used addresses" button to run it again later. This was the most
likely reason an imported wallet showed a smaller balance than expected: coins
sat on addresses this wallet had simply never derived. Found coins are shown and
can be spent like any other. When the scan cannot finish, because addresses could
not be read or it reached its limit, it says the answer is incomplete rather than
reporting nothing found.

### A passphrase when you create a wallet, not only when you import one

You can add a BIP39 passphrase, sometimes called a 25th word, to a wallet you
create. It is off by default and behind an explicit opt-in, because it is not
for everyone: with a passphrase set, your recovery phrase alone will never
restore the wallet, and nobody can recover a forgotten one. It has to be typed
twice, and the screen that shows your recovery phrase stops calling that phrase
your only backup once you have set one.

### The import screen admits what it cannot check

Several networks share the same private-key prefix. Importing a key whose prefix
matches the selected network now says which other networks use that same prefix,
so a match is not mistaken for proof of where the key came from. It does not
block the import, because a shared prefix is not an error.

### No invented price for Evrmore

The exchange this wallet read the EVR price from delisted the market, so there
is no price to read. The wallet no longer asks for it once a minute. Balances
were never affected; only the dollar figure beside them, which is now simply
absent rather than wrong.

---

## 1.3.0

The release that turns Satori GO from a two-network wallet into a genuinely
multi-chain one.

### Seven networks, one wallet

Satori GO now carries Bitcoin, Litecoin, Dogecoin, Evrmore, Ravencoin,
BitcoinGold and WojakCoin.

Switch between them from the header. Each network gets its own receiving
address, its own servers, its own block explorer and its own fee rules, and the
wallet keeps them apart: the address book, the recipient picker and the send
path all follow the network you are actually on. Adding a network to an existing
wallet takes one click and your password, and derives the new address from the
secret you already have.

Networks are described by their parameters rather than by name, so the next one
is a data entry rather than a rebuild.

### See the fee before you send

The send screen now shows what a transaction will cost, in the coin you are
sending, before you commit to anything.

Where a network genuinely offers a choice, you get fast, normal and slow with
the real price of each. Where it does not, you get one honest figure instead of
three invented ones. You can also set your own rate, checked against that
network's actual floor and ceiling so you cannot accidentally build a
transaction the network will refuse to carry.

### Settings that fit who is using them

Settings opens in a basic mode with the things most people need. Expert mode
adds servers, addresses, connected sites, transaction export and a diagnostics
page showing how much storage the wallet is using and what it is connected to.

### A wallet that tells you when something is wrong

A small network can slow down or stop producing blocks. When that happens the
wallet says so, with the age of the last block, instead of showing a confident
green "synced" while your payment waits for a chain that has stalled. Newer,
thinner networks are marked as such in the network list, with a plain
explanation of what that risk means for your coins.

### Fixed

- **Sending on native segwit networks.** Input verification compared the wrong
  form of a transaction, which stopped every send on those networks. This was
  the most serious fix in the release.
- **The amount shown for a transaction** on a wallet with more than one address.
  It reported one address's movement as if it were the whole wallet's, so a
  small payment out of a large coin could appear enormous. Balances were never
  affected.
- **A transaction reported as failed after it had actually been sent**, which
  invited paying twice.
- **The maximum sendable amount** on segwit networks, which reserved more fee
  than the transaction needed and paid the difference to miners.
- **Recovery phrases of 15, 18 and 21 words** now import. They are valid and
  were being refused.
- **A recovery phrase protected by a BIP39 passphrase** now restores the wallet
  it belongs to. Before, it quietly restored a different, empty one.
- A just-sent transaction appears immediately instead of waiting for a long
  history sync, and the unread badge stops reappearing on wallets with a lot of
  history.
- Wallet history no longer grows without limit, and the wallet says so when a
  server refuses to return the history of a very large address.
- Many smaller corrections across the interface, from a truncated status label
  to a lock screen that could hide its own "create wallet" button.

### Worth knowing

`KNOWN_LIMITATIONS.md` is kept deliberately honest and is worth a minute of your
time. Every one of the seven networks has had a funded send confirmed on mainnet by hand, but there is still no automated end-to-end send test,
and some of these networks are small. Test with a small amount first.
