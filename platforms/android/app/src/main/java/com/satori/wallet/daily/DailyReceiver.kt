package com.satori.wallet.daily

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** The day's run's alarm, and what takes it away or puts it out: a restart, an update, a new clock or time zone. */
class DailyReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val daily = DailyPhone.daily(context)
        when (intent.action) {
            RING -> daily.keptStart(rang = true)
            Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED -> daily.keptStart()
            Intent.ACTION_TIME_CHANGED -> daily.clockChanged()
            Intent.ACTION_TIMEZONE_CHANGED -> daily.zoneChanged()
        }
    }

    companion object {
        const val RING = "com.satori.wallet.daily.RING"
    }
}
