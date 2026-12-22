package com.satori.wallet.alerts

import android.app.job.JobParameters
import android.app.job.JobService
import android.net.TrafficStats
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.os.SystemClock
import android.util.Log

/** Android's JobScheduler runs the check here, whether the app is open or not. */
class AlertsJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        // One run at a time: the quarter hour's and the one asked for at once can come together.
        if (current != null) return false
        val handler = Handler(Looper.getMainLooper())
        // What the run costs, for the log: its time, and the app's bytes in it.
        val from = SystemClock.elapsedRealtime()
        val received = TrafficStats.getUidRxBytes(Process.myUid())
        val sent = TrafficStats.getUidTxBytes(Process.myUid())
        fun cost() = "${SystemClock.elapsedRealtime() - from} ms, " +
            "${TrafficStats.getUidRxBytes(Process.myUid()) - received} B in, " +
            "${TrafficStats.getUidTxBytes(Process.myUid()) - sent} B out"
        val run = Run(
            AlertsPhone.alerts(this),
            { after, what -> handler.postDelayed(what, after) },
            { run, input -> CheckPage(applicationContext, run, input) },
            {
                Log.i(TAG, "run ended: ${cost()}")
                current = null
                jobFinished(params, false)
            },
        )
        if (!run.start()) return false
        current = run to params.jobId
        Log.i(TAG, "run started, job ${params.jobId}")
        return true
    }

    override fun onStopJob(params: JobParameters): Boolean {
        current?.takeIf { it.second == params.jobId }?.let { (run, _) ->
            Log.i(TAG, "run stopped by Android, reason ${if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.stopReason else -1}")
            run.stop()
            current = null
        }
        return false
    }

    private companion object {
        const val TAG = "Alerts"

        /** The run going and its job, on the main thread only. */
        var current: Pair<Run, Int>? = null
    }
}
