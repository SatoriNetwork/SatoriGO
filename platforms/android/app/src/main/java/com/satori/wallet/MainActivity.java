package com.satori.wallet;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.SystemBarStyle;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import com.satori.wallet.alerts.AlertsPlugin;
import com.satori.wallet.launch.LaunchOnce;
import com.satori.wallet.launch.LaunchPlugin;
import com.satori.wallet.launch.LaunchView;
import com.satori.wallet.phonedata.PhoneDataPlugin;
import com.satori.wallet.satorinative.SatoriKeysPlugin;
import com.satori.wallet.satoripage.SatoriPagePlugin;

public class MainActivity extends BridgeActivity {

    private static final LaunchOnce launchOnce = new LaunchOnce();

    // The launch animation over the page, under the cover, from the first frame until it has left.
    private LaunchView launch;

    public LaunchView launch() {
        return launch;
    }

    // Over the whole app, shown while it is not the one in front and, on the way back, until the
    // page has drawn what coming back changed.
    private View cover;
    private boolean inFront;

    // In front, with no return to the front still to come.
    public boolean isInFront() {
        return inFront;
    }

    private final FrontReturn frontReturn = new FrontReturn(Build.VERSION.SDK_INT);

    // Set as a screen with no balance, address or phrase on it (Phone data's) asks Android for a
    // permission: what takes the front next is that prompt, and the cover stays off for it, so the
    // words of the screen that asked are read behind it. Good for one loss of the front only, and
    // gone with the answer, so it cannot stay on.
    private boolean promptNext;

    public void expectPrompt(boolean coming) {
        promptNext = coming;
    }

    // The three that ask for a secure window: a secret on the screen, the app's own (SecureWindowPlugin)
    // or the Satori page's (SatoriPageView), and a paused app, for Recents before Android 13.
    private boolean secretOnScreen;
    private boolean secretOnPage;
    private boolean paused;
    // The secretOnScreen the keyboard's input was last started anew for.
    private boolean keyboardSecret;

    public boolean isSecretOnScreen() {
        return secretOnScreen;
    }

    public void secretOnScreen(boolean shown) {
        secretOnScreen = shown;
        secureWindow();
        // The keyboard is told of a box as it is connected to it (WalletWebView), and one may be
        // focused before this is said, as the recovery code's is on opening: it is connected anew.
        WebView page = page();
        if (shown != keyboardSecret && page != null) {
            keyboardSecret = shown;
            getSystemService(InputMethodManager.class).restartInput(page);
        }
    }

    // The page's words leave its view a moment before the screen does: the window stays secure until the
    // screen has drawn a frame without them, as for the app's own (secureWindow.ts).
    public void secretOnPage(boolean shown) {
        secretOnPage = shown;
        if (shown) {
            secureWindow();
            return;
        }
        View screen = getWindow().getDecorView();
        screen.postOnAnimation(() -> screen.postOnAnimation(this::secureWindow));
    }

    // The one place the flag is set or cleared, so that none that ask undoes another.
    private void secureWindow() {
        if (SecureWindow.wanted(secretOnScreen, secretOnPage, paused, Build.VERSION.SDK_INT)) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
    }

    // What the page's theme asks of the status and navigation bars (PageThemePlugin): null until it
    // has said, and again as another page starts to load. Android's own dialogs go by it too: each
    // is made of the theme the activity has at that moment.
    private BarsLook pageLook;

    public void pageSaid(BarsLook look) {
        getTheme().applyStyle(DialogLook.of(look), true);
        pageLook = look;
        paintBars();
    }

