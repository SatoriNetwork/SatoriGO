package com.satori.wallet.alerts

import android.app.job.JobParameters
import android.app.job.JobService
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log

/** Android's JobScheduler runs the check here, whether the app is open or not. */
class AlertsJob : JobService() {
    override fun onStartJob(params: JobParameters) = runs.start(params.jobId, this to params)

    override fun onStopJob(params: JobParameters): Boolean {
        Log.i(TAG, "job ${params.jobId} stopped by Android, reason ${if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.stopReason else -1}")
        runs.stop(params.jobId)
        return false
    }

    /** A run for the job, started, or null when there is nothing to run. */
    private fun run(params: JobParameters): Run? {
        val handler = Handler(Looper.getMainLooper())
        val run = Run(
            AlertsPhone.alerts(this),
            { after, what -> handler.postDelayed(what, after) },
            { run, input -> CheckPage(applicationContext, run, input) },
            {
                Log.i(TAG, "run ended")
                runs.ended(params.jobId)
            },
        )
        if (!run.start()) return null
        Log.i(TAG, "run started, job ${params.jobId}")
        return run
    }

    private companion object {
        /** The runs of the process, on the main thread only: each job with the service Android started it on. */
        val runs = Runs<Pair<AlertsJob, JobParameters>>(
            { _, (service, params) -> service.run(params) },
            { (service, params) -> service.jobFinished(params, false) },
        )
    }
}
