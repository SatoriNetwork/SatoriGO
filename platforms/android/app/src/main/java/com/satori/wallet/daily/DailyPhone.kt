package com.satori.wallet.daily

import android.app.AlarmManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.content.ContextCompat
import com.satori.wallet.satorinative.SatoriDailyEngine
import com.satori.wallet.satorinative.SatoriReact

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
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PhoneJob(app, main) else PhoneService(app),
            PhoneAlarm(app),
            PreferencesKept(app.getSharedPreferences("daily", Context.MODE_PRIVATE)),
            { after, what -> main.postDelayed(what, after) },
            { native(app).page() },
            log = { Log.i(TAG, it) },
            ringed = PhoneService(app),
            notice = { DailyNotice.show(app, it) },
            push = { then -> DailyPush.id(app, then) },
            unpush = { DailyPush.off(app) },
            renew = { then -> SatoriReact.anew(app, then) },
        ).also { daily = it }
    }

    /** The section's side of the run. */
    @Synchronized
    fun native(context: Context): DailyNative = native ?: DailyNative(
        daily(context),
        SatoriDailyEngine(context.applicationContext),
    ) { Log.i(TAG, it) }.also { native = it }
}

private class PreferencesKept(private val preferences: SharedPreferences) : Kept {
    override var times: String?
        get() = preferences.getString(TIMES, null)
        set(value) = preferences.edit().run { if (value == null) remove(TIMES) else putString(TIMES, value) }.apply()


    override var owed: Boolean
        get() = preferences.getBoolean(OWED, false)
        set(value) = preferences.edit().putBoolean(OWED, value).apply()

    override var at: Long?
        get() = preferences.getLong(AT, 0).takeIf { it > 0 }
        set(value) = preferences.edit().run { if (value == null) remove(AT) else putLong(AT, value) }.apply()

    private companion object {
        const val AT = "at"
        const val TIMES = "times"
        const val OWED = "owed"
    }
}

/**
 * The alarm, [DailyReceiver]'s: rung with the phone idle too. For an exact one the manifest holds USE_EXACT_ALARM, from
 * Android 13, and SCHEDULE_EXACT_ALARM on 12 and 12L; before those it takes no permission. A restart of the phone takes
 * the alarm.
 */
private class PhoneAlarm(private val context: Context) : Alarm {
    private val alarms get() = context.getSystemService(AlarmManager::class.java)

    private val ring get() = PendingIntent.getBroadcast(
        context, 0,
        Intent(context, DailyReceiver::class.java).setAction(DailyReceiver.RING).addFlags(Intent.FLAG_RECEIVER_FOREGROUND),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    override fun mayBeExact() = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms()

    override fun exactly(at: Long) = alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring)

    override fun about(at: Long) = alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, ring)

    override fun cancel() = alarms.cancel(ring)
}

/**
 * The holder from Android 12: an expedited job, which runs with the phone idle, network and all, and asks nothing of the
 * person. Scheduled at once, while the alarm still holds the phone awake; cancelled in a task of its own, after a run's
 * end has been told (jobFinished posts that): done while the job still counts as running, Android stops it first, as if
 * something had gone wrong.
 */
private class PhoneJob(private val context: Context, private val main: Handler) : Holder {
    private val scheduler get() = context.getSystemService(JobScheduler::class.java)
    private val drop = Runnable { scheduler.cancel(ID) }

    override fun now() {
        main.removeCallbacks(drop)
        val job = JobInfo.Builder(ID, ComponentName(context, DailyJob::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setPersisted(true)
        // Refused once the day's share of expedited jobs is used up: a plain one then, which an idle phone holds.
        val expedited = scheduler.schedule(job.setExpedited(true).build()) == JobScheduler.RESULT_SUCCESS
        if (!expedited) scheduler.schedule(job.setExpedited(false).build())
        Log.i(TAG, if (expedited) "expedited job asked" else "plain job asked")
    }

    override fun cancel() {
        main.post(drop)
    }

    override fun pending() = scheduler.getPendingJob(ID) != null

    private companion object {
        /** Beside the alerts' two (AlertsPhone). */
        const val ID = 7303
    }
}

/**
 * A foreground service: the holder before Android 12, which has no expedited job and lets an app start one from the
 * background, and on every version a ring from outside's, which Android lets start one too.
 */
private class PhoneService(private val context: Context) : Holder {
    private val service get() = Intent(context, DailyService::class.java)

    override fun now() = ContextCompat.startForegroundService(context, service)

    // Not one asked for and not up yet: stopped before its notice is shown, Android ends the app.
    override fun cancel() {
        if (DailyService.up) context.stopService(service)
    }

    override fun pending() = DailyService.up
}
