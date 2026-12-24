package com.satori.wallet.alerts

/** The check's page, as far as a run knows it. */
fun interface Page {
    fun close()
}

/**
 * One run of the check, from the job's start to its end, on the main thread but for [report]
 * and [done], which the page calls on its own.
 *
 * The job is answered at once and the web view built in a task of its own: building it can
 * take longer than Android waits for the answer (seen just after a restart).
 *
 * @param main posts a task to the main thread, after so many milliseconds
 * @param open builds the page, given what it is to run on
 * @param finished tells Android the job is done
 */
class Run(
    private val alerts: Alerts,
    private val main: (Long, () -> Unit) -> Unit,
    private val open: (Run, String) -> Page,
    private val finished: () -> Unit,
) {
    private var page: Page? = null
    private var ended = false

    @Volatile
    private var answered = false

    @Volatile
    private var heard = false

    /** False when there is nothing to do: off, nothing to watch, or no notice could be shown. */
    fun start(): Boolean {
        val input = alerts.input() ?: return false
        main(0) { if (!ended) page = open(this, input) }
        main(START_MS) { if (!heard) end() }
        main(LIMIT_MS) { end() }
        return true
    }

    /** The page's script is running: it has asked what to look at, the first thing it does. */
    fun spoke() {
        heard = true
    }

    /** One account read. False where it was not told and kept. */
    fun report(key: String, notices: String, state: String): Boolean {
        answered = true
        return keep(key, notices, state)
    }

    /** One account that could not be read: its state is kept, and says nothing of the servers. */
    fun tried(key: String, state: String) = keep(key, "[]", state)

    private fun keep(key: String, notices: String, state: String) = try {
        alerts.report(key, notices, state)
        true
    } catch (e: Exception) {
        false
    }

    /** The page has read what it could. */
    fun done() = main(0) { end() }

    /** The run is over by itself: its page is done, has taken too long or is gone. */
    fun end() {
        if (!close()) return
        alerts.ran(answered)
        finished()
    }

    /**
     * Android took the job back: nothing is told to it. Cut off before any account was read, the run
     * says nothing of the servers either: the last look stays as it was.
     */
    fun stop() {
        if (close() && answered) alerts.ran(true)
    }

    private fun close(): Boolean {
        if (ended) return false
        ended = true
        page?.close()
        page = null
        return true
    }

    companion object {
        /** A server that never answers does not hold the page open past this. */
        const val LIMIT_MS = 5 * 60_000L

        /**
         * A page that has not spoken by now has a script that did not start, and is given up on.
         * A start takes seconds (1 to 8 seen); the run's whole length, every quarter hour, is
         * half of what Android gives a sleeping app's jobs in a window.
         */
        const val START_MS = 30_000L
    }
}
