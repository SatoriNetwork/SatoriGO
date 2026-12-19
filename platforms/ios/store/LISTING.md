# Satori GO for iPhone: App Store listing and review notes (draft)

Fields as App Store Connect asks for them. Pages they point at are drafted in
`site/` (live since 2026-12-18 at satorigo.app/support/ and satorigo.app/privacy/, in `/opt/evm-gateway/landing/site` on the gateway; copy the files there again after an edit).

## Who uploads it

TestFlight and App Store builds are The Humble Mining Co's: team `Q3L54T8FRP`, bundle id `io.satorinet.go`, the values the Xcode project carries. Never Krishna's individual account (`LCSQS5Y6Y5`), which signs only the phone test builds as `com.krizhna.satorigo.dev`. The project enforces it: its "Store build is the company's" build step fails any archive signed otherwise.

## App information

- Name: Satori GO
- Subtitle (30 max): Self custody crypto wallet
- Bundle ID: io.satorinet.go
- Primary category: Finance. Secondary: Utilities
- Age rating: answer No to every content question; the result is 4+. Apple may still list it as 17+ for unrestricted web access: the app has none (links open in Safari).
- Copyright: 2026 Satori Network
- Seller: The Humble Mining Co (team Q3L54T8FRP, organization account)

## URLs

- Support URL: https://satorigo.app/support/
- Marketing URL: https://satorigo.app/
- Privacy policy URL: https://satorigo.app/privacy/

## Promotional text (170 max)

Your keys, on your iPhone. Hold Base, Evrmore, Bitcoin, Ethereum and more in one wallet, and claim the rewards your Satori Neuron earns.

## Description

Send, receive and stake across Base, Bitcoin, Ethereum and more, with keys that never leave your iPhone. Claim your Satori Neuron rewards in a tap.

Satori GO is a self custody wallet made by Satori Network. Your recovery phrase is created on your iPhone, encrypted with your password and kept in the iOS Keychain. There are no accounts and no sign up.

One wallet, many networks
Base, Ethereum, BNB Chain, Avalanche, Evrmore, Ravencoin, Bitcoin, Litecoin, Dogecoin, Monero, Zcash, Bittensor and more. Several wallets side by side, each with its own name.

Send and receive
Scan a QR code or pick from your address book. See the network fee before you confirm. Every send asks for your password.

Satori rewards
If you run a Satori Neuron, see the rewards it earned on Base and claim them into your wallet.

Staking
Stake on the networks that support it, straight from your wallet. Your coins stay under your own keys.

Built for safety
Face ID unlock, automatic lock, the wallet hidden in the app switcher, copied secrets cleared after 30 seconds, and an encrypted backup file you keep where you choose.

No tracking
No analytics, no advertising, no data collection. The source code is public.

## Keywords (100 max)

base,evrmore,bitcoin,ethereum,monero,ravencoin,litecoin,dogecoin,self custody,neuron,rewards,staking

## App privacy (the nutrition label)

Data collection: "No, we do not collect data from this app."

Checked on the gateway 2026-12-18 (read only): in six hours of its logs (42,318 lines) no wallet address appears, IP addresses are written only as short hashes, the logs are capped by size and rotate away, and the proxy in front keeps no request log. The gateway answers each request and keeps no user record, which is outside Apple's definition of collection. Check again if the gateway's logging changes.

## Export compliance

Answered for build 1 (2026-12-18): "None of the algorithms mentioned above". Every encryption the app does goes through iOS: the vault, app key, backups and Monero cache use AES GCM through the web view's `crypto.subtle`, and the network is HTTPS and WSS. Signing, hashing and scrypt are not encryption for this question. `ITSAppUsesNonExemptEncryption` is `false` in Info.plist since commit dedd544, so later builds are not asked.

## Screenshots

`screenshots/1-home.png` to `5-satori.png`, 1320 x 2868 (the 6.9 inch iPhone size; Apple scales them down for the smaller sizes), no transparency. Each is a screen from the app with a short headline. `screenshots/raw/` holds the plain captures, from the iPhone 17 Pro Max simulator with the test wallet on Base (2026-12-18). To redo them, capture the same screens and frame them again.

## Notes for the reviewer

Satori GO is a self custody cryptocurrency wallet, published by The Humble Mining Co, an organization account.

What it does: creates or imports a wallet from a recovery phrase, shows balances and history, sends and receives coins and tokens on the listed networks, and lets a Satori Neuron operator claim rewards the Satori Network already paid to their address.

What it does not do:
- No purchases of any kind, no in app purchases, no subscriptions.
- No NFT features: nothing to mint, buy, sell, list or transfer as NFTs.
- No exchange or swap: the app cannot trade one asset for another.
- No accounts: there is no login and no server holding user funds.
- "Claim" moves rewards the user's own node earned. It is not a purchase, a mint or an airdrop for sale.
- Staking is done by the user's own wallet on chain (Satori pools on Evrmore, network staking on Epix). The app never holds or pools user funds, and pays no yield of its own.

How to test: tap "Create new wallet", choose a password, and follow the backup steps. Receive shows an address and QR code. Funds are not needed to review the screens. To see a wallet with balances and history, tap "Import recovery phrase", enter this test recovery phrase and choose any password: [TEST PHRASE, added in App Store Connect only, never committed here].

Support: satori@satorinet.io, https://satorigo.app/support/
