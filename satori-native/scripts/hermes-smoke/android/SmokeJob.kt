package com.satori.wallet.satorinative

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context

/**
 * In the smoke's build only (../smoke.gradle). Starts the day's task with no screen on the app's own
 * [SatoriDailyEngine], as the daily job's run does, and holds the process until it ends.
 */
class SmokeJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        val engine = SatoriDailyEngine(this)
        engine.whenUp { if (engine.start(true) { jobFinished(params, false) } == null) jobFinished(params, false) }
        return true
    }

    override fun onStopJob(params: JobParameters) = false

    companion object {
        private const val ID = 7399
        private const val DAY_MS = 24 * 60 * 60 * 1000L

        /** Set a day off: run.sh forces it. */
        fun set(context: Context) {
            val job = JobInfo.Builder(ID, ComponentName(context, SmokeJob::class.java)).setMinimumLatency(DAY_MS).build()
            context.getSystemService(JobScheduler::class.java).schedule(job)
        }
    }
}
