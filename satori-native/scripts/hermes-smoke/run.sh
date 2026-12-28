#!/usr/bin/env bash
# The Hermes smoke: does the copied logic run in the phone's own engine? The tests run in Node, so a thing Node has and
# Hermes lacks would pass them all. Builds the app with its React Native part on and the smoke's entry (entry.js) as its
# JavaScript, as an app of its own (…hermes: no other app's data is touched), installs it on the connected phone or
# emulator, has its own job (android/) start the day's task with no screen, prints the one line it answers with and
# removes it:
#   SatoriSmoke: PASS day=<ms of one day's run> modules=<loaded> predictions=<sent>/<of> games=<on the contract>
#   SatoriSmoke: FAIL …
# Exit 0 on PASS. Needs what an app build needs (Android SDK and NDK, JDK, SATORI_TEST_KEY_DIR, `npm ci` here and at the
# repository's root) and adb. ADB=, INSTALL= and GRADLE= say how those are run where the defaults are not it.
# The phone must have been unlocked once since it started: before that Android starts nothing of the app, so no job is
# set, and the run stops after the build and the install with "Could not find job 7399", exit 23 and no SatoriSmoke line.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
native=$(cd "$here/../.." && pwd)
android=$native/../platforms/android
ADB=${ADB:-adb}
INSTALL=${INSTALL:-$ADB install -r}
GRADLE=${GRADLE:-./gradlew}
PKG=com.satori.wallet.hermes
JOB=7399 # SmokeJob's

abi=$($ADB shell getprop ro.product.cpu.abi | tr -d '\r')
node "$here/modules.mjs"
# the web app the Android project is built around
[ -f "$android/app/src/main/assets/public/index.html" ] || (cd "$native/.." && npm run sync:android)
(cd "$android" && ENTRY_FILE=scripts/hermes-smoke/entry.js $GRADLE --no-daemon \
  -PreactNativeArchitectures="$abi" -I "$here/smoke.gradle" :app:assembleQa)

log=$android/app/build/hermes-smoke.log
$ADB uninstall $PKG >/dev/null 2>&1 || true # a run starts with no database and no settings
$INSTALL "$android/app/build/outputs/apk/qa/app-qa.apk"
trap '$ADB uninstall $PKG >/dev/null' EXIT
# the job is asked for by the smoke's receiver, then forced
$ADB logcat -c
$ADB shell am broadcast --include-stopped-packages -n $PKG/com.satori.wallet.satorinative.SmokeReceiver >/dev/null
# an app never opened is in Android's NEVER bucket, where the quota holds a job back, forced or not
$ADB shell am set-standby-bucket $PKG active
$ADB shell cmd jobscheduler run -f $PKG $JOB
line=
for _ in $(seq 160); do # 8 minutes, the day's limit (Daily.LIMIT_MS)
  sleep 3
  $ADB logcat -d >"$log"
  line=$(grep -m1 -o 'SatoriSmoke: .*' "$log" || true)
  [ -n "$line" ] && break
  if grep -q "FATAL EXCEPTION\|Fatal signal" "$log" && grep -q "Process: $PKG\|($PKG)\|>>> $PKG" "$log"; then line='SatoriSmoke: FAIL the app crashed'; break; fi
done
echo "full log: $log"
echo "${line:-SatoriSmoke: FAIL no answer in 8 minutes}"
[[ $line == 'SatoriSmoke: PASS'* ]]
