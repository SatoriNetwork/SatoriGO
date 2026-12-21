package com.satori.wallet;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import androidx.activity.EdgeToEdge;
import androidx.activity.SystemBarStyle;
import com.getcapacitor.BridgeActivity;
import com.satori.wallet.phonedata.PhoneDataPlugin;

public class MainActivity extends BridgeActivity {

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
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            setRecentsScreenshotEnabled(false);
        }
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
