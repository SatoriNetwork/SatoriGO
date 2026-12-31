package com.satori.wallet.daily

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.installations.FirebaseInstallations
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Registering with Google can hang where there is no network: the section is not kept waiting longer than this. */
private const val ID_LIMIT_MS = 20_000L

/** A ring's call is held this long at most for the main thread, which has it at once unless the app is stuck. */
private const val RUNG_LIMIT_MS = 10_000L

/**
 * The server's ring, a data-only message by Google's push: `data: { kind: "daily" }`, priority high. It comes to a
 * closed app on an idle phone, and only there is it the net it is meant to be; what it does is [Daily.rung]'s.
 */
class DailyPush : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        if (message.data["kind"] != "daily") return
        // Lowered by Google (or sent low), it gives no leave to start a foreground service: Android would end the app.
        val high = message.priority == RemoteMessage.PRIORITY_HIGH
        // Google asks that what a ring shows be posted before this returns. It is on a thread of Firebase's, and
        // [Daily] is the main thread's: waited for.
        val rung = CountDownLatch(1)
        Handler(Looper.getMainLooper()).post {
            DailyPhone.daily(this).rung(high)
            rung.countDown()
        }
        rung.await(RUNG_LIMIT_MS, TimeUnit.MILLISECONDS)
    }

    companion object {
        /** Off Google's push: a ring sent to this phone from then on is answered UNREGISTERED. */
        fun off(context: Context) {
            if (FirebaseApp.getApps(context).isNotEmpty()) FirebaseMessaging.getInstance().unregister()
        }

        /**
         * This phone's id for a ring, registered first, given to [then] on the main thread. Null in a build with no
         * google-services.json, and on a phone Google's services do not register.
         */
        fun id(context: Context, then: (String?) -> Unit) {
            if (FirebaseApp.getApps(context).isEmpty()) return then(null)
            val main = Handler(Looper.getMainLooper())
            var answered = false
            fun answer(id: String?) {
                if (answered) return
                answered = true
                then(id)
            }
            main.postDelayed({ answer(null) }, ID_LIMIT_MS)
            FirebaseMessaging.getInstance().register().addOnCompleteListener { registered ->
                if (!registered.isSuccessful) {
                    Log.w(TAG, "no push on this phone", registered.exception)
                    return@addOnCompleteListener answer(null)
                }
                FirebaseInstallations.getInstance().id.addOnCompleteListener { answer(if (it.isSuccessful) it.result else null) }
            }
        }
    }
}
