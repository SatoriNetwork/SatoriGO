# The Android app

The same wallet UI as the extension and the iPhone app, in a Capacitor shell. Native code is
only what a web view cannot do, behind `src/platform/native.ts`: `SecureVaultPlugin` (the vault,
sealed with a key in the Android Keystore), `FileSharePlugin` (backup and CSV through the share
sheet), `WalletClipboardPlugin` (a copy that is taken back), `MainActivity`. Kotlin tests run on
the JVM.

## Ids

| build | application id | name | signed with |
| --- | --- | --- | --- |
| `release` | `com.satori.wallet` (the Play listing Magic has) | Satori | not signed here yet |
| `qa` (the test APK) | `com.satori.wallet.test`, installs beside Magic | Satori Test | the test key |

`versionName` is package.json's. The `qa` versionCode counts minutes, so each test APK installs
over the last; a release needs `-PversionCode=N` above what Play has. `minSdk` 26, `targetSdk` 36
(Play's requirement for updates since 2026-08-31, `variables.gradle`).

## Build the test APK

On this box: `. /code/android-toolchain/env.sh` (JDK 21, Node 24, the SDK, Gradle's cache and the
test key's folder, all outside the repos), then from the repo root

    npm run android:sync                                  # web build for Android + cap sync
    cd platforms/android
    ./gradlew --max-workers=2 :app:testDebugUnitTest :app:assembleQa

The APK is `app/build/outputs/apk/qa/app-qa.apk`. The test key (`satori-test.jks` and its
password file) is never in a repo; `SATORI_TEST_KEY_DIR` names its folder. Magic's release key is
never used here.

## What differs from iOS

- The gateway (network.satorigo.app) lists the iPhone app's origin, not Android's
  (`https://localhost`), so the app reaches it through the phone's own HTTP (`src/platform/nativeFetch.ts`).
  The Monero engine's worker still goes through the web view and is refused until the gateway
  lists `https://localhost`.
- Cloud backup is off (`allowBackup="false"`, `res/xml/data_extraction_rules.xml`).
- No biometric unlock yet (`SecureVault.biometry` answers `none`).
