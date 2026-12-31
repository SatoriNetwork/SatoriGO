# satori-native

The React Native part of the Android app: the Satori section, as native screens, which is the app's Satori tab. The wallet is the rest of this repository and is not changed by anything here.

## The source it is copied from

Logic is copied as code from the Satori website (app.satorinet.io) at its source commit `9cd0f0a`: the same file names and tests, under `src/`. A copied file changes only where the phone or the app needs it, or a test needs keys and paths of its own (the list below says which); what stands in for a browser feature goes behind `src/platform/`. A `docs/...` path in a copied file's comment is a file of the site's own repo, not of this one.

Files that differ from the source, and why. Every other copied file of the logic is the site's, byte for byte.

- `src/neuron/records.js`: `scanClaims()`, which picks of the relays' catalog what a scan for prediction streams checks the signatures of (see `src/neuron/nostr.js` below)
- `src/chain/config.js`: the chain comes from `src/platform/env.js`, as the phone's engine cannot read `import.meta.env`.
- `src/neuron/records.test.js`: a Nostr key made for this test where the site's has its own; DuckDB's `range()` is a recursive query
- `src/nostr/nip04.js`: AES from `@noble/ciphers`, as the phone's engine has no `crypto.subtle`.
- `src/chain/abi.test.js`, `src/chain/config.test.js`: the contracts' own repository is named by `SATORI_CONTRACTS`, not by a fixed path.
- `src/chain/fork.test.js`: the testnet wallets' file of the Safe's test is looked for beside `SATORI_CONTRACTS`, not at a fixed path
- `src/wallets.js`, `src/wallets.test.js`: the list is kept by `src/platform/store.js`, not IndexedDB; `setAsideWalletFile` is not here, as removing a wallet is done in the wallet; nor `withName`, as an account keeps the name the wallet gives it
- `src/neuron/daily.js`: of a wallet's entries in the run's record the latest is its own, as a database set aside here takes a new file name and leaves the old file's entry; and with no wallet its status says no next start, so that the app sets no alarm
- `src/central/index.js`: `phone(body)`, this phone told to the Service for its ring (`src/ring.js`)
- `src/central/{index.js,central.test.js}`: a timeout is told by its signal, not the error's name, as React Native's fetch ends every abort as an `AbortError`
- `src/neuron/devfee.js`, `src/neuron/devfee.test.js`: no `payeeName`, the website's naming of a wallet after its place in the dev fee
- `src/neuron/base.js`, `src/neuron/base.test.js`, `src/neuron/work.js`, `src/neuron/work.test.js`, `src/neuron/health.js`, `src/chain/index.js`, `src/chain/chain.test.js`, `src/chain/fork.test.js`: no Send of the section's own (`send`, `quoteSend`, `checkSend`, the chain's `sendEth`, `sendSatori` and `sendFee`, the `send` task), as Send is the wallet's own screen
- `src/neuron/base.js`: what it takes from the site's `src/pwa/handoff.js` is `src/platform/handoff.js`, as the app has no service worker
- `src/neuron/dailywallet.js`: its comment on `has` and `open` names no `hasDatabase`, as there is none: `app.js` says every account's database is there and `openOpfsDb` makes a missing one. It takes `adopt`, by which an account never opened gets its keys record in the run that holds its database, so that a switch closes it. And a wallet's run, the one in use included, ends with `db.keepHistorySpan`, which the website leaves to the relays' hourly pass: here the app is mostly closed, so an account only the day's run touches would never get that pass, its observations would grow without end, and the poll's read would outlast the time Android gives the job
- `src/neuron/health.js`, `src/neuron/health.test.js`: the phone's words come from `src/parts/phone.js`, and where the site says the Wallet tab the app says the Wallet page, under Menu; the tests expect the app's words where the site's say a browser's
- `src/parts/phone.js`: this is the phone app, always, and it runs the daily job
- `src/parts/record.js`: an unused name is marked for the linter
- `src/parts/theme.js` is not here, nor the site's Appearance setting and header toggle: the section wears the wallet's theme (the frame's `useDark()`)
- `src/parts/{drill,prefs}.js`: without `pctText`, `menuKey` (a sort menu's keys) and `INSTALL_KEY`, which nothing calls, with their tests
- `src/parts/devfeetree.js`: only the layout of the picture (`treeLayout`), not the page that draws it
- `src/parts/format.js`: no words for an engine being downloaded or started (the database is SQLite, built into the app), so `openingText` says only that the database opens, then that the app starts; `engineText` and its test are gone. Nothing here either of what has no caller in the app, with its tests: `pickIndexes`, `forSaleText`, `relaysText`, `rpcTitle`, `ethFeeText`, `lockInText`, `removeWalletText`, `timeOfDay`, `invitedNote` (no invite link opens the app) and `storageText` (the app says only that storage is kept, so Settings writes that)
- `src/parts/{hold,glow}.js`: a line that tells the linter `requestAnimationFrame` is there
- `src/parts/state.js`: ArrowJS `reactive` is `src/parts/reactive.js`, and `useAppState()` draws a screen again. The fields of what was left out are gone (Setup's steps, the passphrase, backup, outside wallets, sub-wallets, scan, the web reminder, the Install card), and `atLoad`, `otherWallets`, `keysFromPhone`
- `src/parts/{market,streams,settings,models}.js`: only what the logic and other screens use of those screens
- `src/parts/parts.js`: the site's `ui/parts.js` as components; the passphrase prompt, the word list and the backup panel left out
- `src/parts/{style,text,draw,satoriMark,kit,table,clipboard,turnOn,motion,swipe}.js`: new here, the look of the site's `style.css` and the pieces the screens share
- `src/parts/contractflow.js`, `src/screens/{PageStatus,Wallet}.js`: while the chain has not said whom an account is staked with (offline, a slow connection) there are no Satori contract checks, and the Wallet page offers no Stake, Unstake or Preload gas. The site says there that it is not staked, asks it to stake and offers Preload gas
- `src/parts/{contractflow,gameflow,format}.js`: what is said of an account staked with this app names no passphrase, one not staked is asked by its wallet to sign each play (the site: asked for its passphrase), and the site's Wallet tab is the Wallet page, under Menu
- `src/parts/{contractflow,dailyrow,gameflow}.js`: otherwise comments only. Here and in the other files of `src/parts`, comments that named the site's docs or browser files, or were untrue of the app, are mended
- `src/screens`: new here, the pages of the site's `src/ui` as React Native screens, with their jest tests; `testApp.js` and `testLayout.js` serve those tests alone, as `src/parts/testWatch.js` does
- `src/parts/*.test.js`: jest; where a test said a browser's words it says the app's. `phone.test.js` keeps only how Satori runs, with the daily job on and off: the site's other sentences are a browser's, or of what the app leaves out
- `src/keys/{keys.js,keys.test.js}`: only the public key, the address, signing and a new secret, with no words and nothing typed; the test uses published secrets and ones made as it runs
- `src/keys/index.js`: only what the copied logic calls: `loadKeys` (no wallet signer, no other alias for a job, and no signer hands out a private key), `connectedRecord`, `linkMessage` (from `keys/link.js`, a file of its own, as the wallet signs that text too), `keepRetired`; `recordFromEntry` is new here (an account's record from its entry in the wallet's vault); no signer locks, as the wallet's lock covers the section; no `recordFromRows`, as a phone has no earlier keys
- `src/keys/atrest.js`: the same `toRest` and `fromRest`, but no secret and no link is ever stored: they are read from the wallet's vault at each load, so there is no device key. An account with Satori off throws. With no key, `toRest` gives the record whole only in Node, for the copied tests; in the app it throws, and nothing is written
- `src/keys/connect.js`: only `connectedWallet`
- `src/keys/{atrest,connect}.test.js`: written again for those two files: the site's cases are of a browser's device key, wallet apps and keys a connected wallet makes or restores
- `src/keys/{vault,vault.native,said}.js`, and `src/keys/{index,atrest.native,vault,vector}.test.js` and `src/keys/vector.json` (the one entry both the wallet's tests and these hold): new here. `vault` is the way to the Kotlin module `SatoriKeys`, which only reads (`vault.native.js` in the app; `vault.js` in Node, where there is none)
- `src/db/index.js`: SQLite's SQL where the site's is DuckDB's; it takes a driver (`src/db/driver.js`), many rows go as `VALUES`, 1,000 to a statement, a relay stream's `active` and `predict` are turned back into true and false, and a fraction for a whole-number column is rounded to the nearest, as DuckDB rounded it (only an exact half can land differently), and one past what the column holds is kept as none (a stranger's announced cadence refuses no write); a NaN is kept as NULL where DuckDB kept NaN (only the engine hands one, as `phi` or `weight` for values near a number's limits). For the phone, where a year of hourly rows is over a million: what is read at each poll and the trim of old rows seek each stream's rows by index (`needHistory`, `unpredicted`, `streams`, `sparks`, `addHistories`, `keepHistorySpan`), an index on a prediction's stream is made at each open (no migration), `markSent` goes 1,000 ids at a time (SQLite takes 32,766 parameters), and `sparks` gives only the listed streams. `checkpoint()` does nothing: a commit is in the file when it returns. A newer version's database that this one can't read says to update the app, where the site says to reload
- `src/db/schema.js`: the same 18 migrations in SQLite: STRICT tables, `AUTOINCREMENT` for the sequences, 1 and 0 for booleans, bare columns beside `max()` for `arg_max`. Migration 7 does nothing: it moved the keys of the site's Docker texts, which a phone's database never held
- `src/db/db.test.js`: raw SQL goes through the driver; the checkpoint test says what SQLite gives (every commit is in the database file, no journal beside it), and the test that the history pass with nothing to do writes nothing looks for no journal where the site's looks at the WAL; the 12 tests of migration 7 are gone with it, but what the last of them held (rows a migration cannot read stop the open, nothing changed) is held with migration 16; DuckDB's `range()` is a recursive query; the refusal of a newer version's database says the app's words; two tests are added: more sent predictions than a statement takes parameters, and the reads of every poll after a year of rows
- `src/db/opfs.js`: SQLite in place of DuckDB on the browser's private files, with the site's names `openOpfsDb` and `opfs://<name>` (the file `<name>`). One step is reported, `open`; `dbFile` is not said of a newer version's database, a locked one, a full disk, a disk I/O error, SQLite running out of memory, or an opener that fails before the file is read. Gone: `connectOpfs` and the download's progress (there is no engine to download); `hasDatabase` (the app opens an account's database, made where there is none); `setAsideOpfsDb` (the app leaves a file that will not open and takes a new name); `readStoredKeys` (the database holds no secret key); `DB_PATH` (`app.js` names each account's file)
- `src/db/recover.js` and its test are not here: nothing is ever set aside by renaming, removed or copied. The app leaves a file that will not open where it is and gives the account a new file name, one write of the wallet list; no wallet is removed; SQLite has no WAL an older version left behind. `src/db/progress.js` and its test are not here either
- `src/db/driver-app.js`, `src/db/opfs.test.js`: new here
- `src/db/{driver,driver-node,driver-app.android}.js`, `src/db/{driver,numbers,whole}.test.js`: new here, SQLite where the site has DuckDB (the phone's op-sqlite, Node's `node:sqlite` in tests)
- `test/memory-db.js`: the site's helper under the same names, on Node's SQLite
- `src/db/{device,device-storage,device-storage.android}.js`, `src/db/device.test.js`: new here, what the site keeps in `localStorage` and IndexedDB, in the app a file of op-sqlite's, `satori-device.db` (in memory in Node)
- `src/session.js`: the record stored holds no secret (`src/keys/atrest.js`); the passphrase's methods (Unlock, a reset, Backup, Send) and the web push's handoff are not here
- `src/session.test.js`: the keys are entries of a stand-in vault, made as it runs; the cases of the passphrase and of the browser's own key are gone, and earlier keys are not stored
- `src/central/login.test.js`: a vector of a key made for this test, signed by eth_account, where the site's has central's
- `src/neuron/dailywallet.test.js`: each wallet's file is a SQLite file of its own; the case of an earlier version's wallet is gone, as a phone holds none
- `src/neuron/nostr.test.js`, `src/neuron/nostr-direct.test.js`: a Nostr key made for this test; SQLite's recursive query where DuckDB has `range()`; the tests of what the scan for prediction streams checks
- `src/neuron/history.test.js`: the chart is read with `src/parts/drill.js`; raw SQL goes through the driver
- `src/neuron/neuron.test.js`: two addresses made for this test where the site's reads them from its `alias-parity.json`
- `src/actions.js`: the site's actions under the same names, their forms plain objects, no page to reach into. Not here, each with its screen: Set up, Import and the word check, outside wallets, Send, Unlock, Lock, a forgotten passphrase, Backup, scanning a code, the Wallets card's add, name, order, remove and sub-wallets, another alias for a job, restoring typed keys, the web reminder (`setReminder`, `gameRemind`), `dismissNotice` (no recovery notice), Install and the page's update, the theme's choice. `pickPool` does nothing: the field is the screen's. The next step's card can be put away; there is no Install card.
- `src/util.js` and, by its `errorWords`, `src/actions.js`, `src/config.js`, `src/central/index.js`, `src/chain/index.js`, `src/nostr/relay.js`, `src/neuron/activity.js`, `src/neuron/base.js`, `src/neuron/daily.js`, `src/neuron/history.js`, `src/neuron/index.js`, `src/neuron/nostr.js`, `src/neuron/pool.js`, `src/neuron/retrain.js`, `src/neuron/reward.js`, `src/neuron/train.js`: a caught error's words for a person are said by that one function, viem's short message first, as its whole one holds the request and the address it went to. `src/central/index.js` also shows nothing of a refusal's body but a string `detail`, as the phone is handed a proxy's error page, which a browser is not; `src/neuron/base.js` then says the status for a merkle drop's 404 with no words. `src/neuron/activity.test.js`, `src/neuron/base.test.js`, `src/central/central.test.js`: the cases for these
- `src/chain/safe.js`, `src/neuron/safe.test.js`: what Safe's service answers with a refusal is shown only where it is JSON, as the service's own is; any other body, a proxy's error page, leaves the status alone. Two cases more, for that
- `src/neuron/nostr.js`: `takeLatest()`, for the day's job: what a neuron about to be stopped still has to take from the relays; it waits for no scan for prediction streams. And that scan is made only where `scanWanted` says so (`app.js`: a screen has asked for the section), so the section the day's job starts by itself reads no catalog: the scan reads the relays' catalog for the pages a screen shows, tens of thousands of announcements, and checks the signatures only of what it could keep or use (`scanClaims` in `src/neuron/records.js`: the streams that claim to be a prediction stream naming its source, those sources, the streams it follows or buys, and its own), newest first until one checks, where the site's checks every one: on a phone a check takes some 50 ms, and checking all of them took over 20 minutes. When a screen opens a section the job started, `scanIfDue()` makes the scan then due
- `src/neuron/base.js`: `idle()`, the schedule's, so the day's job can wait for a check under way
- `src/util.js`, `src/neuron/nostr.js`, `src/neuron/market.js`, `src/chain/channels.js`: signatures, checks and shared secrets are run one at a time, with a turn by the clock (`paced`), so that a loop of them freezes no screen: in the phone's engine one is some 15 times what it is in a browser's, and a day's 100 streams signed in one stretch took about 14 s. What is published is the same. In `app.js`, starting again (another account, a new link) waits for the streams being signed (`ownSigned()`)
- `src/nostr/event.js`: `signEvent` takes the public key from a caller that holds it, and does not work it out for each event
- `src/neuron/{market.js,market.test.js}`, `src/nostr/{event.js,relay.js,satori.js,relay.test.js,satori.test.js,peer.test.js}`: a stranger's listing, announcement or relay message with a field of the wrong kind is passed over, not thrown on, with the cases for it (the test of a direct channel hands over a whole event)
- `src/dailytask.js`: new here, the day's job as React Native's headless task `SatoriDaily`, which `daily/Daily.kt` starts and whose words it reads
- `src/ring.js`, `src/ring.test.js`: new here, this phone's push id and the last starts' times told to the Satori Service, for the ring it sends a phone whose own alarm did not start the day's run
- `src/platform/phone.js`, `src/platform/phone.native.js`, `src/platform/phone.native.test.js` (jest): new here, what `app.js` takes from the phone.
- `src/platform/{env.js,globals.js,globals.native.js,store.js,handoff.js}`, `src/platform/{env.test.js,globals.native.test.js,hermes.test.js,packages.test.js,store.test.js}`, `src/platform/README.md`: new here, what stands in for the browser (that README says what each is)
- `src/app.test.js`, `src/dailytask.test.js`, `src/sample.test.js`, `src/neuron/freeze.test.js`: new here
- `src/asks.test.js`, `src/asks.fork.test.js`, `test/fixtures/sectionAsks.json`: new here, what each button asks the wallet to sign on Base; the file is what the wallet's own test (`src/services/satoriKeys/sectionSeam.test.ts`) puts through its check. The fork one runs only when asked
- `test/fake-rpc.js`, `test/fake-satori.js`, `test/fake-safe-service.js`: they stand in for Base too, not Base Sepolia alone, for those tests
- `src/keys/section.test.js`: new here, the section as it runs on the wallet's keys
- `src/keys/link.d.ts`: new here, the types of `link.js` for the wallet's TypeScript
- `src/secrets.test.js`: new here, the two secrets of an account go nowhere: not to a log, the disk, a request or a screen
- `test/day.js`, `src/smokeday.test.js`, `scripts/hermes-smoke/`: new here, one recorded day of one wallet, run in Node by the test and in the phone's engine by `scripts/hermes-smoke/run.sh`, which loads every copied module there too
- `src/app.js`: the site's `src/main.js` without the page. The wallet gives the keys (each account Satori is on for has its own database, its file named by the account's address, `satori-<address>.db`, and one set aside by the address and the time, so that a stored list lost and built again in another order gives no account another's file and keys, where the website names them by the order they were added; switching starts the section again, and the account Satori was just turned on for is the one in use, as a wallet added on the website is), so there is no Setup, passphrase, backup or `window.satori` (`agent.js` is not copied). The wallet's signer is the app around the section (`src/shell/walletProvider.js`), given for the account the section is on and only once a screen has asked for the section, so the day's job has none; what it signs is asked on the wallet's own screen. A fresh link (`relinkWallet`) the wallet also keeps in the account's entry. Send is the wallet's own screen. Settings' storage line is said at start, not asked of a browser: the database is a file in the app's own folder, so `state.storage` is kept, with no size. ArrowJS `watch` is a few lines over `reactive.js`; the browser's wake events are `platform.onWake`. The day's job (`runDaily`) starts the section as a screen would, less what only a screen needs (the heartbeat and wakes, what follows the state, the training pass, Retrain, the scan for prediction streams), and stops it when done unless a screen has asked for it; a screen that opens while the job has it up gets the scan right then. Gone with the page: the address bar (`go` sets `state.tab`, and `state.section` for the frame to scroll to; it takes a model's id as it is, and refuses no page, as what leads to pages offers only this wallet's), the chips' glow and the hero's easing (the screens'), the web push's handoff, the invite link this page was opened with. Of `main.js`'s functions, not here: what only `agent.js` called (`centralUuid`, `retrainOf`, `exportModels`, `importModels`, `backupFile`), Setup's and the keys' (`saveKeys`, `storeKeys`, `restoreData`, `setup`, `connectTo`, `findConnected`, `reconnect`, `notHere`, `linker`, `setAliasFor`, `restoreKeys`, `unlock`, `resetPassphrase`, `lock`, `autoLock`, `finishUpdate`, `backupOf`, `retiredText`, `markBackup`, `importAgain`), the wallet list's own editing (`addWallet`, `removeWallet`, `removeNeeds`, `reopenWith`, `listedWith`, `checkNewWallet`, `openWalletHere`, `orderWallets`, `nameWallet` and the watcher that named an account after its special role (every account arrives with the wallet's name), `showSubWallets`, `deriveSubWallets`, `useSubWallet`), and `reminderPlayer`, `leaveHandoff`.
- `src/nostr/event.test.js`, `src/nostr/test-relay.test.js`: the key of the fixtures, made for this test, where the site's have their own
- `test/fixtures/nostr-parity.json`, `test/fixtures/nip04-vectors.json`: made again with that key by the site's `scripts/nostr_vectors.py` and `scripts/nip04_vectors.py` (nostr-sdk 0.45.2); the site's `alias-parity.json` is not copied

`test/fixtures` holds the site's files that the copied tests read, `test/fake-*.js` are the site's stand-ins, and `scripts/` the site's scripts that a test runs: two Nostr relay ones, and `fork.mjs`, the local fork of Base Sepolia that `src/chain/fork.test.js` runs against.

## The site's tests that are not here

- `csp`, `llms`, `page`, `style`: the web page's headers, llms.txt, HTML and CSS
- `pwa/*`: install, the service worker and web push
- `keyring`, `keys/{autolock,backupfile,derive,docker,hd,offchain,relay,reset,twokeys,wallet,wipe}`: making, importing, unlocking, backing up and wiping keys, another alias for a job and wallet apps. What the app keeps of these the wallet does
- `db/{progress,recover}`: see above
- `ui/appbar`: the website telling the phone app of its bar; the section draws its own
- `ui/historyentries`: the browser's history; Back is `src/shell/back.js`
- `ui/removal`: a wallet is removed in the wallet
- `ui/scan`: the section scans no code
- `ui/theme`: the section wears the wallet's theme

The site's other `src/ui` tests run under jest, in `src/parts`. The fixtures only the tests above read are not here either.

## Where the data lives

The database is a file a wallet in the app's own files folder (`/data/data/<app>/files/`, where op-sqlite's `ANDROID_FILES_PATH` points), never a cache folder: Android does not clear it to make room. Only clearing the app's data or removing the app does. It is not backed up and not copied to a new phone, the same as the vault: `allowBackup="false"`, and `res/xml/data_extraction_rules.xml` excludes the `file` domain. A database that will not open stays where it is, under its name and with its journal; when the person asks, the account takes a new file name (`src/app.js`). The app never removes or renames a database. SQLite itself settles a journal: it applies an interrupted write to the file as it first reads it, and a journal it cannot read is not applied and goes, at the latest with the next write.

Beside the accounts' databases is `satori-device.db` (`src/db/device.js`): the account list, the day's run, the choices made and the last Home. A damaged one is left under its name and a new file takes its place; what it kept is lost.

The app takes `src/db/driver-app.android.js` and `src/db/device-storage.android.js`, on op-sqlite. Node, where the tests run, takes the files without `.android`: the first opens nothing, the second keeps its values in memory.

## Folders

- `src/{central,chain,engine,neuron,nostr}`: the site's logic
- `src/db`: the database
- `src/keys`: the Satori keys the section is given
- `src/platform`: what the logic needs from the phone in place of a browser
- `src/screens`, `src/parts`: the screens and what they are made of
- `src/shell`: what ties the section into the app

## The frame (`src/shell`)

`Root.js` is the whole section: the header, the page, the menu and the one bar (not there while the keyboard is up), and before Home the screens for opening, a failed start, a database that will not open and no account on. It takes `dark` (the wallet's theme) and `top` and `edge` (the room the phone's own bars take) from the Kotlin that shows it, makes the app (`src/app.js`) once and starts it when the section first opens. What throws while being drawn or started fails only its page, or the section, with "Try again" and the way back to the wallet.

A page is a component in `src/screens`, added with one line in `src/shell/pages.js`. The screen for no account on is `FIRST` there. Which page is open is `state.tab` (`src/parts/state.js`). The frame draws it, with the header, the bar and the scrolling, so a page draws only its content, with no up-and-down `ScrollView` of its own. A page left is kept, with what was typed in it. No `Modal` or `Alert` (lint refuses them): each is a window of its own, which would stand over the wallet's lock screen.

A page gets the prop `a`, the app's actions: `a.go('models')` opens a page, `a.go('service', 'streams')` opens a page at a section (the app's `go` writes it in `state.section`, where the frame reads it, whoever called), `a.openModel(id)` and `a.openStream(id)` open a model or a stream. From `../shell/frame.js` it takes:

- `<Section id="streams">`: what `a.go(page, 'streams')` scrolls to
- `useFold(...ids)`: a `Fold`'s `open` and `onToggle`, for one that is or holds a section of those names, so asking for it opens it
- `useBack(open, close)`: while `open`, Android's Back calls `close` (a list, a question). An open model needs none
- `useDark()`: whether the section is dark
- `HEADING_FONT`: a heading's face, the logo's (Zen Maru Gothic), spread into its style

Back closes the menu, then what the page has open; then it returns along the pages been to, as the site's history does, a model being a page of its own and a stream's detail no step of it. At the first page it is the wallet's.

In a test a page renders alone, with a stand-in for `a`.

To see how the screens look, `node src/shell/pictures.mjs <folder> [page ...]` saves a picture of every page, dark and light, from an emulator that has the picture build: an app of its own (`com.satori.wallet.pictures`) whose entry is `src/shell/pictureEntry.js`, which draws one page on a stand-in for the app, with no real account or data. To build and install it:

```
(cd platforms/android && ./gradlew assemblePictures -PsatoriPictures=true -PreactNativeArchitectures=x86_64)
adb install -r platforms/android/app/build/outputs/apk/pictures/app-pictures.apk
```

## In the Android app

It is in every build of the app, so its packages are installed before one:

```
(cd satori-native && npm ci)
(cd platforms/android && ./gradlew assembleQa)
```

It carries native libraries for `arm64-v8a` (phones) and `x86_64` (emulators), the `reactNativeArchitectures` line of `platforms/android/gradle.properties`, so a 32-bit phone cannot install the app; `-PreactNativeArchitectures=x86_64` builds for an emulator alone. The native compile runs one compiler fewer at a time than the processors Java may use. It needs Android's NDK 27.1.12297006, CMake 3.22.1, and a JDK 17 beside the one Gradle runs on (React Native's plugin is compiled with it).

- `index.js` is what the APK runs: the section (`src/shell/Root.js`) and the day's task. It installs `crypto.getRandomValues` (react-native-get-random-values) before anything else loads, for the screens and the job alike
- The packages with native code in `package.json` are linked by React Native's autolinking: `@op-engineering/op-sqlite` (the database, SQLite built into the app), `react-native-svg`, `react-native-get-random-values`. op-sqlite's Gradle file needs `platforms/package.json` to be there, and `variables.gradle` names its `kotlinVersion` and where react-native-svg finds React Native
- `babel.config.js` writes the version the section shows, `android-<package version>+<commit>`
- `platforms/android/app/react.gradle` and `react.settings.gradle` put React Native into the Gradle build
- `satorinative/SatoriReact.kt` starts React Native, once a process, when the tab is first shown or the day's task is due; a Kotlin module of our own is one line there. A crash of the section's takes its view down and leaves the app running
- on the tab, `satorinative/SatoriNativeView.kt` shows the section over the whole window, its own bar alone; `satorinative/SatoriFrameModule.kt` is what it asks of the app (copy, back to the wallet, a touch of the keyboard's, start again, a signature of the wallet's: `ask`, which `src/shell/walletProvider.js` makes an EIP-1193 provider; one waits at a time, `SatoriSectionPlugin`'s event `request` hands it to the wallet's page and its `answer` brings the answer back). The wallet's page (`src/screens/satoriPage/SatoriPageHost.tsx`, `src/services/satoriKeys/sectionAsk.ts`) checks each and shows it on its own Sign screen: `eth_sendTransaction`, `eth_signTypedData_v4` and `personal_sign`, on Base, for an account Satori is on for (the section asks for the one it is open on), `personal_sign` for that account's link alone. Buying a stream is not offered
- the day's run: `daily/Daily.kt` starts the task `SatoriDaily` (`daily/DailyNative.kt`, `satorinative/SatoriDaily*.kt`; `src/dailytask.js` says what passes)
- `patches/` mends React Native's Gradle plugin, which does not compile on this Gradle as published

## Testing

```
npm ci
npm test
```

`npm test` runs both kinds:

- vitest, in Node, for every `src/**/*.test.js` outside `screens`, `parts` and `shell` that is not a `*.native.test.js`
- jest, with React Native's preset and Testing Library, for the tests in `screens`, `parts` and `shell`, and every `*.native.test.js`: what must be tried with the files the phone takes (`*.native.js`)

`npm run lint` runs eslint.

## The main paths, pressed on a phone

`scripts/main-paths/run.mjs` installs an APK on a phone or emulator with its network on, sets up one wallet and presses the section's main paths by itself, against the live Satori Service and relays:

```
npm ci && (cd .. && npm ci)
MAIN_PATHS_WORDS_FILE=<file with 12 words> node --no-warnings scripts/main-paths/run.mjs <apk> <package> [out-folder]
```

Node 24; `ADB=` and `INSTALL=` say how adb and the install are run where `adb` and `adb install -r` are not it. The words are of a wallet made for this and holding nothing: the same one every run, so the Service gets one account, not one a run. It removes the app of that package first, lets the new one send notifications (Android's prompt would cover a row) and changes no setting of the phone. On a phone with a lock screen, `MAIN_PATHS_PIN=<pin>` opens it where it comes up in a run and answers the app where it asks for the phone's lock, and the run locks the phone at its end. A restart of the phone's SystemUI ends the run after the row it happened in. Three rows need root, by the `su` an emulator's image has, and fail on a phone with none: two read and write the app's own files (the second spoils the account's sealed keys and puts them back), and the day's run with the app closed is asked for by a broadcast only root may send. One line a row, PASS or FAIL with what it read, a picture and the screen's words each in the out folder, and it exits 1 when a row failed. `MAIN_PATHS_DUE=1` adds a last row, a day's run that is due: it sets the phone's time zone for the length of the run (put back after), so only on a phone that is the script's own, and waits for new observations (they come hourly), up to 50 minutes.

## The day's run with the app closed

`scripts/daily-run/run.mjs` asks whether the run starts by itself on an idle phone, on a short day: a start is set a minute or two ahead through the app's own scheduling. Before the wait the phone has to hold an exact alarm for the start itself, rung while idle, its window 0 and no policy of Android's holding it later; a start it holds any other way has failed. The run is then on time within 15 seconds of the start, late after that, and missed more than 30 minutes after it, the phone idle and not woken until then. In `behind` the app, opened on the Satori section, is left for another app and stays alive behind it; in `swiped` it is taken off the recents screen; every other state kills its process. A control keeps the phone on its charger; every other state has it unplugged with its screen off, and may add to that (deep Doze, the rare or restricted standby bucket, a restart, battery saver). In `cancel` the job that holds the run is cancelled as the alarm rings, and the run is on time if it starts at the next alarm, half an hour on. Every state is forced by adb and read back before the wait, but for the standby bucket: what it reads, before and after, is in the table. A start not made in time is recorded with the scheduler's and Doze's words at that moment, and if it is missed the phone is woken, to see whether it starts.

It needs an emulator (root by `su`) with Satori on for its accounts, its first prediction sent, and a test build of its own (`PIN=` opens the app for `behind` and `swiped`):

```
(cd platforms/android && ./gradlew assembleDailytest -PsatoriDailyTest=true)   # install over the test app: same id and key
node --no-warnings scripts/daily-run/run.mjs [out-folder]
```

In `ring` the run is cancelled as in `cancel`, and the closed, idle phone is then rung from outside, as the Satori Service's server is to ring it (`scripts/daily-run/ring.mjs`): the run is on time if it starts within 15 seconds of the ring, it has to run to its answer with the phone still in deep Doze and leave no notification standing, and a ring after it has answered has to open no run. In a stood-in start a second ring while the run is held has to open no second run too (a whole run can be over in seconds, before a second ring lands). `shade` rings the same way and pulls the notifications down while the run is held, for a picture of what a person sees (which wakes the phone). Both need the build made with push (`SATORI_GOOGLE_SERVICES`), the send-only service account to ring with (`SATORI_FCM_SA`) and the phone's push id, which the section tells the Service and nothing else does: `scripts/daily-run/standin.mjs <port> <log>` passes every request on to the real Service but that one, which it logs and answers, and the test reads the id in `STANDIN_LOG`. The account in use is pointed at it by `central_url` in its database (the screens take `https` only; the test build alone takes cleartext), and the section opened once:

```
node scripts/daily-run/standin.mjs 18877 standin.log &   # reached from an emulator as http://10.0.2.2:18877
STATES=ring,ring,shade WHOLE=1 PIN=<pin> STANDIN_LOG=standin.log SATORI_FCM_SA=... node --no-warnings scripts/daily-run/run.mjs [out-folder]
```

`platforms/android/app/src/dailytest` is all that build adds: a receiver adb's shell alone can reach, which books a run, and a stand-in for the section's task, which holds the processor and asks the Service's public pages for as long as a whole run takes. The first and last start are whole runs and send real predictions (the script makes the day's run due for them by writing its record); the ones between are stood in for. It changes none of Android's quotas, so a short day spends the day's share of the rare and restricted buckets faster than a phone's one run a day. The phone is restarted before the first start, and `PIN=<pin>` opens its lock after a restart where it has one. Its head lists the settings (`STATES`, `WHOLE`, `LEAD`, `PIN`). It writes `table.md`, one line a start, and for each start its log and what `dumpsys` said of its alarm, its job and the processes that ended; it exits 1 when a start was late or missed, unfinished or without network.

`scripts/daily-run/leave.mjs` asks whether the run is booked however the person leaves the app: by Home, by a swipe from recents or by another tab, once the run finished or while it goes, with a day due as the app is opened and with the first prediction ever (then also while the section still loads). One line a case: what is booked (the alarm, or the job that holds a run), what for, and the next start by the day's record. It books nothing itself. In the middle of a run the emulator's recents screen takes no fling: the app's task is then removed by adb, the call a fling makes, and the row says so.

```
PIN=<the app's lock> node --no-warnings scripts/daily-run/leave.mjs [out-folder]
```

It runs on the app as built for testing (no build of its own), on a 720x1600 emulator set to UTC, with Satori on for its accounts, and its runs send real predictions. The `first` cases delete the app's databases, so it copies the app's files aside and puts them back at the end. Its head lists the cases (`CASES`); `leave.sh` is its part on the phone, and `open.sh` what both scripts open the app with there.

