# Sourced on the phone, as root, by leave.sh and by run.mjs: `open_app <the app's uid's package> <PIN>` opens the app
# and the Satori section as a person does. The points tapped are those of a 720x1600 screen.
focus() { dumpsys window 2>/dev/null | grep -m1 mCurrentFocus; }
# waits for the command `$2...` to hold, $1 seconds at most
await() {
  until_s=$(($(date +%s) + $1)); shift
  until "$@"; do
    [ $(date +%s) -lt $until_s ] || return 1
    sleep 0.3
  done
}
# a phone just started is slow: "isn't responding" boxes come up over what is waited for, and are told to wait
patient() { focus | grep -q "Not Responding" && input tap 214 908; }
prompt_up() { patient; focus | grep -q BiometricPrompt; }
app_up() { patient; focus | grep -q "$P/com.satori.wallet.MainActivity"; }
satori_tab() { input tap 620 1549; }
# not 0 and MISSED why, where the app could not be opened
open_app() {
  P=$1
  # an animation into the recents screen left stuck takes every touch: the launcher is started anew
  dumpsys input | grep -A2 FocusedWindows | grep -q recents_animation && { am force-stop com.google.android.apps.nexuslauncher; sleep 5; }
  input keyevent 224; wm dismiss-keyguard; sleep 1
  if dumpsys activity activities | grep -q mKeyguardShowing=true; then input text $2; input keyevent 66; sleep 3; fi
  am start -n $P/com.satori.wallet.MainActivity >/dev/null
  await 40 prompt_up || { echo "MISSED the app's lock never came"; return 1; }
  # a phone just started is slow to show the PIN's screen, and what is typed before it is lost: typed again then
  for try in 1 2 3; do
    sleep 2; input tap 98 1537; sleep 3; input text $2; input keyevent 66
    await 20 app_up && break
  done
  app_up || { echo "MISSED the app did not unlock"; return 1; }
  sleep 4
  satori_tab
}
# the app taken off the recents screen: what a fling there tells the system
swipe_away() {
  am stack remove $(dumpsys activity recents 2>/dev/null | grep -m1 -o "#[0-9]* type=standard I=$P/" | cut -d" " -f1 | tr -d "#")
}
