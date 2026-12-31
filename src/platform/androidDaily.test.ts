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
const plugin = () => kotlin('satorinative/SatoriSectionPlugin.kt');

describe('The daily run on Android', () => {
  it('is a job only Android starts', () => {
    expect(read('AndroidManifest.xml')).toMatch(
      /<service\s+android:name="\.daily\.DailyJob"\s+android:exported="false"\s+android:permission="android\.permission\.BIND_JOB_SERVICE" \/>/,
    );
  });

  it('rings by an alarm an idle phone honours, which asks the person for nothing', () => {
    expect(phone()).toContain('setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring)');
    expect(phone()).not.toMatch(/setExact|setAlarmClock/);
    expect(read('AndroidManifest.xml')).not.toMatch(/EXACT_ALARM|IGNORE_BATTERY_OPTIMIZATIONS/);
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
    expect(receiver()).toContain('RING, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> daily.keptStart()');
  });

  it('asks the section anew after a change of the clock or the time zone', () => {
    expect(read('AndroidManifest.xml')).toMatch(
      /<action android:name="android\.intent\.action\.TIME_SET" \/>\s*<action android:name="android\.intent\.action\.TIMEZONE_CHANGED" \/>/,
    );
    expect(receiver()).toContain('Intent.ACTION_TIME_CHANGED, Intent.ACTION_TIMEZONE_CHANGED -> daily.clockChanged()');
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
});
