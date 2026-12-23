package com.satori.wallet.alerts

/**
 * The check's runs, one at a time, on the main thread: the quarter hour's job and the one asked
 * for at once can come together. A job that comes while a run is going is not dropped. It waits
 * and is run when that one ends: what it was asked for (a wallet just added) came after the run
 * going was given what to look at.
 *
 * @param begin starts a run for the job of that id, null where there is nothing to run; a run
 *   over by itself is told with [ended]
 * @param finished tells Android the job is done
 */
class Runs<Job>(
    private val begin: (Int, Job) -> Run?,
    private val finished: (Job) -> Unit,
) {
    private class Going<Job>(val id: Int, val job: Job, val run: Run)

    private var going: Going<Job>? = null
    private var waiting: Pair<Int, Job>? = null

    /** Android started the job [id]. False when it is done already: there is nothing to run. */
    fun start(id: Int, job: Job): Boolean {
        if (going != null) {
            waiting = id to job
            return true
        }
        going = Going(id, job, begin(id, job) ?: return false)
        return true
    }

    /** The run of the job [id] is over by itself. */
    fun ended(id: Int) {
        val was = going?.takeIf { it.id == id } ?: return
        going = null
        finished(was.job)
        next()
    }

    /** Android took the job [id] back: nothing is told to it. */
    fun stop(id: Int) {
        if (waiting?.first == id) waiting = null
        val was = going?.takeIf { it.id == id } ?: return
        going = null
        was.run.stop()
        next()
    }

    private fun next() {
        val (id, job) = waiting ?: return
        waiting = null
        if (!start(id, job)) finished(job)
    }
}
