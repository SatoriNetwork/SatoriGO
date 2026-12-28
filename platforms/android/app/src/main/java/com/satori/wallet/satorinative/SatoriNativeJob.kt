package com.satori.wallet.satorinative

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.util.Log
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener

/**
 * Starts React Native's engine with no activity and runs its headless task "SatoriProof", as React Native's own
 * HeadlessJsTaskService does, from a job. Forced by `cmd jobscheduler run -f <package> 7304`.
 */
class SatoriNativeJob : JobService() {
    override fun onStartJob(params: JobParameters): Boolean {
        Log.i(TAG, "job ${params.jobId} started")
        val host = SatoriReact.host(this)
        val running = host.currentReactContext
        if (running != null) {
            task(running, params)
        } else {
            host.addReactInstanceEventListener(object : ReactInstanceEventListener {
                override fun onReactContextInitialized(context: ReactContext) {
                    host.removeReactInstanceEventListener(this)
                    task(context, params)
                }
            })
            host.start()
        }
        return true
    }

    private fun task(context: ReactContext, params: JobParameters) = UiThreadUtil.runOnUiThread {
        val tasks = HeadlessJsTaskContext.getInstance(context)
        var mine = 0
        tasks.addTaskEventListener(object : HeadlessJsTaskEventListener {
            override fun onHeadlessJsTaskStart(taskId: Int) {}

            override fun onHeadlessJsTaskFinish(taskId: Int) {
                if (taskId != mine) return
                tasks.removeTaskEventListener(this)
                Log.i(TAG, "job ${params.jobId} ended")
                jobFinished(params, false)
            }
        })
        // Allowed in front: the job may come due with the app open, and React Native throws there otherwise.
        mine = tasks.startTask(HeadlessJsTaskConfig("SatoriProof", Arguments.createMap(), TIMEOUT_MS, true))
    }

    override fun onStopJob(params: JobParameters) = false

    companion object {
        private const val TAG = "SatoriHeadless"
        private const val ID = 7304
        private const val TIMEOUT_MS = 30_000L
        private const val DAY_MS = 24 * 60 * 60 * 1000L

        /** Set a day off: the proof forces it, and it does not run by itself meanwhile. */
        fun set(context: Context) {
            val job = JobInfo.Builder(ID, ComponentName(context, SatoriNativeJob::class.java)).setMinimumLatency(DAY_MS).build()
            context.getSystemService(JobScheduler::class.java).schedule(job)
        }
    }
}
