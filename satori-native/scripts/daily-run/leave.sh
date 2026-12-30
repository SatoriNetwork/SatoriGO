# One case of leave.mjs, run on the phone as root: puts the day's record where the case starts, with no job booked,
# opens the app and the Satori section as a person does, waits for the case's moment and leaves as a person does.
#   sh leave.sh <the app's uid> <due|first> <home|swipe|tab> <done|going|loading> <PIN> <seconds into loading>
# It books nothing: a job there afterwards is the app's own. The points tapped are those of a 720x1600 screen.
U=$1; STATE=$2; LEAVE=$3; WHEN=$4; PIN=$5; LOADING_S=$6
P=com.satori.wallet.test
F=/data/data/$P/files
DB=$F/satori-device.db
q() { su $U sqlite3 "$1" "$2"; }
field() { q $DB "select ifnull(json_extract(value,'\$.$1'),'') from storage where key='app:daily'" 2>/dev/null; }
focus() { dumpsys window 2>/dev/null | grep -m1 mCurrentFocus; }
# waits for the command `$2...` to hold, $1 seconds at most
await() {
  until_s=$(($(date +%s) + $1)); shift
  until "$@"; do
    [ $(date +%s) -lt $until_s ] || return 1
    sleep 0.3
  done
}
prompt_up() { focus | grep -q BiometricPrompt; }
app_up() { focus | grep -q "$P/com.satori.wallet.MainActivity"; }
app_behind() { ! focus | grep -q $P/; }
tasks() { dumpsys activity recents 2>/dev/null | grep -c "I=$P/"; }
today=$(date +%F)
finished() { [ "$(field day)" = $today ] && [ "$(field last.left)" = 0 ]; }
# a due day's run has begun; the first prediction ever has saved the time of day, and the day's run with it
begun() {
  [ "$(field day)" != $today ] || return 1
  if [ $STATE = first ]; then [ -n "$(field minute)" ]; else [ "$(field run.day)" = $today ]; fi
}

am force-stop $P
# an animation into the recents screen left stuck takes every touch: the launcher is started anew
dumpsys input | grep -A2 FocusedWindows | grep -q recents_animation && { am force-stop com.google.android.apps.nexuslauncher; sleep 5; }
input keyevent 224; wm dismiss-keyguard; sleep 1
if dumpsys activity activities | grep -q mKeyguardShowing=true; then input text $PIN; input keyevent 66; sleep 3; fi
rm -f /data/data/$P/shared_prefs/daily.xml # the start the app keeps: it would book from it as it starts
now=$(date +%s)
if [ $STATE = due ]; then
  minute=$(((now - 120) % 86400 / 60)) # the phone is on UTC
  yesterday=$(date -d @$((now - 86400)) +%F)
  q $DB "update storage set value=json_set(json_remove(value,'\$.run','\$.last'),'\$.minute',$minute,'\$.day','$yesterday','\$.tries',0,'\$.retryAt',0) where key='app:daily'"
  for d in $F/satori-0x*.db; do q $d "update meta set value='$((now - 3600))' where key='next_poll_at'"; done
else
  q $DB "delete from storage where key in ('app:daily','app:wallets','satori-home','satori-game')"
  rm -f $F/satori-0x*.db $F/satori-0x*.db-journal $F/satori-0x*.db-wal
fi
logcat -c

am start -n $P/com.satori.wallet.MainActivity >/dev/null
await 40 prompt_up || { echo "MISSED the app's lock never came"; exit 0; }
# a phone just started is slow to show the PIN's screen, and what is typed before it is lost: typed again then
for try in 1 2 3; do
  sleep 2; input tap 98 1537; sleep 3; input text $PIN; input keyevent 66
  await 20 app_up && break
done
app_up || { echo "MISSED the app did not unlock"; exit 0; }
sleep 4
input tap 620 1549 # the Satori tab

case $WHEN in
  loading) sleep $LOADING_S ;;
  going) await 120 begun || { echo "MISSED no run began"; exit 0; } ;;
  done) await 180 finished || { echo "MISSED the run did not finish"; exit 0; }; sleep 8 ;;
esac

echo "LEAVING $(date +%s) minute=$(field minute) day=$(field day) run=$(field run.day) left=$(field last.left)"
case $LEAVE in
  home) input keyevent 3 ;;
  # while the section loads the app's bar is what shows, with Wallet at the left; once it is up, the section's own
  tab) if [ $WHEN = loading ] && [ $LOADING_S -le 1 ]; then input tap 101 1549; else input tap 625 1551; fi ;;
  swipe)
    input keyevent KEYCODE_APP_SWITCH
    await 15 app_behind; sleep 3 # a busy app is slow to give way, and a fling before the recents screen is up is lost
    input swipe 360 1250 360 0 200; sleep 6 # a fling up on the app's card
    via=fling
    if [ $(tasks) != 0 ]; then
      # In the middle of a run the emulator's recents screen takes no fling: opened from the app it stays stuck on its way
      # in, opened from the home screen it drops the card back (the builds before and after the job was booked at each
      # change alike). The system is then told what the fling tells it, the same removeTask: the process dies the same way.
      am stack remove $(dumpsys activity recents 2>/dev/null | grep -m1 -o "#[0-9]* type=standard I=$P/" | cut -d" " -f1 | tr -d "#")
      sleep 2; via=removeTask
    fi
    echo "SWIPED tasks=$(tasks) via=$via pid=$(pidof $P)"
    input keyevent 3 ;;
esac
echo "LEFT $(date +%s)"
