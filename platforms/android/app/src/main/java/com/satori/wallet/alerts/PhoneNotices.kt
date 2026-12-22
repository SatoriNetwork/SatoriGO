package com.satori.wallet.alerts

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.app.NotificationCompat
import com.satori.wallet.MainActivity
import com.satori.wallet.R

/** [Notices] as Android shows them. A tap opens the app, which asks for its lock as ever, at the wallet. */
class PhoneNotices(private val context: Context) : Notices {
    private val manager get() = context.getSystemService(NotificationManager::class.java)

    override fun allowed(): Boolean {
        channel()
        return manager.areNotificationsEnabled() &&
            manager.getNotificationChannel(CHANNEL).importance != NotificationManager.IMPORTANCE_NONE
    }

    override fun post(alert: Alert) {
        channel()
        val tap = PendingIntent.getActivity(
            context,
            0,
            Intent(context, MainActivity::class.java)
                .setData(Uri.fromParts(TAP_SCHEME, alert.walletId, null))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        Log.i("Alerts", "notice posted")
        // The tag is the payment's: posted again it takes its own place, without a second sound.
        manager.notify(
            alert.id,
            ID,
            builder(alert.title)
                .setContentText(alert.text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(alert.text))
                .setContentIntent(tap)
                .setAutoCancel(true)
                .setOnlyAlertOnce(true)
                // On a locked screen that hides private words, only that there is one.
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setPublicVersion(publicVersion())
                .build(),
        )
    }

    private fun publicVersion(): Notification = builder(context.getString(R.string.alerts_hidden)).build()

    private fun builder(title: String) = NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.ic_alert)
        .setColor(context.getColor(R.color.satori_accent))
        .setContentTitle(title)

    private fun channel() = manager.createNotificationChannel(
        NotificationChannel(CHANNEL, context.getString(R.string.alerts_channel), NotificationManager.IMPORTANCE_DEFAULT),
    )

    private companion object {
        const val CHANNEL = "money-received"
        const val ID = 1
    }
}
