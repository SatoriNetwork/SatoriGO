package com.satori.wallet.phonedata

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** Starts the sending again after a restart of the phone or an update of the app, if the switch is on. */
class RestartReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED || intent.action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            LocationService.start(context, outOfSight = true)
        }
    }
}
