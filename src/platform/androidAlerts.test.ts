/**
 * The Android alerts' settings that no JVM test sees: the job Android runs while the app is
 * closed, the check's page kept to itself, and what a notice shows on a locked screen.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const main = new URL('../../platforms/android/app/src/main/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, main), 'utf8');
const alerts = (file: string) => read(`java/com/satori/wallet/alerts/${file}`);

const manifest = read('AndroidManifest.xml');
const jobs = alerts('AlertsPhone.kt');
const page = alerts('CheckPage.kt');
const notices = alerts('PhoneNotices.kt');

describe('The check on Android', () => {
  it('is a job only Android starts', () => {
    expect(manifest).toMatch(
      /<service\s+android:name="\.alerts\.AlertsJob"\s+android:exported="false"\s+android:permission="android\.permission\.BIND_JOB_SERVICE" \/>/,
    );
  });

  it('runs every quarter hour with a network, and is still set after a restart', () => {
    expect(jobs).toContain('setPeriodic(PERIOD_MS)');
    expect(jobs).toContain('PERIOD_MS = 15 * 60_000L');
    expect(jobs).toContain('.setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)');
    expect(jobs).toContain('.setPersisted(true)');
    // Set again, a job starts its quarter hour over: the app opened often would put it off for ever.
    expect(jobs).toMatch(/if \(scheduler\.getPendingJob\(EVERY\) != null\) return/);
  });

  it('has its bridge in its own web view and nowhere else', () => {
    const sources = readdirSync(new URL('java/', main), { recursive: true, encoding: 'utf8' }).filter((f) => /\.(kt|java)$/.test(f));
    const holders = sources.filter((f) => read(`java/${f}`).includes('AlertsBridge"'));
    expect(holders).toEqual(['com/satori/wallet/alerts/CheckPage.kt']);
  });

  it('loads its page from the app and goes nowhere else', () => {
    expect(page).toContain('loadUrl("https://$PAGE_HOST/alerts.html")');
    expect(page).toMatch(/fun shouldOverrideUrlLoading\([^)]*\) = true/);
    expect(page).toContain('served(url.scheme, url.host, url.path, request.isForMainFrame)');
  });

  it('tells its run that the script has started, when it asks what to look at', () => {
    expect(page).toContain('fun input() = input.also { run.spoke() }');
  });

  it('ends its run, not the app, when the web view loses its renderer', () => {
    expect(page).toMatch(/fun onRenderProcessGone\([^)]*\): Boolean \{\s*run\.end\(\)\s*return true/);
  });

  it('is what the app can ask for', () => {
    expect(read('java/com/satori/wallet/MainActivity.java')).toContain('registerPlugin(AlertsPlugin.class);');
  });

  it('tells the app how many accounts it watches, and none before it is told what to watch', () => {
    expect(alerts('AlertsPlugin.kt')).toContain('.put("watched", status.watched ?: JSONObject.NULL)');
  });
});

describe('A notice of money received', () => {
  it('is one for each payment, and sounds once', () => {
    expect(notices).toMatch(/manager\.notify\(\s*alert\.id,/);
    expect(notices).toContain('.setOnlyAlertOnce(true)');
  });

  it("says nothing of the money on a locked screen that hides private words", () => {
    expect(notices).toContain('.setVisibility(NotificationCompat.VISIBILITY_PRIVATE)');
    expect(notices).toContain('.setPublicVersion(publicVersion())');
    expect(notices).toContain('builder(context.getString(R.string.alerts_hidden)).build()');
  });

  it('is under a category named for what is told, which the screen names to a person who has to turn it on', () => {
    const name = read('res/values/strings.xml').match(/<string name="alerts_channel">([^<]+)<\/string>/)![1];
    expect(name).toBe('Money and shared wallets');
    const screen = readFileSync(new URL('../screens/live/LiveAlerts.tsx', import.meta.url), 'utf8');
    expect(screen).toContain(`"${name}" with them.`);
  });

  it('taps through to its own wallet, and to the place in it that the notice names', () => {
    expect(notices).toContain('Uri.fromParts(TAP_SCHEME, alert.walletId, alert.to)');
    expect(alerts('AlertsPlugin.kt')).toContain('tappedTo = data.fragment');
  });

  // Under the shade the app stays in front, and nothing else tells its page of the tap. From behind, the
  // page asks as it comes back, after its lock: told then, it could turn to the wallet ahead of it.
  it('is told to the page at once only while the app is in front', () => {
    expect(alerts('AlertsPlugin.kt')).toMatch(
      /override fun handleOnNewIntent\(intent: Intent\) \{\s*if \(take\(intent\) && \(activity as MainActivity\)\.isInFront\) notifyListeners\("tap", JSObject\(\)\)\s*\}/,
    );
    expect(read('java/com/satori/wallet/MainActivity.java')).toMatch(/public boolean isInFront\(\) \{\s*return inFront;\s*\}/);
  });

  // An app Android killed is made anew with the intent that first started it, which may be a tap long
  // since answered: dropped before the plugins read it, in super.onCreate. A tap just made comes after,
  // as a new intent.
  it('is not tapped again when Android makes the app anew', () => {
    expect(read('java/com/satori/wallet/MainActivity.java')).toMatch(
      /if \(savedInstanceState != null\) getIntent\(\)\.setData\(null\);[\s\S]*super\.onCreate\(savedInstanceState\);/,
    );
  });
});
