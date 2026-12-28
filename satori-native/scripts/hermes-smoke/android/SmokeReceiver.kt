package com.satori.wallet.satorinative

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * In the smoke's build only (../smoke.gradle). run.sh opens nothing, so it asks for the smoke's job here and then forces
 * it.
 */
class SmokeReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = SmokeJob.set(context)
}
