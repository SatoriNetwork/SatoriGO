package com.satori.wallet.daily

/**
 * React Native's headless task `SatoriDaily` (satori-native/src/dailytask.js), behind this so that the rules are
 * tested as they are. On the main thread.
 */
interface TaskEngine {
    /** [then] once React Native runs: at once where it does, else it is started first. */
    fun whenUp(then: () -> Unit)

    /** Start the task, and give its id; [over] later, once it has ended, however it ended. */
    fun start(run: Boolean, over: () -> Unit): Int

    /** End a task. One over already stays so. */
    fun finish(id: Int)
}

/**
 * The native Satori section to [Daily], in a build with the satoriNative switch: the tab it asks while the section is
 * on the screen, and with none the task that stands where the hidden page does. Both are the one task on the one
 * engine, so a question put again while it is being answered starts nothing.
 */
class DailyNative(private val daily: Daily, private val engine: TaskEngine, private val log: (String) -> Unit = {}) : Tab {
    private class Task {
        var id: Int? = null
    }

    /** The task going for the run (true), and the one for what stands (false). */
    private val going = HashMap<Boolean, Task>()
    private var shown = false
    private var front = true

    override val running get() = shown && front

    override fun ask(run: Boolean) {
        if (run in going) return
        val task = Task()
        going[run] = task
        engine.whenUp {
            if (going[run] !== task) return@whenUp // done with before React Native was up
            task.id = engine.start(run) {
                if (going[run] !== task) return@start
                going.remove(run)
                // Over with no word: after one, Daily has no run going and this says nothing.
                if (run) daily.failed()
            }
            log("task started, run=$run")
        }
    }

    // Nothing to destroy: the section stays, and Daily lets go of it for the run.
    override fun close() = daily.closed(this)

    /** A run with no section on the screen. Closed, its task is finished. */
    fun page(): Page {
        ask(true)
        // Forgotten as it is finished: its end is then not taken for a run that failed.
        return Page { going.remove(true)?.id?.let(engine::finish) }
    }

    /** The app's tab is on the section, or has left it. */
    fun shown(on: Boolean) {
        val left = shown && !on
        shown = on
        if (on) daily.opened(this)
        if (left) daily.left()
    }

    /** The app came to the front, or left it. */
    fun front(on: Boolean) {
        val left = front && !on
        front = on
        if (left) daily.left()
    }
}
