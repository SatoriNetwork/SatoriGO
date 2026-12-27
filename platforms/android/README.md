# The Android app

The same wallet UI as the extension and the iPhone app, in a Capacitor shell. Native code is
only what a web view cannot do, behind `src/platform/native.ts`: `SecureVaultPlugin` (the vault,
sealed with a key in the Android Keystore), `FileSavePlugin` (backup and CSV through the system's
save dialog), `WalletClipboardPlugin` (a copy that is taken back), `MagicKeysPlugin` (Magic's keys, moved
in), `MagicRecordsPlugin` (its channels and multisigs, read back), `PermissionsPlugin` (the camera and Phone data's permissions), `PhoneDataPlugin` (the
location, below), `AlertsPlugin` (money received, told
while the app is closed, below), the Satori site's daily run (below), `SecureWindowPlugin` (a secret on the screen is kept out of
screenshots and recordings, below), `MainActivity`. Kotlin tests run on the JVM.

Capacitor writes nothing to the phone's log, in a debug build either (`loggingBehavior: 'none'` in
`capacitor.config.ts`): it would write every plugin call whole. The page's console is therefore not in
logcat; read it in `chrome://inspect`.

## Ids

| build | application id | name | signed with |
| --- | --- | --- | --- |
| `release` | `com.satori.wallet` (the Play listing Magic has) | Satori | not signed here yet |
| `qa` (the test APK) | `com.satori.wallet.test`, installs beside Magic | Satori Test | the test key |

