package com.satori.wallet;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The plugins that are this app's own (the others are found by `cap sync`). They are
        // registered before the bridge starts.
        registerPlugin(SecureVaultPlugin.class);
        registerPlugin(FileSharePlugin.class);
        registerPlugin(WalletClipboardPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
