package com.satori.wallet.daily

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import com.satori.wallet.R

/** Before Android 12, holds the day's run to its end: in the foreground, with its notice, and the processor awake. */
class DailyService : Service() {
    private var wake: PowerManager.WakeLock? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // Asked of a service started as this one is, each time, or Android ends the app.
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.daily_channel), NotificationManager.IMPORTANCE_LOW),
        )
        startForeground(
            NOTICE_ID,
            NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_alert)
                .setContentText(getString(R.string.daily_notice))
                .build(),
        )
        if (up) return START_NOT_STICKY
        up = true
        wake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "satori:daily")
            .apply { acquire(Daily.LIMIT_MS + 60_000) }
        val daily = DailyPhone.daily(this)
        // Run again or not, the alarm set behind the run stands.
        daily.start {
            up = false
            stopSelf()
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        // Taken down with its run going: its page is closed, and the alarm behind it asks again.
        if (up) DailyPhone.daily(this).stop()
        up = false
        wake?.takeIf { it.isHeld }?.release()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val CHANNEL = "daily"
        private const val NOTICE_ID = 7303

        /** Whether one is up, its run going. */
        var up = false
            private set
    }
}