`versionName` is package.json's. The `qa` versionCode counts minutes, so each test APK installs
over the last; a release needs `-PversionCode=N` above what Play has. `minSdk` 26, `targetSdk` 36
(Play's requirement for updates since 2026-08-31, `variables.gradle`).

## Build the test APK

Needs JDK 21, Node 24, the Android SDK (`ANDROID_HOME`) and `SATORI_TEST_KEY_DIR` set to the test
key's folder (below). From the repo root

    npm run sync:android                                  # web build for Android + cap sync
    cd platforms/android
    ./gradlew --max-workers=2 :app:testDebugUnitTest :app:assembleQa

The APK is `app/build/outputs/apk/qa/app-qa.apk`. The test key (`satori-test.jks` and its
password file) is never in a repo; `SATORI_TEST_KEY_DIR` names its folder. Magic's release key is
never used here.

## Phone data

While its switch is on, `phonedata/LocationService` sends the phone's location to the person's own
neuron: the message OwnTracks posts, to the address in the neuron's QR code, one point when it
starts, one after every 100 m moved (60 s apart, or a tenth less when Android hands a fix over early,
and never for a move shorter than the fix's own accuracy) and one careful fix when the phone goes
still. The numbers are in `Tuning.kt`. A point stays on disk until the server takes it or says it
never will (400, 413), the neuron is forgotten or another one paired, or 5,000 newer ones wait.
`Cadence`, `PointQueue`, `PhoneData`, `PhoneDataAnswers`, `Uploader`, `Pairing` and `Message` have
no Android in them and are tested on the JVM; `LocationService`, `RestartReceiver`, `Phone` and the
plugin are Android around them. It needs Google's location service. The address in a neuron's code is Satori's Ingest
server unless the neuron is set to another; Ingest passes each point on to the neuron.

Its screen is Settings > Phone data (`src/screens/live/LivePhoneData.tsx`). In `npm run dev`,
`?native=36,24&phone=<state>` stands a fake phone behind it (`src/platform/native.dev.ts`, the states
listed there). The dev server forgets the wallet on a reload, so change the state with
`#phone=<state>` on the page already open, then open Phone data again.

## Alerts

While its switch is on, the phone looks while the app is closed for money received, a shared
wallet's payment to sign or a signature on one, and a payment channel's update, and shows a notice
of each. Android's JobScheduler starts `alerts/AlertsJob`: job 7301 every quarter
hour, and job 7302 at once when the switch is turned on and when the open app names an account not
watched before. Both wait for a network and are kept over a restart of the phone; a force stop
cancels them, and the app sets them again when it is opened. `Runs` lets one run go at a time: a
job that comes during a run waits and is run when that one ends. A `Run` opens `CheckPage`, a web
view drawn nowhere, which loads `alerts.html` (`src/alertsPage/`, the check of
`src/services/alerts`) from the app's own files and goes nowhere else. The page asks what to look
at, reads the message relays and the chains' servers and reports each account: `PhoneNotices` posts
its notices and then its state is kept. A run has 5 minutes at most, and 30
seconds where the page's script never starts. Nothing is run while the switch is off, while Android
would show no notice, or with no account to watch. Monero is not watched: it cannot be read without
its view key, which stays locked.

What is kept is in SharedPreferences `alerts`: `on`, `watch` (what to look at, as the open app
wrote it: addresses, never a key), `keys` (its accounts), `state:<account>` (what the runs have
seen and told), `shown:<account>` (what the open app has shown the person), `ran` and `answered`
(when a run last ended, and whether a server answered). Turning the switch off erases all of it.
`Alerts`, `Runs`, `Run` and `PageFiles` have no Android in them and are tested on the
JVM; `AlertsJob`, `AlertsPhone`, `CheckPage`, `PhoneNotices` and the plugin are Android around
them, and `src/platform/androidAlerts.test.ts` reads the settings of theirs that no JVM test sees.

Its screen is Settings > Notifications (`src/screens/live/LiveAlerts.tsx`). In `npm run dev`,
`?native=36,24&alerts=<state>` stands a fake phone behind it (`src/platform/native.dev.ts`, the
states listed there).

## The Satori site's daily run

Every wallet of the Satori site's predicts once a day. The site runs it, keeps which wallets are
done (a run cut off goes on with the rest) and says when the next would start; the app starts it
then, open or not. Its switch is the site's, in the site's own Settings. The app puts
`public/satori-page-daily.js` in every page of the site it shows: `window.satoriGoDaily`, without
which the site runs nothing, and the two questions the app asks over `satoriGoJobPort`, a port
apart from the wallet's: start the run (`window.satori.runDaily()`), and when is the next
(`window.satori.status().daily.next`, the one thing of the status that leaves the page).

There is one job, 7303 (`daily/DailyJob`), set for the next start the site says: it waits for a
network and is kept over a restart of the phone, and where the site says none (off, or no
prediction made yet) there is none. The next start is read when the Satori tab or the app is left
and after each run; a page just set up
is waited on for up to 5 minutes, for the time its first prediction saves. The job is never set more
than 25 hours ahead. After a force stop the app sets the job again when it is opened.

The run is asked of the Satori tab's web view while that is on the screen with the app in front, and
else of `DailyPage`, a web view drawn nowhere, on the site, in the same web view profile, with none of
the wallet's scripts: the phone's wallet does not answer there, so nothing is asked of the person. A
view of the tab's that is not on the screen as a run starts is closed first (Chromium stops a page
out of sight after some minutes, its storage and timers with it), and the tab makes a new one when the
person is next on it: never two pages at once. A run going in the tab's page as the person leaves is
left to that page.
A run has 8 minutes. One cut off there, stopped by Android, failed, or still due when it answers is
run again by Android's backoff (30 seconds, doubled each time, up to 5 hours). There is no
foreground service and no notice. A run's log: `adb logcat -s Daily`.

`Daily` has no Android in it and is tested on the JVM; `DailyJob`, `DailyPhone` and `DailyPage`
are Android around it, and `src/platform/androidDaily.test.ts` reads what no JVM test sees. To run
a job now: `adb shell cmd jobscheduler run -f <application id> 7303`.

## What differs from iOS

- The token swap (Base, Ethereum, BNB Chain, Avalanche) is in the Android app, the same code as the
  extension's, and left out of the iPhone app, which Apple allows no exchange (`swapOff()` in
  `vite.config.ts`).
- Cloud backup is off (`allowBackup="false"`, `res/xml/data_extraction_rules.xml`).
- Magic's keys (`MagicKeys`, `MagicSecrets`, `MagicPrefs`; screen `LiveMagicImport`). The release is
  an update of Magic, so Magic's files and lock key are its own. They are read and never written;
  channels and multisigs are kept sealed in `filesDir/magic-copy`, where a `.done` marker says the
  moving is over. It is written only once everything Magic held is in; until then each open looks
  again, and speaks only when there is something new. The test build installs beside Magic and finds
  nothing (`none`). A screen that only has to know whether Magic kept keys asks `kept`, which opens
  nothing and hands over no value.
- Magic's channels, multisigs and waiting transactions (`MagicRecords`, `src/services/magicRecords.ts`)
  are read back from those copies, before and after the move, and nothing of them is changed. A copy
  that will not open, and a record with a field of the wrong shape, is named to the page.
