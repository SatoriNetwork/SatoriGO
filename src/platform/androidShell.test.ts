/**
 * The Android shell's own settings that no screen test can see: the system bars are dark, with light
 * icons, until the page has said its theme, and then are painted by it; nothing of the wallet
 * shows while another thing is in front of it; Back and the return to the app reach the page
 * straight from the activity, never through a plugin listener, which a page start wipes; and when a
 * copied secret is looked for again.
 */

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const activity = readFileSync(
  new URL('../../platforms/android/app/src/main/java/com/satori/wallet/MainActivity.java', import.meta.url),
  'utf8',
);
const clipboardPlugin = readFileSync(
  new URL('../../platforms/android/app/src/main/java/com/satori/wallet/WalletClipboardPlugin.kt', import.meta.url),
  'utf8',
);
const savePlugin = readFileSync(
  new URL('../../platforms/android/app/src/main/java/com/satori/wallet/FileSavePlugin.kt', import.meta.url),
  'utf8',
);
const satoriPlugin = readFileSync(
  new URL('../../platforms/android/app/src/main/java/com/satori/wallet/satoripage/SatoriPagePlugin.kt', import.meta.url),
  'utf8',
);
const locationService = readFileSync(
  new URL('../../platforms/android/app/src/main/java/com/satori/wallet/phonedata/LocationService.kt', import.meta.url),
  'utf8',
);

