package com.satori.wallet.satorinative

import android.content.Context
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import com.satori.wallet.daily.Daily
import com.satori.wallet.daily.TaskEngine

/**
 * The day's task on the app's one React Native, started as React Native's own HeadlessJsTaskService starts one, with
 * no activity where the app is closed. To be made only where [SATORI_NATIVE].
 */
class SatoriDailyEngine(private val context: Context) : TaskEngine {
    override fun whenUp(then: () -> Unit) {
        val host = SatoriReact.host(context)
        // Its context is there before the rest of it, and a task started in between is never run.
        if (host.currentReactContext?.hasActiveReactInstance() == true) return then()
        host.addReactInstanceEventListener(object : ReactInstanceEventListener {
            override fun onReactContextInitialized(context: ReactContext) {
                host.removeReactInstanceEventListener(this)
                UiThreadUtil.runOnUiThread { then() }
            }
        })
        host.start()
    }

    override fun start(run: Boolean, over: () -> Unit): (() -> Unit)? {
        // None where React Native went again between coming up and here (a crash of the section's).
        val context = SatoriReact.host(context).currentReactContext ?: return null
        val tasks = HeadlessJsTaskContext.getInstance(context)
        var mine = 0
        tasks.addTaskEventListener(object : HeadlessJsTaskEventListener {
            override fun onHeadlessJsTaskStart(taskId: Int) {}

            override fun onHeadlessJsTaskFinish(taskId: Int) {
                if (taskId != mine) return
                tasks.removeTaskEventListener(this)
                over()
            }
        })
        val data = Arguments.createMap().apply { putBoolean("run", run) }
        // Allowed in the foreground: the wallet or the section on the screen has React Native resumed. Its own end
        // comes a minute after Daily's cut-off: JavaScript's timers stop with no task going.
        mine = tasks.startTask(HeadlessJsTaskConfig("SatoriDaily", data, Daily.LIMIT_MS + 60_000, true))
        // Ended on the React Native it was started on: a new one numbers its tasks from the start again.
        return { tasks.finishTask(mine) }
    }
}