- Fingerprint or face unlock (`SecureVaultPlugin`, `BiometricVault`, `BiometricKey`). The password
  is sealed with an AES key that an RSA key in the Keystore wraps; the RSA key opens only with a
  prompt (BiometricPrompt, class 3 biometrics) and is destroyed when a finger or face is enrolled,
  as the iPhone's Keychain item is. Saving needs no prompt, reading does. A read deletes the saved
  passwords only for what can never work again: a key store that does not answer is "failed", and no
  new key is made over one that wraps a password, but for the one a save is writing anew. A phone
  whose only biometric is class 2 (many face unlocks) answers `none`, and the app offers nothing.
- Recents shows no picture of the app. The saved picture of an app that was left is turned off
  (`setRecentsScreenshotEnabled(false)` from Android 13; before it the window is secure,
  `FLAG_SECURE`, while the app is paused). Opened over the app, Recents draws its live window
  without pausing it, so `MainActivity` also lays a plain cover over it whenever it is not the top
  app (`onTopResumedActivityChanged`, Android 10 up; `onPause` before), which a system permission
  prompt is too; under the prompts Phone data asks for the cover stays off (`expectPrompt`), so the
  screen's words are read behind them.
- Screenshots of the open wallet are allowed, as on the iPhone, except while a recovery phrase, a
  private key or the recovery code is on the screen, shown or being typed: then the window is secure
  (`FLAG_SECURE`), and no screenshot or screen recording takes it. Such a screen asks through
  `useSecureWindow` (`src/services/secureWindow.ts`), which a new one has to call too. The Satori
  site's screens in its own web view say so themselves (`secret:on`, `secret:off`, over the object
  the view gives the site), which counts only while that view is on the screen and is forgotten
  when a new page takes the screen: a load that leaves the old page there leaves what it said.
  `MainActivity` sets the one flag for these and for Recents by one rule (`SecureWindow`).
- The Satori tab has one bar at a time. The app puts `window.satoriAppBar` in the site's page at its
  start, and only then does the site's bar get a Wallet button; the page says over the same object
  `bar:on` or `bar:off` for its own bar (which at its first look, then at each change) and
  `bar:wallet` for that button, which opens the Wallet tab. Once the page has said `bar:on` the view
  goes down to the phone's edge, over the app's bottom bar: with a page that says nothing, one still
  loading or one that failed, it ends on top of that bar, and `bar:off` takes it back there at once.
  It goes down only when the web view answers that the page's bar is drawn (the word is said before
  that is on the screen). The web view keeps its size through this, so the page has nothing to lay out
  again: a holder around it moves, and what runs on under the holder's end is cut off there, the page
  given that much room at its foot. Under the keyboard the web view ends where its holder does. While
  the view stands over the whole of the app's page, that page is not offered to a screen reader. It is
  hidden, covered and uncovered once the app's page has drawn what changed, since that page is drawn
  by the same process as the site's and may wait its turn, and after a second where no draw is told.
  What the app asks over the tab ends above the app's bar until the shell, taking the view away for it,
  lifts that: the bar does not go from under a site's page that has none.
  The view stays away for as long as such a request waits, on the tab or off it, so a return to the
  tab or an unlock puts nothing of the site over what is asked.
- While one of the app's own such screens is up, the keyboard is asked to learn nothing typed in any
  box of that screen, and to show no suggestions over a box that asks for none itself
  (`autocomplete="off"`: the phrase, key and code boxes, not a wallet's name), which is then told it
  is a password that shows (`SecretKeyboard`, asked by the page's web view, `WalletWebView`). A
  keyboard may leave either request unheeded.
- Back and the return to the app reach the page straight from `MainActivity` (`satori-back`,
  `satori-resume`), not through a plugin listener, which Capacitor wipes at every page start. A Back
  the page does not take (no Back control on the screen, page still loading) sends the app to the
  background. On the way back the cover stays until the page has drawn, so a wallet due to lock is
  not seen first.
- The launch animation is the iPhone's (`LaunchView.swift`), drawn natively over the web view from the
  app's first frame (`launch/`), under the cover, and `Launch` is registered here too. Its numbers are
  written from the Swift file (`npm run launch:android`; a test fails when the two differ). The splash
  screen before it is the plain dark colour, which is all it can paint, so the light behind the mark
  fades in over 0.3 s: the one place it differs from the iPhone's first frame. With animations turned
  off on the phone the mark stands still. The glow round the ink is drawn from Android 12. The phone's
  lock, asked for a wallet with no password, comes once the animation is gone. Its drawing moves by the
  frames drawn, a tenth of a second at most each, so a phone slow to draw as the app opens sees the whole
  brush, only slower; the longest it stays is counted from its first frame on the screen (Android 10 up).
