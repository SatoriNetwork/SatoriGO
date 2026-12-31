package com.satori.wallet.daily

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import androidx.core.app.NotificationCompat
import com.satori.wallet.R

/** The daily run's one notification: what [DailyService] holds its run under, and what a ring from outside shows. */
internal object DailyNotice {
    const val ID = 7303
    private const val CHANNEL = "daily"

    fun of(context: Context, text: Int): NotificationCompat.Builder {
        context.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.daily_channel), NotificationManager.IMPORTANCE_LOW),
        )
        return NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_alert)
            .setContentText(context.getString(text))
    }

    /** Shown for a ring: nothing where the person has not allowed the app's notifications. */
    fun show(context: Context, notice: Notice) {
        val shown = when (notice) {
            // The service takes it over where one holds the run; else it goes by itself once no run can still be going.
            Notice.SENDING -> of(context, R.string.daily_notice).setTimeoutAfter(Daily.LIMIT_MS)
            Notice.NOTHING_DUE -> of(context, R.string.daily_nothing).setAutoCancel(true)
        }
        post(context, shown.build())
    }

    private fun post(context: Context, notification: Notification) =
        context.getSystemService(NotificationManager::class.java).notify(ID, notification)

    fun clear(context: Context) = context.getSystemService(NotificationManager::class.java).cancel(ID)
}
