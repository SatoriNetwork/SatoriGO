# The Android app

The same wallet UI as the extension and the iPhone app, in a Capacitor shell. Native code is
only what a web view cannot do, behind `src/platform/native.ts`: `SecureVaultPlugin` (the vault,
sealed with a key in the Android Keystore), `FileSavePlugin` (backup and CSV through the system's
save dialog), `WalletClipboardPlugin` (a copy that is taken back), `MagicKeysPlugin` (Magic's keys, moved
in), `MagicRecordsPlugin` (its channels and multisigs, read back), `PermissionsPlugin` (the camera and Phone data's permissions), `PhoneDataPlugin` (the
location, below), `AlertsPlugin` (money received, told
while the app is closed, below), the Satori tab's section and its daily run (below), `SecureWindowPlugin` (a secret on the screen is kept out of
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

## The Satori section

The Satori tab is React Native (`satori-native/`, its own README) inside this app, on one React Native
for the process (`satorinative/SatoriReact`). The APK carries its JavaScript and native libraries for
`arm64-v8a` and `x86_64`, so a 32-bit phone cannot install it. Run `npm ci` in `satori-native/` before a
build. `SatoriSectionPlugin` puts `SatoriNativeView`, over the whole window, on the screen while the app
is on the tab: the section draws its own bar, with a button back to the wallet. Until its first screen
is drawn the app's "Opening Satori" shows. It is hidden, covered (while the wallet asks something over
the tab) and uncovered once the app's page has drawn what changed, or after a second where no draw is
told (`SatoriSectionRules`). A crash of its JavaScript takes the view down and leaves the app; the next
one is made when the person asks for it. It reads one thing of the vault, the Satori keys the wallet
put there (`SatoriKeysStore`), never a key that moves the wallet's money. A signature of the wallet's it asks
for (`SatoriFrame.ask`): one waits at a time, the app's page checks it (`src/services/satoriKeys/sectionAsk.ts`)
and shows it on the wallet's own Sign screen, and the answer goes back.

The web view that showed the Satori website in this tab before is gone. What that site stored on a phone
is left where it is: nothing here reads or clears it.

## The daily run

Every account Satori is on for predicts once a day. The section runs it, keeps which accounts are done
(a run cut off goes on with the rest) and says when the next would start; the app starts it then, open
or not, as the headless task `SatoriDaily` (`satorinative/SatoriDailyEngine`), with no screen. Its
switch is in the section's own settings.

The next start is an alarm at that very time, `setExactAndAllowWhileIdle` (`daily/DailyReceiver`): it rings
with the phone in Doze, and from Android 12 an exact alarm is not counted against the app's standby bucket,
as an inexact one is, which a little used app then waits hours for. The permission for it is `USE_EXACT_ALARM`
from Android 13, which the person is not asked for, and `SCHEDULE_EXACT_ALARM` on 12 and 12L, which they can
turn off ("Alarms & reminders" in the phone's settings); 8 to 11 need none. Where it is off, the inexact
`setAndAllowWhileIdle` is set for the same time, and Android may ring it late: by up to three quarters of
the wait, an hour at most, and longer for a little used app. Android stops the app as it is turned off and
takes the exact alarm with it: the inexact one stands from the next time the app is opened or the phone
restarted. At the time, an expedited job, 7303 (`daily/DailyJob`), holds the run to its end with the network,
in Doze too; where Android refuses one (the day's share used up) a plain job is asked, which an idle phone
holds back. Android 11 and older have no expedited job: a foreground service holds the run
(`daily/DailyService`), with a notice while it goes.

While a next start is kept, an alarm always stands. A run asked for has one set behind it, to ring half an
hour on: should Android drop the job or never start it, or the app's process end with the run going,
that ring asks again. It asks for no second run beside one going, and once the run has answered the alarm
is at the next start.

The section says the next start as it changes while it runs (the first prediction, a run begun or ended,
the switch) and the alarm is set by that at once, so it is there however the app is left, a swipe from
recents too. Where the section says none (off, or no prediction made yet, or no account on) there is none.
Turned off in the wallet with the section not running, the alarm stays until its next start, which finds
nothing to run and takes it away. It is never set more than 25 hours ahead. The kept start sets the alarm
again after a restart of the phone or an update of the app, and, after a force stop, when the app is opened.
The day's time is a local one: after a change of the clock or the time zone a run is held at once, which
runs only what is due and says the next start by the new clock. React Native's engine (Hermes) keeps the
zone it first read, and React Native never has it look again, so a new time zone first has a running one read
it: `resetTimezoneCache`, which only C++ reaches (`src/main/jni/zone`). Nothing on the screen is started anew.

A run has 8 minutes. One cut off there, stopped by Android, failed, or still due when it answers is run
again by Android's backoff (30 seconds, doubled each time) or at the alarm behind it, whichever comes
first; where a service holds it (Android 11 and older, and a ring from outside), by that alarm alone. A run's
log: `adb logcat -s Daily`.

Behind the phone's own alarm stands a ring from outside: the Satori Service, where no prediction of this phone
has come, sends a data-only message of priority high by Firebase (`daily/DailyPush`, `data: {kind: "daily"}`).
The app posts a notification before that call returns and holds the run by the foreground service
(`daily/DailyService`, a short one: a run takes seconds to two minutes, and one still going at Android's limit of
some three is stopped, for the alarm behind it to take up). A message Google has lowered may start none, so the job
holds it then, as it does where Android refuses the service. No run is started while one is held or once the day's
has answered: the notice then says there is nothing to send, or, after a run that left a wallet to try again,
that not all is sent yet. From Android 13 the notification needs the person's leave, which is asked while the section is on
screen and a run is booked, once a process and not again after a no (`daily/DailyNotice`). The section registers the
phone, signed in by the alias of the account in use (`satori-native/src/ring.js`, `POST /api/v1/peer/phone`), and
tells it each start's times (`daily/DailyTimes`). With the last account off there is no alias left to say so by: the
server rings no phone it has not heard from in 7 days, and a ring before then finds no run wanted and shows nothing.
A build needs `SATORI_GOOGLE_SERVICES` (google-services.json, base64, kept outside the repository); without it, which
the build says at its end, and on a phone with no Google services, there is no push and the alarm does it all.

`Daily` and `DailyNative` have no Android in them and are tested on the JVM; `DailyReceiver`, `DailyJob`,
`DailyService` and `DailyPhone` are Android around them, and `src/platform/androidDaily.test.ts` reads what
no JVM test sees. To run one now on a phone with root, with a next start kept, say the clock changed:
`adb shell su 0 am broadcast -a android.intent.action.TIME_SET -n <application id>/com.satori.wallet.daily.DailyReceiver`.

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
  `useSecureWindow` (`src/services/secureWindow.ts`), which a new one has to call too.
  `MainActivity` sets the one flag for these and for Recents by one rule (`SecureWindow`).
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
