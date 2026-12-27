/**
 * How the daily run is wired on Android, which no JVM test sees: the job Android
 * runs while the app is closed, the hidden page, and what the tab's view tells.
 * The rules themselves are DailyTest's (platforms/android).
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const main = new URL('../../platforms/android/app/src/main/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, main), 'utf8');
const kotlin = (file: string) => read(`java/com/satori/wallet/${file}`);

const phone = () => kotlin('daily/DailyPhone.kt');
const job = () => kotlin('daily/DailyJob.kt');
const hidden = () => kotlin('daily/DailyPage.kt');
const view = () => kotlin('satoripage/SatoriPageView.kt');
const plugin = () => kotlin('satoripage/SatoriPagePlugin.kt');
const web = () => kotlin('satoripage/SiteWeb.kt');
const rules = () => kotlin('satoripage/SatoriPageRules.kt');
const script = () => readFileSync(new URL('../../public/satori-page-daily.js', import.meta.url), 'utf8');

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

  it('is not made a hidden page on a phone whose web view cannot run the site', () => {
    expect(phone()).toContain('if (SiteWeb.able) DailyPage(app, run) else null');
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

describe('The hidden page of the daily run', () => {
  it('is on the site, fit for it as the tab’s view is, with no wallet of the phone’s in it', () => {
    expect(hidden()).toContain('SiteWeb.settle(this)');
    expect(hidden()).toContain('loadUrl(SatoriPageRules.START)');
    expect(hidden()).toContain('object : SiteClient()');
    expect(hidden().match(/SiteWeb\.atStart\(/g)).toHaveLength(1);
    expect(hidden()).toContain('SiteWeb.script(context, SatoriPageRules.DAILY_SCRIPT)');
    expect(hidden()).not.toMatch(/satoriGoPort|inpage-evm|satori-page-relay|satori-page-setup|SCRIPTS|startActivity/);
  });

  it('is asked for the run as it arrives, and tells of a page it cannot have or has lost', () => {
    expect(hidden()).toMatch(/onPageFinished[^{]*= whatArrived\(view\) \{ error ->\s*if \(error\) failed\(\) else view\.evaluateJavascript\(SatoriPageRules\.ask\(true\), null\)/);
    expect(hidden()).toMatch(/override fun failed\(\) = tell \{ daily\.failed\(\) \}\s*override fun lost\(\) = failed\(\)/);
  });

  it('that lost its renderer ends its run, not the app', () => {
    expect(web()).toMatch(/fun onRenderProcessGone\([^)]*\): Boolean \{\s*lost\(\)\s*return true/);
  });

  // Never a second page beside the tab's, not for one task.
  it('is taken down at once, its words posted so that none closes it from inside its own callback', () => {
    expect(hidden()).toMatch(/override fun close\(\) \{\s*web\?\.destroy\(\)\s*web = null\s*\}/);
    expect(hidden()).toMatch(/private fun tell\(word: \(\) -> Unit\) \{\s*main\.post \{ if \(web != null\) word\(\) \}\s*\}/);
  });

  it('takes a word from the site’s own page alone', () => {
    expect(web()).toMatch(/if \(text != null && SatoriPageRules\.reachesWallet\(origin, isMainFrame\)\) heard\(/);
    expect(hidden()).toMatch(/SiteWeb\.hear\(this, SatoriPageRules\.JOB_PORT\) \{ text, _, _ -> tell \{ daily\.said\(text\) \} \}/);
  });
});

describe('The Satori tab’s view and the daily run', () => {
  it('has the word too, and its port apart from the wallet’s', () => {
    expect(view()).toMatch(/val SCRIPTS = listOf\([^)]*SatoriPageRules\.DAILY_SCRIPT\)/);
    expect(view()).toMatch(/SiteWeb\.hear\(view, SatoriPageRules\.JOB_PORT\) \{ text, _, _ -> daily\.said\(text\) \}/);
  });

  it('puts the run’s questions through the rules, at each change of how the page stands', () => {
    expect(view()).toContain('override fun ask(run: Boolean) = questions.put(run, sight.load)');
    expect(view()).toMatch(/ask = \{ run -> view\.evaluateJavascript\(SatoriPageRules\.ask\(run\), null\) \},\s*again = \{ reload\(\) \},\s*failed = \{ daily\.failed\(\) \},/);
    expect(view()).toMatch(/if \(moved\) app\.stands\(next\.load\)\s*questions\.stands\(next\.load\)/);
  });

  it('is known to the run while it lives', () => {
    expect(view()).toMatch(/daily\.opened\(this\)/);
    expect(view()).toMatch(/fun destroy\(\) \{\s*app\.secret\(false\)\s*daily\.closed\(this\)/);
  });

  it('tells the run when the tab or the app is left', () => {
    expect(view()).toContain('if (was.tab && !next.tab || was.front && !next.front) daily.left()');
  });

  // DailyTest says what the run does with these. A view made while the app is not in front must not be
  // taken to be in front: nothing would tell it otherwise until the app was.
  it('says whether it is on the screen with the app in front, as it is now, and can be closed', () => {
    expect(view()).toContain('override val running get() = sight.running');
    expect(view()).toContain('var sight = Sight(front = activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))');
    expect(view()).toContain('override fun close() = app.closedForRun()');
  });

  // Not as a lost process: that one is not made again until asked for (`stopped`).
  it('closed for a run is gone before the call returns, and the app’s page is told', () => {
    expect(plugin()).toMatch(/override fun closedForRun\(\) \{\s*page\?\.destroy\(\)\s*page = null\s*stands\(SatoriPageRules\.Load\.CLOSED\)\s*\}/);
  });

  it('is asked by the script’s own names', () => {
    const port = /const val JOB_PORT = "(\w+)"/.exec(rules())![1];
    const file = /const val DAILY_SCRIPT = "([\w.-]+)"/.exec(rules())![1];
    expect(file).toBe('satori-page-daily.js');
    expect(script()).toContain(`window.${port};`);
    expect(rules()).toContain('fun ask(run: Boolean) = "window.satoriGoAsk?.($run)"');
    expect(script()).toContain('window.satoriGoAsk = (run) =>');
  });
});