    // The one place the bars are painted: what is behind them (the window's own view) and their icons.
    private void paintBars() {
        // The launch animation and the cover are both dark, and both over what is behind the bars.
        boolean covered = launch != null || (cover != null && cover.getVisibility() == View.VISIBLE);
        BarsLook look = BarsLook.of(pageLook, covered, getColor(R.color.satori_canvas));
        Window window = getWindow();
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, window.getDecorView());
        look.paint(bars::setAppearanceLightStatusBars, bars::setAppearanceLightNavigationBars, window.getDecorView()::setBackgroundColor);
    }

    // As the phone's settings change (its theme among them), Capacitor's SystemBars and androidx's
    // EdgeToEdge both set the bars back to the dark they were started with, the first in a turn it
    // posts to the window: painted again after both.
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        getWindow().getDecorView().post(this::paintBars);
    }

    /** A view of the app's own over its page (the Satori site's), still under the cover. */
    public void addUnderCover(View view) {
        ViewGroup screen = (ViewGroup) cover.getParent();
        screen.addView(view, screen.indexOfChild(launch != null ? launch : cover));
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The plugins that are this app's own (the others are found by `cap sync`). They are
        // registered before the bridge starts.
        registerPlugin(SecureVaultPlugin.class);
        registerPlugin(FileSavePlugin.class);
        registerPlugin(WalletClipboardPlugin.class);
        registerPlugin(MagicKeysPlugin.class);
        registerPlugin(MagicRecordsPlugin.class);
        registerPlugin(PermissionsPlugin.class);
        registerPlugin(PhoneDataPlugin.class);
        registerPlugin(AlertsPlugin.class);
        registerPlugin(SatoriPagePlugin.class);
        registerPlugin(SatoriKeysPlugin.class);
        registerPlugin(SecureWindowPlugin.class);
        registerPlugin(LaunchPlugin.class);
        registerPlugin(PageThemePlugin.class);
        // A page that reloads or dies says nothing of its secret any more. Over only once the old page
        // is no longer what is shown. Told to the builder: Capacitor drops a listener that a plugin
        // adds as it loads.
        bridgeBuilder.addWebViewListener(new WebViewListener() {
            // Before anything of the new page runs, so what it says of its theme stands.
            @Override
            public void onPageStarted(WebView view) {
                pageSaid(null);
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                secretOnScreen(false);
            }

            // One process draws every web view of the app, and a lost web view is dead. The activity is
            // made anew, so the wallet opens at its lock; unanswered, Android ends the whole app.
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                secretOnScreen(false);
                recreate();
                return true;
            }
        });
        // Android makes an app it killed anew with the intent that first started it. A notice's tap in
        // that one is long answered, and read again it would turn the app to that wallet, away from the
        // one picked since. Dropped before the plugins read it, in super.onCreate. A tap just made comes
        // after that, as a new intent.
        if (savedInstanceState != null) getIntent().setData(null);
        super.onCreate(savedInstanceState);
        // Light icons from the first frame, over the dark window: the page has said no theme yet
        // (pageSaid, once it has). Capacitor is told the same in capacitor.config.ts.
        EdgeToEdge.enable(this, SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT));
        // Recents shows no picture of the wallet (no balance, address or phrase), as the iPhone's app
        // switcher shows a plain cover. A screenshot of the open wallet stays possible, as on the iPhone,
        // but not while a secret is on the screen (secretOnScreen).
        // Two ways it could: the picture the system saves of an app that was left, turned off here, and
        // the app's live window, which the cover below hides.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            setRecentsScreenshotEnabled(false);
        }
        if (launchOnce.wanted(savedInstanceState != null)) {
            launch = new LaunchView(this);
            launch.onGone(() -> {
                launch = null;
                paintBars();
            });
            addContentView(launch, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
        cover = new View(this);
        cover.setBackgroundColor(getColor(R.color.satori_canvas));
        cover.setVisibility(View.GONE);
        addContentView(cover, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        // Back (the button, or the swipe in from either edge) is asked of the page each time
        // (phoneGestures.ts). Any answer but that it pressed a Back of its own, the page still
        // loading included, sends the app to the background. So does one while the launch animation
        // shows: the page under it is not seen.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                WebView page = page();
                if (page == null || launch != null) {
                    moveTaskToBack(true);
                    return;
                }
                page.evaluateJavascript("!window.dispatchEvent(new Event('satori-back',{cancelable:true}))", took -> {
                    if (!"true".equals(took)) moveTaskToBack(true);
                });
            }
        });
    }

    // No page on a phone with no web view to draw it (BridgeActivity then has no bridge).
    private WebView page() {
        return getBridge() == null ? null : getBridge().getWebView();
    }

    private void leave() {
        frontReturn.left();
        if (promptNext) {
            promptNext = false;
            return;
        }
        inFront = false;
        cover.setVisibility(View.VISIBLE);
        paintBars();
    }

    // The app is the one in front again: the page is told, as the iPhone's tells its own
    // (CapacitorView.swift), and the cover comes off only once the page has drawn what that changed.
    // The web view's first frame is otherwise the one it drew last: an open wallet due to be locked.
    private void comeBack() {
        inFront = true;
        WebView page = page();
        if (page == null) {
            cover.setVisibility(View.GONE);
            paintBars();
            return;
        }
        page.evaluateJavascript("window.dispatchEvent(new Event('satori-resume'))", told ->
            page.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                @Override
                public void onComplete(long requestId) {
                    if (inFront) {
                        cover.setVisibility(View.GONE);
                        paintBars();
                    }
                }
            }));
    }

    // Android 10 and newer say which app is the one in front. Recents opened over the app (and the
    // other half of a split screen, and a system prompt, as on the iPhone) does not pause it, so
    // onPause and onResume are too late or never. Recents opened over a prompt says nothing at all.
    // The fingerprint prompt is no other activity: in a stay Android told of, it leaves the wallet as
    // it is.
    @Override
    public void onTopResumedActivityChanged(boolean isTop) {
        super.onTopResumedActivityChanged(isTop);
        boolean back = frontReturn.top(isTop);
        if (!isTop) leave();
        else if (back) comeBack();
    }

    // The window's focus is the other word of the front (FrontReturn). In a stay Android did not tell
    // of, a loss of the focus is a loss of the front, to the fingerprint prompt or the notification
    // shade too.
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (frontReturn.focusLeaves(hasFocus)) leave();
        else if (frontReturn.focusReturns(hasFocus)) comeBack();
    }

    // Before Android 10, pausing and resuming are all there is to go by. Before Android 13 the only
    // way to keep the app out of Recents is to mark its window secure while the app is not in front,
    // so the system has nothing to photograph (it also blanks a screenshot then).
    @Override
    public void onPause() {
        paused = true;
        secureWindow();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) leave();
        super.onPause();
    }

    @Override
    public void onResume() {
        super.onResume();
        paused = false;
        secureWindow();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) comeBack();
    }
}
