/**
 * How the daily run is wired on Android, which no JVM test sees: the job Android
 * runs while the app is closed, and what it starts.
 * The rules themselves are DailyTest's and DailyNativeTest's (platforms/android).
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const main = new URL('../../platforms/android/app/src/main/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, main), 'utf8');
const kotlin = (file: string) => read(`java/com/satori/wallet/${file}`);

const phone = () => kotlin('daily/DailyPhone.kt');
const job = () => kotlin('daily/DailyJob.kt');
const plugin = () => kotlin('satorinative/SatoriSectionPlugin.kt');

describe('The daily run’s job on Android', () => {
  it('is a job only Android starts', () => {
    expect(read('AndroidManifest.xml')).toMatch(
      /<service\s+android:name="\.daily\.DailyJob"\s+android:exported="false"\s+android:permission="android\.permission\.BIND_JOB_SERVICE" \/>/,
    );
  });

  it('is one plain job, run after its wait, with a network, and still set after a restart', () => {
    expect(phone()).toContain('.setMinimumLatency(afterMs)');
    expect(phone()).toContain('.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)');
    expect(phone()).toContain('.setPersisted(true)');
    expect(phone()).not.toMatch(/setPeriodic|startForeground|setExpedited/);
    expect(phone().match(/JobInfo\.Builder\(/g)).toHaveLength(1);
    expect(phone()).toContain('override fun pending() = scheduler.getPendingJob(ID) != null');
  });

  // Scheduled while its run still counts as going, Android stops it first, as if something had gone wrong.
  it('is set and cancelled after a run’s end has been told', () => {
    expect(phone()).toContain('main.post { scheduler.schedule(job) }');
    expect(phone()).toContain('main.post { scheduler.cancel(ID) }');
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

  it('is set again as the app starts, where a force stop had taken it', () => {
    expect(plugin()).toMatch(/override fun load\(\) \{\s*DailyPhone\.daily\(context\)\.appStarted\(\)/);
  });
});
