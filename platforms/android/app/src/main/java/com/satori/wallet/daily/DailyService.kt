package com.satori.wallet.daily

import android.app.Service
import android.content.Intent
import android.os.IBinder
import android.os.PowerManager
import com.satori.wallet.R

/**
 * Holds the day's run to its end in the foreground, with its notice, and the processor awake: before Android 12 every
 * run, from 12 one a ring from outside started (DailyPush).
 */
class DailyService : Service() {
    private var wake: PowerManager.WakeLock? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Asked of a service started as this one is, each time, or Android ends the app.
        startForeground(DailyNotice.ID, DailyNotice.of(this, R.string.daily_notice).build())
        if (up) return START_NOT_STICKY
        up = true
        wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "satori:daily")
            .apply { acquire(Daily.LIMIT_MS + 60_000) }
        // Run again or not, the alarm set behind the run stands.
        val held = DailyPhone.daily(this).start {
            up = false
            stopSelf()
        }
        // A job holds the run already: this holds nothing.
        if (!held) {
            up = false
            stopSelf()
        }
        return START_NOT_STICKY
    }

    // A short service's time is up (some three minutes; Android 14 calls the first, 15 the second), and Android ends an
    // app whose service stays past it: stopped, its run's page closed below, and the alarm behind the run takes it up.
    override fun onTimeout(startId: Int) = stopSelf()

    override fun onTimeout(startId: Int, fgsType: Int) = stopSelf()

    override fun onDestroy() {
        // Taken down with its run going: its page is closed, and the alarm behind it asks again.
        if (up) DailyPhone.daily(this).stop()
        up = false
        wake?.takeIf { it.isHeld }?.release()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        /** Whether one is up, its run going. */
        var up = false
            private set
    }
}
