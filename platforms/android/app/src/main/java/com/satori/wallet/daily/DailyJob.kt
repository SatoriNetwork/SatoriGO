package com.satori.wallet.daily

import android.app.job.JobParameters
import android.app.job.JobService
import android.os.Build
import android.util.Log

/** Android's JobScheduler starts the day's run here, whether the app is open or not. */
class DailyJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        Log.i(TAG, "job ${params.jobId} started")
        DailyPhone.daily(this).start { again ->
            Log.i(TAG, "job ${params.jobId} ended" + if (again) ", to be run again" else "")
            jobFinished(params, again)
        }
        return true
    }

    // True: Android runs it again, after a wait that doubles each time (its backoff).
    override fun onStopJob(params: JobParameters): Boolean {
        Log.i(TAG, "job ${params.jobId} stopped by Android, reason ${if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.stopReason else -1}")
        return DailyPhone.daily(this).stop()
    }
}
