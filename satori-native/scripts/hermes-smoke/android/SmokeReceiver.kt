package com.satori.wallet.satorinative

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * In the smoke's build only (../smoke.gradle). The job that starts React Native with no screen is scheduled by the app
 * once its Satori tab is shown; the smoke opens nothing, so run.sh asks for it here and then forces it.
 */
class SmokeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = SatoriNativeJob.set(context)
}