describe('Recents on Android', () => {
  // Opened over the app, Recents draws its live window, not a saved picture, and does not even
  // pause it: all the app is told is that it is no longer the top one.
  it('covers the wallet as soon as the app is no longer the one in front', () => {
    // Android 10 and newer say which app is in front, and a loss of the window's focus can be the only
    // word of it; an older one only pauses. When each word counts is FrontReturn's (FrontReturnTest):
    // here, that the activity asks it, and does nothing on its own.
    expect(activity).toMatch(
      /void onTopResumedActivityChanged\(boolean isTop\) \{\s*super\.onTopResumedActivityChanged\(isTop\);\s*boolean back = frontReturn\.top\(isTop\);\s*if \(!isTop\) leave\(\);\s*else if \(back\) comeBack\(\);\s*\}/,
    );
    expect(activity).toMatch(
      /void onWindowFocusChanged\(boolean hasFocus\) \{\s*super\.onWindowFocusChanged\(hasFocus\);\s*if \(frontReturn\.focusLeaves\(hasFocus\)\) leave\(\);\s*else if \(frontReturn\.focusReturns\(hasFocus\)\) comeBack\(\);\s*\}/,
    );
    // Told before the way out for a prompt: untold of one loss, FrontReturn owes no return ever again.
    expect(activity).toMatch(/void leave\(\) \{\s*frontReturn\.left\(\);\s*if \(promptNext\) \{/);
    expect(activity).toMatch(/VERSION_CODES\.Q\) leave\(\);/);
    expect(activity).toMatch(/cover\.setVisibility\(View\.VISIBLE\)/);
  });

  // The picture the system saves of an app that was left, which the cover is not in time for.
  it('has no picture of the wallet saved, before Android 13 or from it on', () => {
    expect(activity).toContain('setRecentsScreenshotEnabled(false)');
    // Before 13 the window is secure while the app is paused: that the rule says so is SecureWindowTest's.
    expect(activity).toMatch(/void onPause\(\) \{\s*paused = true;\s*secureWindow\(\);/);
    expect(activity).toMatch(/void onResume\(\) \{\s*super\.onResume\(\);\s*paused = false;\s*secureWindow\(\);/);
    expect(activity).toMatch(
      /void secureWindow\(\) \{\s*if \(SecureWindow\.wanted\(secretOnScreen, secretOnPage, paused, Build\.VERSION\.SDK_INT\)\) \{\s*getWindow\(\)\.addFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\);\s*\} else \{\s*getWindow\(\)\.clearFlags\(WindowManager\.LayoutParams\.FLAG_SECURE\);/,
    );
  });

  // The web view's first frame on the way back is the one it drew last: the open wallet, though
  // the page is about to lock it.
  it('takes the cover off only once the page has heard of the return and drawn it', () => {
    expect(activity.match(/cover\.setVisibility\(View\.GONE\)/g)).toHaveLength(3); // at the start, with no web view, and drawn
    expect(activity).toMatch(
      /evaluateJavascript\("window\.dispatchEvent\(new Event\('satori-resume'\)\)",[\s\S]*?postVisualStateCallback\([\s\S]*?cover\.setVisibility\(View\.GONE\)/,
    );
  });
});

describe('A secret on the screen on Android', () => {
  const plugin = () =>
    readFileSync(new URL('../../platforms/android/app/src/main/java/com/satori/wallet/SecureWindowPlugin.kt', import.meta.url), 'utf8');

  // Set or cleared in a second place, one of those that ask for the flag would undo the other.
  it('sets the flag that Recents sets, in the one method and nowhere else', () => {
    expect(activity.match(/(add|clear|set)Flags\(/g)).toEqual(['addFlags(', 'clearFlags(']);
    expect(activity).toMatch(/void secretOnScreen\(boolean \w+\) \{\s*secretOnScreen = \w+;\s*secureWindow\(\);/);
    expect(plugin()).not.toContain('Flags(');
  });

  it('is told by a plugin started with the app, on the thread the window belongs to, and answers after', () => {
    expect(activity).toContain('registerPlugin(SecureWindowPlugin.class);');
    expect(plugin()).toMatch(/runOnUiThread \{[^}]*secretOnScreen\(on\)\s*call\.resolve\(\)/);
  });

  // A page that reloads or dies says nothing more. Until the new one is what is shown, the old one's
  // last frame still is. And Capacitor drops a listener that a plugin adds as it loads: this one is
  // told to the bridge's builder, before the bridge is made.
  it('is over once the page is gone', () => {
    expect(activity).toMatch(/bridgeBuilder\.addWebViewListener\(new WebViewListener\(\)[\s\S]*super\.onCreate\(savedInstanceState\);/);
    expect(activity).toMatch(/void onPageCommitVisible\([^)]*\) \{\s*secretOnScreen\(false\);/);
    expect(activity).toMatch(/boolean onRenderProcessGone\([^)]*\) \{\s*secretOnScreen\(false\);/);
  });
});

describe('The keyboard over a secret on Android', () => {
  const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const capacitor = 'node_modules/@capacitor/android/capacitor/src/main';
  const layout = 'res/layout/capacitor_bridge_layout_main.xml';
  const tags = (xml: string) => xml.replace(/<!--[\s\S]*?-->\s*/g, '');

  // The app's layout takes the place of Capacitor's by its name alone: one renamed or changed there
  // would leave this one behind, with nothing said.
  it("is asked by the app's own web view, in Capacitor's layout with that alone changed", () => {
    expect(read(`${capacitor}/java/com/getcapacitor/BridgeActivity.java`)).toContain('R.layout.capacitor_bridge_layout_main');
    expect(tags(read(`platforms/android/app/src/main/${layout}`))).toBe(
      tags(read(`${capacitor}/${layout}`)).replace('com.getcapacitor.CapacitorWebView', 'com.satori.wallet.WalletWebView'),
    );
  });

  // Set before the call to super they would be written over by the web view's own.
  it('puts to the keyboard what SecretKeyboard asks, over what the web view has said of the box', () => {
    const view = read('platforms/android/app/src/main/java/com/satori/wallet/WalletWebView.kt');
    const after = 'super\\.onCreateInputConnection\\(outAttrs\\)[\\s\\S]*^\\s*';
    for (const field of ['inputType', 'imeOptions']) {
      expect(view).toMatch(new RegExp(`${after}outAttrs\\.${field} = SecretKeyboard\\.${field}\\(outAttrs\\.${field}, secret\\)`, 'm'));
    }
  });

  it('is told by the activity whether a secret is on the screen', () => {
    expect(activity).toMatch(/boolean isSecretOnScreen\(\) \{\s*return secretOnScreen;\s*\}/);
  });

  it('is told anew of a box focused before the secret was said, and only as that changes', () => {
    expect(activity).toMatch(/void secretOnScreen\(boolean \w+\) \{[^}]*if \(shown != keyboardSecret[^}]*keyboardSecret = shown;[^}]*restartInput\(page\)/);
  });

  // A theme's wrapper round the view's context must neither crash a tap on a box nor quietly end the rule.
  it("finds its activity behind whatever wraps the view's context, and takes a secret to be there where it finds none", () => {
    const view = read('platforms/android/app/src/main/java/com/satori/wallet/WalletWebView.kt');
    expect(view).not.toMatch(/context as MainActivity/);
    expect(view).toMatch(/firstWithin<Context>\(context, \{ \(it as\? ContextWrapper\)\?\.baseContext \}\) \{ it is MainActivity \}/);
    expect(view).toMatch(/isSecretOnScreen != false/);
  });
});

// The Satori site's own screens show its wallet's words and keys in a web view beside the app's page: it
// says so by the object that view gives it, and what takes its page away is the view's to see. What the
// words are and when they count is SatoriPageRulesTest's: here, that the view and the activity ask.
describe("A secret on the Satori page's screen on Android", () => {
  const view = () =>
    readFileSync(new URL('../../platforms/android/app/src/main/java/com/satori/wallet/satoripage/SatoriPageView.kt', import.meta.url), 'utf8');

  it('is heard from the site alone, and never passed to the wallet', () => {
    expect(view()).toMatch(
      /if \(text != null && SatoriPageRules\.reachesWallet\(origin, isMainFrame\)\) \{\s*val secret = SatoriPageRules\.secretSaid\(text\)\s*val bar = SatoriPageRules\.barSaid\(text\)\s*when \{\s*secret != null -> see\(sight\.hears\(secret\)\)\s*bar == Bar\.WALLET -> app\.walletAsked\(\)\s*bar != null -> standing\(sight\.hearsBar\(bar == Bar\.ON\)\)\s*else -> \{\s*reply = proxy\s*app\.said\(/,
    );
    expect(view().match(/secret = |hears\(/g)).toEqual(['secret = ', 'hears(']); // the word read, and heard once
  });

  it('is told to the window before the page is put on the screen, and let go with the view', () => {
    expect(view()).toMatch(/if \(next\.secure != was\.secure\) app\.secret\(next\.secure\)\s*view\.visibility = /);
    expect(view()).toMatch(/fun destroy\(\) \{\s*app\.secret\(false\)/);
    expect(view()).toMatch(/fun happened\(event: Event\) \{\s*val next = sight\.after\(event\)/); // a page anew has none
    expect(satoriPlugin).toMatch(/override fun secret\(shown: Boolean\) = \(activity as MainActivity\)\.secretOnPage\(shown\)/);
  });

  // A load can end with the old page still there, so its start forgets nothing: the page before is gone
  // when the web view says it is drawn no more. What that does to the word is SatoriPageRulesTest's.
  it('tells the rules when a new page has taken the screen, before it is put on the view', () => {
    expect(view()).toMatch(/fun onPageCommitVisible\(view: WebView, url: String\) \{\s*happened\(Event\.COMMITTED\)\s*arrived\(\)\s*\}/);
  });

  // The frame the words were taken out of is still shown for a moment.
  it('holds the window until the screen has drawn without it', () => {
    expect(activity).toMatch(
      /void secretOnPage\(boolean shown\) \{\s*secretOnPage = shown;\s*if \(shown\) \{\s*secureWindow\(\);\s*return;\s*\}\s*View screen = getWindow\(\)\.getDecorView\(\);\s*screen\.postOnAnimation\(\(\) -> screen\.postOnAnimation\(this::secureWindow\)\);/,
    );
  });
});

// The site draws a bar of its own, and the view then takes the app's bar's room; what its words do is
// SatoriPageRulesTest's. The app's page is drawn by the same process as the site's and waits its turn behind
// it, so neither way of the handover may wait for that page to act.
describe('The Satori page’s own bar on Android', () => {
  const view = () =>
    readFileSync(new URL('../../platforms/android/app/src/main/java/com/satori/wallet/satoripage/SatoriPageView.kt', import.meta.url), 'utf8');

  it('lays the view out itself at each change, before it is seen, and tells the app’s page how it stands', () => {
    expect(view()).toMatch(/fun see\(next: Sight\) \{\s*val was = sight\s*sight = next\s*lay\(\)/);
    expect(view()).toMatch(/fun show\(top: Double, overBar: Double, edge: Double, dark: Boolean\)/);
    expect(satoriPlugin).toMatch(/made\.show\(at\("top"\), at\("bottom"\), at\("edge"\), /);
    // The app's page is told how the page stands, not of the bar: it has nothing to do about it.
    expect(view()).toMatch(/val moved = next\.load != sight\.load\s*see\(next\)\s*if \(moved\) app\.stands\(next\.load\)/);
    expect(satoriPlugin).toMatch(/notifyListeners\("load", JSObject\(\)\.put\("state", load\.name\.lowercase\(\)\)\)/);
  });

  // At the site's word its bar is laid out and not yet on the screen. What makes the word count, and what
  // makes an answer too late, is SatoriPageRulesTest's: here, that the view asks its web view and only the
  // answer marks the bar drawn.
  it('goes down over the app’s bar only in the web view’s answer that the site’s is drawn', () => {
    expect(view()).toMatch(/bar != null -> standing\(sight\.hearsBar\(bar == Bar\.ON\)\)/);
    expect(view()).toMatch(/view\.visibility = if \(next\.visible\)[\s\S]*?if \(next\.asksAnew\(was\)\) awaitBar\(next\.turn\)/);
    expect(view()).toMatch(
      /private fun awaitBar\(turn: Int\) = view\.post \{\s*if \(view\.parent == null\) return@post\s*view\.postVisualStateCallback\(turn\.toLong\(\), object : WebView\.VisualStateCallback\(\) \{\s*override fun onComplete\(requestId: Long\) \{\s*val next = sight\.draws\(requestId\.toInt\(\)\)\s*if \(next != sight\) see\(next\)/,
    );
    expect(view().match(/\.draws\(/g)).toHaveLength(1);
    expect(view()).toMatch(/fun destroy\(\) \{[^}]*sight = sight\.hearsBar\(false\)[^}]*view\.destroy\(\)/);
  });

  // A web view made shorter or taller lays its page out again, and until it has, the site's bar stands over a
  // strip: the holder alone moves, and what of the view is under its end is cut off there, touches with it.
  it('moves a holder around the web view, which keeps its size, and puts the holder on the screen', () => {
    expect(view()).toMatch(/val holder = FrameLayout\(activity\)\.apply \{\s*addView\(view\)\s*(\/\/.*\s*)?outlineProvider = ViewOutlineProvider\.BOUNDS\s*clipToOutline = true\s*\}/);
    expect(satoriPlugin).toMatch(/addUnderCover\(it\.holder\)/);
    expect(view()).toMatch(/val floor = px\(sight\.floor\(overBar, edge\)\)/);
    expect(view()).toMatch(/holder\.layoutParams = [^{]*\{\s*topMargin = px\(top\)\s*bottomMargin = floor\s*\}/);
    expect(view()).toMatch(/view\.layoutParams = [^{]*\{\s*bottomMargin = -under\s*\}/);
    expect(view().match(/view\.layoutParams =/g)).toHaveLength(1);
  });

  // The keys take their room from the whole window: under them the web view ends where its holder does, or a box
  // typed in would be brought into view behind the app's bar, which stands above the keys.
  it('ends the web view with its holder under the keys, and lays it out again as they come and go', () => {
    expect(view()).toMatch(/val keys = ViewCompat\.getRootWindowInsets\(holder\)\?\.isVisible\(WindowInsetsCompat\.Type\.ime\(\)\) == true/);
    expect(view()).toMatch(/val under = SatoriPageRules\.under\(floor, px\(edge\), keys\)/);
    expect(view()).toMatch(
      /holder\.addOnLayoutChangeListener \{[^}]*->\s*if \(bottom - top != wasBottom - wasTop\) holder\.post \{ if \(view\.parent != null\) lay\(\) \}/,
    );
  });

  it('keeps room at the page’s foot for what is hidden there, set in the site’s page by the app', () => {
    expect(view()).toMatch(/view\.evaluateJavascript\(SatoriPageRules\.room\(\(under \/ density\)\.toDouble\(\)\), null\)/);
  });

  // Done at once, the view would uncover the frame drawn before: the tab's own waiting words on the way to the
  // wallet and as an approval comes up, and no bar as one goes. What counts of two askings, and how long the draw
  // is waited for, is SatoriPageRulesTest's: here, that the plugin asks both of the page's web view.
  it('is hidden, covered and uncovered once the app’s page has drawn what changed, or at the bound', () => {
    expect(satoriPlugin).toMatch(/private val tab = Asked\(::atDraw, ::later\)\s*private val cover = Cover\(::atDraw, ::later\)/);
    expect(satoriPlugin).toContain('SatoriPageView(activity, this, DailyPhone.daily(context), cover::made)');
    expect(satoriPlugin).toMatch(/fun show\(call: PluginCall\) = onScreen\(call\) \{\s*tab\.drop\(\)/);
    expect(satoriPlugin).toMatch(/fun hide\(call: PluginCall\) = onScreen\(call\) \{\s*tab\.once \{\s*page\?\.hide\(\)\s*native\?\.hide\(\)\s*\}/);
    expect(satoriPlugin).toMatch(
      /private fun atDraw\(then: Runnable\) =\s*bridge\.webView\.postVisualStateCallback\(0, object : WebView\.VisualStateCallback\(\) \{\s*override fun onComplete\(requestId: Long\) = then\.run\(\)/,
    );
    expect(satoriPlugin).toMatch(/private fun later\(ms: Long, then: Runnable\) \{\s*bridge\.webView\.postDelayed\(then, ms\)/);
  });

  // What is asked over the tab takes the bar's room at this answer. Given before the view's visibility is set,
  // a frame could show the site's page with no bar. When it waits for no draw is SatoriPageRulesTest's: here,
  // that the plugin asks that rule, and answers only after the view was told, which sets it in the same turn.
  it('answers what is asked over the tab only once the view’s visibility is set', () => {
    const cover = satoriPlugin.split('fun cover(call: PluginCall)')[1].split('@PluginMethod')[0];
    expect(cover).toMatch(/cover\.ask\(on, page\?\.sight\?\.visible == true \|\| native\?\.seen == true\) \{/);
    expect(cover.match(/\.resolve\(/g)).toHaveLength(1);
    expect(cover).not.toContain('onScreen'); // that one answers as it returns, the view still to be told
    const told = cover.indexOf('page?.cover(');
    const answered = cover.indexOf('.resolve(');
    expect(told).toBeGreaterThan(-1);
    expect(answered).toBeGreaterThan(told);
    expect(cover.slice(told, answered)).not.toMatch(/[{}]|post/); // one block, one turn
    // Told, the view sets its visibility before it returns.
    expect(view()).toMatch(/fun cover\(on: Boolean\) = see\(/);
    const see = view().split('private fun see(next: Sight)')[1].split('\n    }')[0];
    expect(see).toContain('view.visibility = ');
    expect(see.split('view.visibility = ')[0]).not.toContain('post');
    // Nothing is put into the app's page for it: the answer is the one word.
    expect(cover).not.toContain('evaluateJavascript');
  });

  // The app's bar is drawn under the view: not seen, it is not to be had by a screen reader either.
  it('takes the app’s page from a screen reader while it stands over the whole of it, and gives it back', () => {
    expect(view()).toMatch(/if \(next\.coversAll != was\.coversAll\) app\.covers\(next\.coversAll\)/);
    expect(view()).toMatch(/fun destroy\(\) \{\s*app\.secret\(false\)\s*daily\.closed\(this\)\s*app\.covers\(false\)/);
    expect(satoriPlugin).toMatch(
      /override fun covers\(whole: Boolean\) \{\s*bridge\.webView\.importantForAccessibility =\s*if \(whole\) View\.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View\.IMPORTANT_FOR_ACCESSIBILITY_AUTO/,
    );
  });

  it('hears its Wallet button as a press that is not kept', () => {
    expect(satoriPlugin).toMatch(/override fun walletAsked\(\) = notifyListeners\("wallet", JSObject\(\)\)/);
  });
});

// The web view's process can be taken by Android for its memory, or crash, and every web view of the
// app is drawn by the one process. A lost web view is dead: the activity is made anew, which opens the
// wallet at its lock. Unanswered (false), Android ends the whole app.
describe('A lost web view process on Android', () => {
  it('does not end the app: the activity is made anew', () => {
    expect(activity).toMatch(/boolean onRenderProcessGone\([^)]*\) \{[^}]*\brecreate\(\);\s*return true;\s*\}/);
  });
});

// A phone too small for the Satori site would lose the process at every loading of it, so it is
// loaded again only when the person asks. The mark is the app process's: the activity is made anew.
describe("The Satori page after its view's process was lost, on Android", () => {
  it('is not made again by being shown, which says it stopped', () => {
    expect(satoriPlugin).toMatch(
      /fun show\(call: PluginCall\) = onScreen\(call\) \{\s*tab\.drop\(\)\s*if \(stopped\) return@onScreen stands\(SatoriPageRules\.Load\.STOPPED\)/,
    );
    expect(satoriPlugin).toMatch(/override fun lost\(\) \{\s*stopped = true/);
    expect(satoriPlugin).toMatch(/private companion object \{[^}]*var stopped = false\s*\}/);
  });

  it('is asked for again by Try again alone', () => {
    expect(satoriPlugin).toMatch(/fun reload\(call: PluginCall\) = onScreen\(call\) \{\s*stopped = false/);
    expect(satoriPlugin.match(/stopped = false/g)).toHaveLength(2);
  });
});

// With the satoriNative switch on, the section is React Native's, on one React Native for the process.
describe('The native Satori section on Android', () => {
  const read = (path: string) => readFileSync(new URL(`../../platforms/android/app/src/main/${path}`, import.meta.url), 'utf8');
  const source = (name: string) => read(`java/com/satori/wallet/satorinative/${name}.kt`);

  // The activity stands through a change of the display size, and React Native reads the screen's density as a view
  // of its is made: not told, it would draw its text by the old one until the app's process ends.
  it('tells React Native of a change of the phone’s settings that the activity stands through', () => {
    expect(read('AndroidManifest.xml')).toMatch(/android:configChanges="[^"]*\bdensity\b/);
    expect(satoriPlugin).toMatch(/override fun handleOnConfigurationChanged\(newConfig: Configuration\) \{\s*native\?\.configured\(\)\s*\}/);
    expect(source('SatoriNativeView')).toMatch(/fun configured\(\) = host\.onConfigurationChanged\(activity\)/);
  });

  // A job comes due with the app in front too. React Native throws there for a task not said to be allowed, and the
  // whole app closes, the wallet with it.
  it('lets each job’s task run while the app is in front', () => {
    expect(source('SatoriDailyEngine')).toMatch(/HeadlessJsTaskConfig\("SatoriDaily", [^\n]*, true\)\)/);
    expect(source('SatoriNativeJob')).toMatch(/HeadlessJsTaskConfig\("SatoriProof", [^\n]*, true\)\)/);
  });

  // Its context is there before the rest of it: a task started in between is noted and never run.
  it('starts the day’s task only on a React Native that is all there', () => {
    expect(source('SatoriDailyEngine')).toMatch(
      /if \(host\.currentReactContext\?\.hasActiveReactInstance\(\) == true\) return then\(\)/,
    );
  });
});

describe('A copied secret on Android', () => {
  // A copy the app cannot read when its time is up is cleared, and at resume the window has no
  // focus yet, so nothing can be read: looked at then, what the person came to paste would go.
  it('is looked for on the way back once the window has focus, not at resume', () => {
    expect(clipboardPlugin).toMatch(/addOnWindowFocusChangeListener \{ (\w+) -> if \(\1\) timer\.runIfDue\(\) \}/);
    expect(clipboardPlugin).not.toContain('handleOnResume');
  });
});

describe('A file saved from Android', () => {
  // Capacitor writes a waiting call's arguments into the state Android keeps while the save dialog is
  // up: the backup's text must be off the call by then.
  it('is off the call before the save dialog opens', () => {
    expect(savePlugin).toMatch(/call\.data\.remove\("text"\)[\s\S]*startActivityForResult\(/);
  });
});

describe('Back on Android', () => {
  it('asks the page, and leaves the app on any answer but that it took it', () => {
    expect(activity).toMatch(/new OnBackPressedCallback\(true\)/);
    expect(activity).toContain("!window.dispatchEvent(new Event('satori-back',{cancelable:true}))");
    expect(activity).toMatch(/if \(!"true"\.equals\(\w+\)\) moveTaskToBack\(true\);/);
  });
});

describe('system bars on Android', () => {
  it('starts with the light icons on a phone set to the light theme (Capacitor, after start)', async () => {
    vi.stubEnv('SATORI_TARGET', 'android');
    const { default: config } = await import('../../capacitor.config');
    // DARK is Capacitor's name for "the content behind is dark": light icons.
    expect(config.plugins?.SystemBars?.style).toBe('DARK');
  });

  it('asks for the same from the first frame, and on Android 7-9 keeps the bar behind them clear', () => {
    expect(activity).toMatch(
      /EdgeToEdge\.enable\(this, SystemBarStyle\.dark\(Color\.TRANSPARENT\), SystemBarStyle\.dark\(Color\.TRANSPARENT\)\)/,
    );
  });

  // What they are painted with is BarsLook's (BarsLookTest.kt); here, when.
  it('are painted as the page says its theme, dark again as another page starts, and as the cover or the launch animation comes or goes', () => {
    expect(activity).toContain('registerPlugin(PageThemePlugin.class);');
    expect(activity).toMatch(/public void onPageStarted\(WebView view\) \{\s*pageSaid\(null\);\s*\}/);
    expect(activity).toMatch(/pageLook = look;\s*paintBars\(\);/);
    // BarsLook is told of the two things of the app's own that are dark over the page. The animation
    // goes once; the cover goes up in one place and comes off in two.
    expect(activity).toMatch(
      /boolean covered = launch != null \|\| \(cover != null && cover\.getVisibility\(\) == View\.VISIBLE\);\s*BarsLook look = BarsLook\.of\(pageLook, covered,/,
    );
    expect(activity).toMatch(/launch\.onGone\(\(\) -> \{\s*launch = null;\s*paintBars\(\);\s*\}\);/);
    expect(activity.match(/cover\.setVisibility\(View\.(VISIBLE|GONE)\);\s*paintBars\(\);/g)).toHaveLength(3);
  });

  // The plugin and the activity run on no JVM, so these two are read: the page's word goes to BarsLook as
  // it was said, and each part of a look to Android's own call for it. What comes of both is BarsLookTest's.
  it("are given the page's theme as it says it, and each part of a look by Android's call for it", () => {
    const plugin = readFileSync(
      new URL('../../platforms/android/app/src/main/java/com/satori/wallet/PageThemePlugin.kt', import.meta.url),
      'utf8',
    );
    expect(plugin).toMatch(
      /val dark = call\.getBoolean\("dark", true\) != false\s*activity\.runOnUiThread \{\s*\(activity as MainActivity\)\.pageSaid\(BarsLook\.ofTheme\(dark, canvas\)\)/,
    );
    expect(activity).toMatch(
      /look\.paint\(bars::setAppearanceLightStatusBars, bars::setAppearanceLightNavigationBars, window\.getDecorView\(\)::setBackgroundColor\);/,
    );
  });

  it('are painted again after a change of the phone, which sets them back to how they started', () => {
    expect(activity).toMatch(/super\.onConfigurationChanged\(newConfig\);\s*getWindow\(\)\.getDecorView\(\)\.post\(this::paintBars\);/);
  });

  // A web view tells its page the phone's theme by this (prefers-color-scheme), not by the phone's settings.
  it("says to the web view whether the phone is in its light theme, for the app's System theme", () => {
    const res = (file: string) => readFileSync(new URL(`../../platforms/android/app/src/main/res/${file}`, import.meta.url), 'utf8');
    expect(res('values/styles.xml')).toMatch(/name="android:isLightTheme"[^>]*>@bool\/phone_is_light</);
    expect(res('values/bools.xml')).toContain('<bool name="phone_is_light">true</bool>');
    expect(res('values-night/bools.xml')).toContain('<bool name="phone_is_light">false</bool>');
  });
});

describe("Phone data's standing notice on Android", () => {
  // It stands with no network and a busy server too, when points only wait: the screen says which.
  it('says Phone data is on, not that a point is going this minute', () => {
    const strings = readFileSync(
      new URL('../../platforms/android/app/src/main/res/values/strings.xml', import.meta.url),
      'utf8',
    );
    expect(strings).toContain('<string name="phone_data_notice">Phone data is on: your location goes to your neuron</string>');
  });

  // Seen on Android 14, on the service started at boot: with the phone's location turned off,
  // startForeground again from out of sight changed nothing, and the notice went on saying it sends.
  it('takes new words through the notification manager, not by starting in the foreground again', () => {
    const refresh = locationService.match(/fun refreshNotice\(\)[\s\S]*?\n {4}}\n/)?.[0];
    expect(refresh).toMatch(/\.notify\(NOTICE_ID, notice\(\)\)/);
    expect(refresh).not.toMatch(/show\(\)|startForeground\(/);
  });
});

// Android 8 to 10 let another installed app put a screen of its own into an app's task, to stand
// where that app opens: a look-alike lock screen asking for the password or the phrase. A task that
// is named after nothing cannot be joined that way.
describe("The app's task on Android", () => {
  it('cannot be joined by another app', () => {
    const manifest = readFileSync(new URL('../../platforms/android/app/src/main/AndroidManifest.xml', import.meta.url), 'utf8');
    expect(manifest.match(/<application\b[^>]*>/)?.[0]).toContain('android:taskAffinity=""');
  });
});

// The vault and the Satori keys are sealed under keys that never leave the phone, and nor do their files.
describe("The app's files on Android", () => {
  it('leave the phone by no backup and no copy to a new phone', () => {
    const read = (path: string) =>
      readFileSync(new URL(`../../platforms/android/app/src/main/${path}`, import.meta.url), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    const application = read('AndroidManifest.xml').match(/<application\b[^>]*>/)?.[0];
    expect(application).toContain('android:allowBackup="false"');
    expect(application).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
    const rules = read('res/xml/data_extraction_rules.xml');
    for (const way of ['cloud-backup', 'device-transfer']) {
      expect(rules.match(new RegExp(`<${way}>([\\s\\S]*?)</${way}>`))?.[1]).toContain('<exclude domain="file" />');
    }
    expect(rules).not.toContain('<include');
  });
});

// Capacitor's cookie plugin makes itself the cookie jar of every request the phone's own HTTP makes
// (satorinet.io, Phone data's server), kept on disk: a server could then tell one phone's
// requests apart for good. The extension sends no cookie, and PRIVACY.md says there are none.
describe('Cookies on Android', () => {
  it('keeps none: the plugin that would is not loaded', async () => {
    vi.stubEnv('SATORI_TARGET', 'android');
    const { default: config } = await import('../../capacitor.config');
    expect(config.plugins?.CapacitorCookies?.disabled).toBe(true);
  });
});

// In a debug build Capacitor writes each plugin call whole into the phone's log, and the page's
// console with it: what is handed to the vault, a request with its token and its body, the answer.
describe("The phone's log on Android", () => {
  it('is given nothing by Capacitor, in a debug build either', async () => {
    vi.stubEnv('SATORI_TARGET', 'android');
    const { default: config } = await import('../../capacitor.config');
    expect(config.android?.loggingBehavior).toBe('none');
  });
});

// Whatever answers that address is run by every build, and ends up inside the app.
describe('The Gradle an Android build downloads', () => {
  it('is held to the checksum Gradle publishes for it', () => {
    const wrapper = readFileSync(new URL('../../platforms/android/gradle/wrapper/gradle-wrapper.properties', import.meta.url), 'utf8');
    expect(wrapper).toContain('gradle-9.8.2-bin.zip');
    expect(wrapper).toMatch(/^distributionSha256Sum=21bd5da2de49b642904077f38c0efdc7778e92b3ed0889392dca61b97e389607$/m);
  });
});

// A page asked for again while still on its way: the web view cancels the first load and tells of its end
// as of an arrival (onPageFinished, never onReceivedError), with whatever document was up still there.
describe('A Satori page asked for again while still on its way, on Android', () => {
  const source = (name: string) =>
    readFileSync(new URL(`../../platforms/android/app/src/main/java/com/satori/wallet/satoripage/${name}.kt`, import.meta.url), 'utf8');
  /** A script of the rules, as the web view would be given it. */
  const script = (name: string) => {
    const written = source('SatoriPageRules').match(new RegExp(`const val ${name} =((?:\\s*\\+?\\s*"[^"]*")+)`))![1];
    return [...written.matchAll(/"([^"]*)"/g)].map((piece) => piece[1]).join('');
  };
  /** What reload() runs on the document that is up before it asks for the page. */
  const ranBeforeAsking = () =>
    [...source('SatoriPageView').split('fun reload()')[1].split('loadUrl')[0].matchAll(/evaluateJavascript\(SatoriPageRules\.(\w+), null\)/g)].map(
      (call) => script(call[1]),
    );

  /** The view as far as this goes: the document that is up, and how the page stands. */
  const view = () => {
    let document = {};
    let protocol = 'about:'; // the view's own empty document, up until one comes
    let status: number | undefined;
    let load: 'loading' | 'shown' | 'failed' = 'loading';
    const run = (code: string) =>
      new Function('document', 'location', 'performance', `return ${code}`)(
        document,
        { protocol },
        { getEntriesByType: () => (status === undefined ? [] : [{ responseStatus: status }]) },
      );
    const comes = (from: string, responseStatus?: number) => {
      document = {};
      protocol = from;
      status = responseStatus;
    };
    return {
      load: () => load,
      comes,
      /** The load fails: the web view's error page comes up (onReceivedError). */
      fails: () => {
        comes('chrome-error:');
        load = 'failed';
      },
      tryAgain: () => {
        load = 'loading';
        ranBeforeAsking().forEach(run);
      },
      /** The web view tells of an end (onPageFinished), and arrived() asks the document. */
      ends: () => {
        if (load !== 'loading') return;
        const answer = JSON.stringify(run(script('IS_ERROR')));
        if (answer !== 'null') load = answer === 'true' ? 'failed' : 'shown';
      },
    };
  };

  it('failed, tried again, slow, tried again: still loading, and the page that then comes is shown', () => {
    const page = view();
    page.fails();
    page.tryAgain();
    page.tryAgain(); // slow: this cancels the load on its way
    page.ends(); // the cancelled load's end, the error page still up
    expect(page.load()).toBe('loading');
    page.comes('https:', 200);
    page.ends();
    expect(page.load()).toBe('shown');
  });

  it('reads neither the empty first document nor the page from before as arrived', () => {
    const first = view();
    first.tryAgain();
    first.ends();
    expect(first.load()).toBe('loading');

    const anew = view();
    anew.comes('https:', 200);
    anew.ends();
    anew.tryAgain(); // the site loads itself anew, slowly
    anew.ends();
    expect(anew.load()).toBe('loading');
  });

  it('judges a page that did come since the last ask, an error one too', () => {
    for (const [from, status, stands] of [
      ['https:', 200, 'shown'],
      ['https:', undefined, 'shown'],
      ['https:', 503, 'failed'],
      ['chrome-error:', undefined, 'failed'],
    ] as const) {
      const page = view();
      page.tryAgain();
      page.comes(from, status);
      page.ends();
      expect(page.load(), `${from} ${status}`).toBe(stands);
    }
  });

  it('takes no answer from arrived() for a marked document', () => {
    // Asked in what every view of the site shares (SiteWeb), taken by the tab's view.
    expect(source('SiteWeb')).toMatch(/evaluateJavascript\(SatoriPageRules\.IS_ERROR\) \{ error -> if \(error != "null"\) told\(error == "true"\) \}/);
    expect(source('SatoriPageView')).toMatch(/whatArrived\(view\) \{ error -> happened\(if \(error\) Event\.FAILED else Event\.ARRIVED\) \}/);
  });
});
