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
    fun start(over: () -> Unit): (() -> Unit)?
}

/**
 * The day's run, as React Native's headless task. The task is what [Daily] makes for a run and closes, with the section
 * on the screen too, so that Daily's cut-off always has it to close.
 */
class DailyNative(private val daily: Daily, private val engine: TaskEngine, private val log: (String) -> Unit = {}) {
    private class Task {
        /** Ends it, once it is started. */
        var end: (() -> Unit)? = null
    }

    /** The task asked for. */
    private var task: Task? = null

    /** A run. Closed, its task is ended. */
    fun page(): Page {
        val mine = Task()
        task = mine
        engine.whenUp {
            if (task !== mine) return@whenUp // done with before React Native was up
            val over = {
                if (task === mine) {
                    task = null
                    // Over with no word: after one, Daily has no run going and this says nothing.
                    daily.failed()
                }
            }
            mine.end = engine.start(over)
            if (mine.end == null) over() else log("task started")
        }
        // Forgotten as it is ended: its end is then not taken for a run that failed.
        return Page {
            val was = task
            task = null
            was?.end?.invoke()
        }
    }

    /** React Native is gone, or started anew, its tasks with it: none of them ends by itself, and a run going is one
     *  that could not be had. */
    fun lost() {
        task = null
        daily.failed()
    }
}
