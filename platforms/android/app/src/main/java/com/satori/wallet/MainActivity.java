package com.satori.wallet;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import com.getcapacitor.BridgeActivity;
import com.satori.wallet.phonedata.PhoneDataPlugin;

public class MainActivity extends BridgeActivity {

    // Over the whole app, and shown while it is not the one in front.
    private View cover;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The plugins that are this app's own (the others are found by `cap sync`). They are
        // registered before the bridge starts.
        registerPlugin(SecureVaultPlugin.class);
        registerPlugin(FileSharePlugin.class);
        registerPlugin(WalletClipboardPlugin.class);
        registerPlugin(MagicKeysPlugin.class);
        registerPlugin(PhoneDataPlugin.class);
        super.onCreate(savedInstanceState);
        // Light icons from the first frame: the app is dark, whatever the phone's theme is (the
        // same is told to Capacitor in capacitor.config.ts, which styles the bars again after start).
        EdgeToEdge.enable(this, SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT));
        // Recents shows no picture of the wallet (no balance, address or phrase), as the iPhone's app
        // switcher shows a plain cover. A screenshot of the open wallet stays possible, as on the iPhone.
        // Two ways it could: the picture the system saves of an app that was left, turned off here, and
        // the app's live window, which the cover below hides.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            setRecentsScreenshotEnabled(false);
        }
        cover = new View(this);
        cover.setBackgroundColor(getColor(R.color.satori_canvas));
        cover.setVisibility(View.GONE);
        addContentView(cover, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
    }

    // Recents opened over the app (and the other half of a split screen, and a system prompt, as on
    // the iPhone) does not pause it, so onPause is too late or never: this is what Android 10 and
    // newer say instead. The fingerprint prompt is no other activity and leaves the wallet as it is.
    @Override
    public void onTopResumedActivityChanged(boolean isTop) {
        super.onTopResumedActivityChanged(isTop);
        cover.setVisibility(isTop ? View.GONE : View.VISIBLE);
    }

    // Before Android 13 the only way to keep the app out of Recents is to mark its window secure while
    // the app is not in front, so the system has nothing to photograph (it also blanks a screenshot
    // then). The window is secure only in that time, never while the wallet is in use.
    @Override
    public void onPause() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        }
        super.onPause();
    }

    @Override
    public void onResume() {
        super.onResume();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        }
    }
}
