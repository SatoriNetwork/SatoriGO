package com.satori.wallet.daily

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import android.util.Log
import com.satori.wallet.satorinative.SATORI_NATIVE
import com.satori.wallet.satorinative.SatoriDailyEngine
import com.satori.wallet.satoripage.SiteWeb

/** The daily run's name in the phone's log. */
internal const val TAG = "Daily"

/** This phone, for the daily run: the one [Daily] of the process. */
object DailyPhone {
    private var daily: Daily? = null
    private var native: DailyNative? = null

    @Synchronized
    fun daily(context: Context): Daily = daily ?: context.applicationContext.let { app ->
        val main = Handler(Looper.getMainLooper())
        Daily(
            PhoneJob(app, main),
            PreferencesKept(app.getSharedPreferences("daily", Context.MODE_PRIVATE)),
            { after, what -> main.postDelayed(what, after) },
            { run ->
                when {
                    SATORI_NATIVE -> native(app).page()
                    SiteWeb.able -> DailyPage(app, run)
                    else -> null
                }
            },
            log = { Log.i(TAG, it) },
        ).also { daily = it }
    }

    /** The native section's side of the run. To be asked for only where [SATORI_NATIVE]. */
    @Synchronized
    fun native(context: Context): DailyNative = native ?: DailyNative(
        daily(context),
        SatoriDailyEngine(context.applicationContext),
    ) { Log.i(TAG, it) }.also { native = it }
}

private class PreferencesKept(private val preferences: SharedPreferences) : Kept {
    override var at: Long?
        get() = preferences.getLong(AT, 0).takeIf { it > 0 }
        set(value) = preferences.edit().run { if (value == null) remove(AT) else putLong(AT, value) }.apply()

    private companion object {
        const val AT = "at"
    }
}

/**
 * [Jobs] as Android's own JobScheduler runs them: kept over a restart, only with a network. Set and
 * cancelled in a task of its own, after a run's end has been told (jobFinished posts that): done while
 * the job still counts as running, Android stops it first, as if something had gone wrong.
 */
private class PhoneJob(private val context: Context, private val main: Handler) : Jobs {
    private val scheduler get() = context.getSystemService(JobScheduler::class.java)

    override fun set(afterMs: Long) {
        val job = JobInfo.Builder(ID, ComponentName(context, DailyJob::class.java))
            .setMinimumLatency(afterMs)
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPersisted(true)
            .build()
        main.post { scheduler.schedule(job) }
    }

    override fun cancel() {
        main.post { scheduler.cancel(ID) }
    }

    override fun pending() = scheduler.getPendingJob(ID) != null

    private companion object {
        /** Beside the alerts' two (AlertsPhone). */
        const val ID = 7303
    }
}
