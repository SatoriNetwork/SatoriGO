/**
 * How the daily run is wired on Android, which no JVM test sees: the alarm, what
 * holds the run while the app is closed, and what it starts.
 * The rules themselves are DailyTest's and DailyNativeTest's (platforms/android).
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const main = new URL('../../platforms/android/app/src/main/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, main), 'utf8');
const kotlin = (file: string) => read(`java/com/satori/wallet/${file}`);

const phone = () => kotlin('daily/DailyPhone.kt');
const job = () => kotlin('daily/DailyJob.kt');
const receiver = () => kotlin('daily/DailyReceiver.kt');
const service = () => kotlin('daily/DailyService.kt');
const push = () => kotlin('daily/DailyPush.kt');
const notice = () => kotlin('daily/DailyNotice.kt');
const plugin = () => kotlin('satorinative/SatoriSectionPlugin.kt');

describe('The daily run on Android', () => {
  it('is a job only Android starts', () => {
    expect(read('AndroidManifest.xml')).toMatch(
      /<service\s+android:name="\.daily\.DailyJob"\s+android:exported="false"\s+android:permission="android\.permission\.BIND_JOB_SERVICE" \/>/,
    );
  });

  it('rings by an exact alarm an idle phone honours, which a little used app is not held back for', () => {
    expect(phone()).toContain('override fun exactly(at: Long) = alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring)');
    expect(phone().match(/\bsetExact\w*\(/g)).toEqual(['setExactAndAllowWhileIdle(']);
    expect(phone()).not.toContain('setAlarmClock');
    expect(kotlin('daily/Daily.kt').match(/alarm\.exactly\(/g)).toHaveLength(1);
  });

  // From Android 13 one the person is not asked for; 12 and 12L have only the one they can turn off. 8 to 11 need none.
  it('holds the permissions for it, the one of Android 12 up to 12L only, and asks for no battery exemption', () => {
    const manifest = read('AndroidManifest.xml');
    const held = [...manifest.matchAll(/<uses-permission\s+android:name="android\.permission\.(\w*EXACT_ALARM)"([^>]*?)\s*\/>/g)];
    expect(held.map((m) => [m[1], m[2].trim()])).toEqual([
      ['USE_EXACT_ALARM', ''],
      ['SCHEDULE_EXACT_ALARM', 'android:maxSdkVersion="32"'],
    ]);
    expect(manifest).not.toContain('IGNORE_BATTERY_OPTIMIZATIONS');
  });

  // An exact alarm set where the person turned them off throws, and the app would end at every open.
  it('sets an inexact alarm instead where exact ones are turned off, and waits for no word of that changing', () => {
    expect(phone()).toContain(
      'override fun mayBeExact() = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()',
    );
    expect(phone()).toContain('override fun about(at: Long) = alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring)');
    expect(kotlin('daily/Daily.kt')).toContain('if (alarm.mayBeExact()) alarm.exactly(at) else alarm.about(at)');
    expect(read('AndroidManifest.xml')).not.toContain('SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED');
  });

  it('is held from Android 12 by an expedited job with a network, a plain one where Android refuses that', () => {
    expect(phone()).toContain('if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PhoneJob(app, main) else PhoneService(app)');
    expect(phone()).toContain('.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)');
    expect(phone()).toContain('.setPersisted(true)');
    expect(phone()).toContain('scheduler.schedule(job.setExpedited(true).build()) == JobScheduler.RESULT_SUCCESS');
    expect(phone()).toContain('if (!expedited) scheduler.schedule(job.setExpedited(false).build())');
    expect(phone()).not.toMatch(/setMinimumLatency|setPeriodic/);
    expect(phone()).toContain('override fun pending() = scheduler.getPendingJob(ID) != null');
  });

  // Cancelled while its run still counts as going, Android stops it first, as if something had gone wrong.
  it('is cancelled after a run’s end has been told', () => {
    expect(phone()).toContain('main.post(drop)');
  });

  it('is held before Android 12 by a foreground service, its notice shown and the processor awake', () => {
    expect(read('AndroidManifest.xml')).toMatch(/<service\s+android:name="\.daily\.DailyService"\s+android:exported="false"/);
    expect(service()).toContain('startForeground(');
    expect(service()).toContain('PowerManager.PARTIAL_WAKE_LOCK');
  });

  it('follows its alarm, a restart of the phone and an update of the app', () => {
    expect(read('AndroidManifest.xml')).toMatch(
      /android:name="\.daily\.DailyReceiver"\s+android:exported="false">\s*<intent-filter>\s*<action android:name="android\.intent\.action\.BOOT_COMPLETED" \/>\s*<action android:name="android\.intent\.action\.MY_PACKAGE_REPLACED" \/>/,
    );
    expect(receiver()).toContain('RING -> daily.keptStart(rang = true)');
    expect(receiver()).toContain('Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> daily.keptStart()');
  });

  it('asks the section anew after a change of the clock or the time zone', () => {
    expect(read('AndroidManifest.xml')).toMatch(
      /<action android:name="android\.intent\.action\.TIME_SET" \/>\s*<action android:name="android\.intent\.action\.TIMEZONE_CHANGED" \/>/,
    );
    expect(receiver()).toContain('Intent.ACTION_TIME_CHANGED -> daily.clockChanged()');
  });

  // Hermes' own call for it, which only C++ reaches (src/main/jni): nothing on the screen is started anew.
  it('has a running React Native read a new time zone, which its engine does not look for', () => {
    expect(receiver()).toContain('Intent.ACTION_TIMEZONE_CHANGED -> daily.zoneChanged()');
    expect(phone()).toContain('rezone = { then -> SatoriReact.rezone(then) },');
    const react = kotlin('satorinative/SatoriReact.kt');
    expect(react).toContain('running.runOnJSQueueThread {');
    expect(react).toContain('external fun resetTimezone(runtime: Long): Boolean');
    expect(react).not.toContain('.reload(');
    const native = (name: string) => readFileSync(new URL(`../../platforms/android/app/${name}`, import.meta.url), 'utf8');
    expect(native('src/main/jni/zone/zone.cpp')).toContain('Java_com_satori_wallet_satorinative_SatoriReact_resetTimezone');
    expect(native('src/main/jni/zone/zone.cpp')).toContain('->resetTimezoneCache();');
    expect(native('src/main/jni/CMakeLists.txt')).toContain('zone/zone.cpp');
    expect(native('build.gradle')).toContain("externalNativeBuild.cmake.path 'src/main/jni/CMakeLists.txt'");
  });

  it('starts the section’s headless task', () => {
    expect(phone()).toContain('{ native(app).page() }');
  });

  it('keeps to its own id', () => {
    const ids = (source: string) => [...source.matchAll(/const val (?:ID|EVERY|NOW) = (\d+)/g)].map((m) => m[1]);
    const all = [...ids(phone()), ...ids(kotlin('alerts/AlertsPhone.kt'))];
    expect(all).toHaveLength(3);
    expect(new Set(all).size).toBe(3);
  });

  it('is run again by Android’s backoff where it was cut off, by the app or by Android', () => {
    expect(job()).toMatch(/\.start \{ again ->[\s\S]*?jobFinished\(params, again\)/);
    expect(job()).toMatch(/fun onStopJob\(params: JobParameters\): Boolean \{[\s\S]*?return DailyPhone\.daily\(this\)\.stop\(\)/);
  });

  it('is set again as the app starts, where a force stop had taken its alarm', () => {
    expect(plugin()).toMatch(/override fun load\(\) \{\s*DailyPhone\.daily\(context\)\.keptStart\(\)/);
  });

  // Data only, so that the app's own code runs for it with the app closed: \`rung\` shows it and holds the run.
  it('takes the server\u2019s ring by Google\u2019s push, and tells one Google lowered from a high one', () => {
    expect(read('AndroidManifest.xml')).toMatch(
      /android:name="\.daily\.DailyPush"\s+android:exported="false">\s*<intent-filter>\s*<action android:name="com\.google\.firebase\.MESSAGING_EVENT" \/>/,
    );
    expect(push()).toContain('message.priority == RemoteMessage.PRIORITY_HIGH');
    expect(push()).toContain('DailyPhone.daily(this).rung(high)');
    expect(phone()).toContain('ringed = PhoneService(app)');
  });

  // Google's page on a message's priority: what it shows is posted before onMessageReceived returns. `rung` is the main
  // thread's, and that call is on one of Firebase's.
  it('does not return from the ring before its notice is posted', () => {
    expect(push()).toMatch(/post \{[^}]*\.rung\(high\)\s*rung\.countDown\(\)\s*\}\s*rung\.await\(/);
  });

  // A run is seconds to two minutes: a short service, which takes no permission of its own and no daily cap. Android
  // gives it some three minutes; at its timeout it stops, and the alarm behind the run takes up what is left.
  it('holds a run by a short service, which stops at its timeout, 14\u2019s or 15\u2019s', () => {
    expect(read('AndroidManifest.xml')).toMatch(/android:name="\.daily\.DailyService"[^>]*android:foregroundServiceType="shortService"/);
    expect(read('AndroidManifest.xml')).not.toContain('FOREGROUND_SERVICE_DATA_SYNC');
    expect(service()).toContain('override fun onTimeout(startId: Int) = stopSelf()');
    expect(service()).toContain('override fun onTimeout(startId: Int, fgsType: Int) = stopSelf()');
  });

  // Registered with Google only as the Satori section asks for this phone's id, which it does once it is on.
  it('registers for push only as asked, under the Firebase installation id', () => {
    const manifest = read('AndroidManifest.xml');
    expect(manifest).toContain('<meta-data android:name="firebase_messaging_auto_init_enabled" android:value="false" />');
    expect(manifest).toContain('<meta-data android:name="firebase_messaging_installation_id_enabled" android:value="true" />');
    expect(push().match(/\.register\(\)/g)).toHaveLength(1);
  });

  // The repository is public: the file Firebase starts by is read from outside it, and a build without it has no push.
  it('builds with no push where there is no google-services.json, and asks Google nothing then', () => {
    const gradle = readFileSync(new URL('../../platforms/android/app/build.gradle', import.meta.url), 'utf8');
    expect(gradle).toContain("System.getenv('SATORI_GOOGLE_SERVICES')");
    expect(gradle).toContain('if (!firebase) return');
    expect(gradle).toContain("logger.warn('No SATORI_GOOGLE_SERVICES: this build has NO PUSH.')");
    expect(gradle).not.toContain('com.google.gms.google-services');
    expect(push()).toContain('if (FirebaseApp.getApps(context).isEmpty()) return then(null)');
  });

  // Android ends an app whose service, asked to start in the foreground, shows no notice: one up or not. Stopped before
  // that notice is shown, it ends the app too. A run a job holds already leaves the service nothing to hold.
  it('shows the service’s notice at each start, stops it where a job holds the run, and drops none not up', () => {
    expect(service()).toMatch(/fun onStartCommand\([^\n]*\{(\s*\/\/[^\n]*)*\s*startForeground\(/);
    expect(service()).toContain('val held = DailyPhone.daily(this).start {');
    expect(service()).toMatch(/if \(!held\) \{\s*up = false\s*stopSelf\(\)\s*\}/);
    expect(phone()).toContain('if (DailyService.up) context.stopService(service)');
  });

  // A ring Google had lowered is held by the job, and no service takes its notice over.
  it('takes a ring’s notice away as the job ends', () => {
    expect(job()).toMatch(/\.start \{ again ->[\s\S]*?DailyNotice\.clear\(this\)\s*jobFinished\(params, again\)/);
  });

  it('takes no push of another kind for a ring', () => {
    expect(push()).toMatch(/fun onMessageReceived\(message: RemoteMessage\) \{\s*if \(message\.data\["kind"\] != "daily"\) return/);
  });

  // Registering can hang with no network: the section's call is answered in time, and only once.
  it('gives the push id once, none where registering takes too long', () => {
    expect(push()).toContain('main.postDelayed({ answer(null) }, ID_LIMIT_MS)');
    expect(push()).toMatch(/fun answer\(id: String\?\) \{\s*if \(answered\) return\s*answered = true\s*then\(id\)/);
  });

  it('shows a ring’s notice on the phone, and gives the section the phone’s push id', () => {
    expect(phone()).toContain('notice = { DailyNotice.show(app, it) },');
    expect(phone()).toContain('push = { then -> DailyPush.id(app, then) },');
  });

  // A ring may come to a process new since the run: what it left owed, and the times not yet taken, are read from disk.
  it('keeps what is owed and the starts’ times in the app’s preferences', () => {
    expect(phone()).toContain('get() = preferences.getBoolean(OWED, false)');
    expect(phone()).toContain('set(value) = preferences.edit().putBoolean(OWED, value).apply()');
    expect(phone()).toContain('get() = preferences.getString(TIMES, null)');
    expect(phone()).toContain('if (value == null) remove(TIMES) else putString(TIMES, value) }.apply()');
  });

  // How long each stands is Notice's (DailyTest); that the notification is given it, only this sees.
  it('posts a ring’s notice with its end', () => {
    expect(notice()).toContain('post(context, of(context, text).setTimeoutAfter(notice.standsMs).build())');
  });

  it('asks to notify only over the section as seen, once a process, not where it may and not after a no', () => {
    expect(kotlin('satorinative/SatoriDailyModule.kt')).toContain('SatoriNativeView.up?.askNotices()');
    expect(kotlin('satorinative/SatoriNativeView.kt')).toContain('if (seen) DailyNotice.ask(activity)');
    expect(notice()).toMatch(/fun ask\(activity: Activity\) \{\s*if \(asked \|\| [^\n]*\) return/);
    expect(notice()).toMatch(
      /if \(ContextCompat\.checkSelfPermission\(activity, leave\) == PackageManager\.PERMISSION_GRANTED\) return\s*if \(ActivityCompat\.shouldShowRequestPermissionRationale\(activity, leave\)\) return\s*asked = true\s*ActivityCompat\.requestPermissions\(/,
    );
  });

  // The engine is the JavaScript thread's, and the section is asked for the next start only once it has read the zone,
  // back on the UI thread; with no React Native running, or its JavaScript thread gone, at once.
  it('reads a new time zone on the JavaScript thread, and only then asks the section', () => {
    const react = kotlin('satorinative/SatoriReact.kt');
    expect(react).toContain('host?.currentReactContext ?: return then()');
    expect(react).toMatch(
      /val asked = running\.runOnJSQueueThread \{\s*val read = running\.javaScriptContextHolder\?\.get\(\)\?\.let\(::resetTimezone\)\s[^}]*UiThreadUtil\.runOnUiThread \{ then\(\) \}\s*\}\s*if \(!asked\) then\(\)\s*\}/,
    );
  });
});
