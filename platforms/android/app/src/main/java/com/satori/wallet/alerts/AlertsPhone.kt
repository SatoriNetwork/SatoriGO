package com.satori.wallet.alerts

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.content.SharedPreferences

/** The alerts' name in the phone's log. */
internal const val TAG = "Alerts"

/** This phone, for the alerts: the one [Alerts] of the process. */
object AlertsPhone {
    private var alerts: Alerts? = null

    @Synchronized
    fun alerts(context: Context): Alerts = alerts ?: context.applicationContext.let { app ->
        Alerts(
            PreferencesBox(app.getSharedPreferences("alerts", Context.MODE_PRIVATE)),
            PhoneNotices(app),
            PhoneJobs(app),
        ).also { alerts = it }
    }
}

/** [Box] in SharedPreferences, written before it answers. */
private class PreferencesBox(private val preferences: SharedPreferences) : Box {
    override fun get(key: String): String? = preferences.getString(key, null)
    override fun keys(): Set<String> = preferences.all.keys.toSet()
    override fun put(changes: Map<String, String?>): Boolean {
        val edit = preferences.edit()
        changes.forEach { (key, value) -> if (value == null) edit.remove(key) else edit.putString(key, value) }
        return edit.commit()
    }
}

/** [Jobs] as Android's own JobScheduler runs them: kept over a restart, only with a network. */
private class PhoneJobs(private val context: Context) : Jobs {
    private val scheduler get() = context.getSystemService(JobScheduler::class.java)

    // Scheduling a job again stops it where it is running and starts its quarter hour over.
    override fun every() {
        if (scheduler.getPendingJob(EVERY) != null) return
        scheduler.schedule(job(EVERY).setPeriodic(PERIOD_MS).build())
    }

    // Asked for again while it runs or waits, Android takes the old one back and starts this one: what it
    // was asked for has changed. While the quarter hour's is running it waits its turn (Runs).
    override fun now() {
        scheduler.schedule(job(NOW).build())
    }

    override fun cancel() {
        scheduler.cancel(EVERY)
        scheduler.cancel(NOW)
    }

    private fun job(id: Int) = JobInfo.Builder(id, ComponentName(context, AlertsJob::class.java))
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        .setPersisted(true)

    private companion object {
        const val EVERY = 7301
        const val NOW = 7302

        /** The shortest Android allows. A phone that sleeps runs it later. */
        const val PERIOD_MS = 15 * 60_000L
    }
}
