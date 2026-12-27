package com.satori.wallet.daily

/**
 * React Native's headless task `SatoriDaily` (satori-native/src/dailytask.js), behind this so that the rules are
 * tested as they are. On the main thread.
 */
interface TaskEngine {
    /** [then] once React Native runs: at once where it does, else it is started first. Never, where it cannot be. */
    fun whenUp(then: () -> Unit)

    /**
     * Start the task, and give what ends it (one over already stays so); [over] later, once it has ended, however it
     * ended. Null: React Native is gone, and nothing is started.
     */
    fun start(run: Boolean, over: () -> Unit): (() -> Unit)?
}

/**
 * The day's run in a build with the satoriNative switch. The task stands where the hidden page does, with the section
 * on the screen too, so that Daily's cut-off always has it to close. Daily has no tab here: what stands is read as the
 * section or the app is left, where Daily.left asks the web view.
 */
class DailyNative(private val daily: Daily, private val engine: TaskEngine, private val log: (String) -> Unit = {}) {
    private class Task {
        /** Ends it, once it is started. */
        var end: (() -> Unit)? = null
    }

    /** The task asked for: the run's (true), and the one that reads what stands (false). */
    private val tasks = HashMap<Boolean, Task>()

    /** Whether the section was ever shown: before that nothing of React Native is started for it. */
    private var made = false
    private var shown = false
    private var front = true

    /** A run. Closed, its task is ended. */
    fun page(): Page {
        ask(true)
        // Forgotten as it is ended: its end is then not taken for a run that failed.
        return Page { tasks.remove(true)?.end?.invoke() }
    }

    /** The app's tab is on the section, or has left it. */
    fun shown(on: Boolean) {
        val left = shown && !on
        shown = on
        if (on) made = true
        if (left) left()
    }

    /** The app came to the front, or left it. */
    fun front(on: Boolean) {
        val left = front && !on
        front = on
        if (left && made) left()
    }

    /**
     * React Native is gone, or started anew, its tasks with it: none of them ends by itself. A run going is one that
     * could not be had, and a reading is asked anew when next wanted.
     */
    fun lost() {
        tasks.clear()
        daily.failed()
    }

    // As Daily.left: nothing is read while a run goes, whose own end sets the job.
    private fun left() {
        if (true !in tasks) ask(false)
    }

    private fun ask(run: Boolean) {
        // One not started yet is asked again: React Native may never come up for the first asking.
        if (tasks[run]?.end != null) return
        val task = Task()
        tasks[run] = task
        engine.whenUp {
            if (tasks[run] !== task) return@whenUp // done with, or asked again, before React Native was up
            val over = {
                if (tasks[run] === task) {
                    tasks.remove(run)
                    // Over with no word: after one, Daily has no run going and this says nothing.
                    if (run) daily.failed()
                }
            }
            task.end = engine.start(run, over)
            if (task.end == null) over() else log("task started, run=$run")
        }
    }
}
