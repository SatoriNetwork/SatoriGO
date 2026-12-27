package com.satori.wallet.daily

import org.json.JSONException
import org.json.JSONObject

/** The Satori tab's web view, while it is alive. */
interface Tab {
    /** Whether it is on the screen with the app in front. */
    val running: Boolean

    /** Ask its page for the day's [run], or only when the next would start. It answers by [Daily.said] or [Daily.failed]. */
    fun ask(run: Boolean)

    /** Be done with the view: its page is gone as this returns. */
    fun close()
}

/** A web view shown nowhere, made for one run, which asks its page for it as the page arrives. */
fun interface Page {
    fun close()
}

/** Android's one job for the run. */
interface Jobs {
    /** Run once, [afterMs] from now or later, in place of the one set before. */
    fun set(afterMs: Long)
    fun cancel()
    fun pending(): Boolean
}

/** The start the job was last set for, in the app's own keeping: what takes Android's job away leaves this. */
interface Kept {
    var at: Long?
}

/**
 * The phone app's side of the Satori site's daily run. The site runs it (every wallet in turn, once
 * a day, going on where one was cut off) and says when the next would start; the app asks for it
 * then, open or not, of the tab's page where that is on the screen with the app in front and else of a
 * hidden one, never of two.
 * Nothing of the run is kept here.
 *
 * One instance in the app's process, on the main thread only.
 *
 * @param main posts a task to the main thread, after so many milliseconds
 * @param open makes the hidden page, null on a phone whose web view cannot run the site
 */
class Daily(
    private val jobs: Jobs,
    private val kept: Kept,
    private val main: (Long, () -> Unit) -> Unit,
    private val open: (Daily) -> Page?,
    private val now: () -> Long = System::currentTimeMillis,
    private val log: (String) -> Unit = {},
) {
    private class Run(val finished: (Boolean) -> Unit) {
        var page: Page? = null
    }

    private var tab: Tab? = null
    private var going: Run? = null

    /** The tab's view is made: a run going in a hidden page goes on in it. */
    fun opened(view: Tab) {
        tab = view
        val run = going ?: return
        run.page?.close()
        run.page = null
        view.ask(true)
    }

    fun closed(view: Tab) {
        if (tab !== view) return
        tab = null
        if (going != null) failed()
    }

    /**
     * The tab, or the app, was left: what the person did there may have moved the next start. Not asked
     * while a run goes: to set the job would stop it, and the run's own end sets it.
     */
    fun left() {
        if (going == null) tab?.ask(false)
    }

    /** Android started the job. [finished] tells it the job is done: true where Android is to run it again. */
    fun start(finished: (Boolean) -> Unit) {
        // A page out of sight is stopped by Chromium after some minutes, storage and timers with it, and
        // nothing says so: such a view of the tab's is closed, so that the hidden page is the only one.
        tab?.takeUnless { it.running }?.let {
            log("tab closed for the run")
            it.close()
        }
        val run = Run(finished)
        going = run
        val view = tab
        // The job is answered first: making a web view can take longer than Android waits for that.
        if (view != null) {
            log("asked of the tab's page")
            view.ask(true)
        } else {
            main(0) { if (going === run && tab == null) hidden(run) }
        }
        main(LIMIT_MS) {
            if (going === run) {
                log("cut off at the bound")
                end(again = true)
            }
        }
    }

    private fun hidden(run: Run) {
        log("a hidden page is made")
        run.page = open(this) ?: return end(again = false)
    }

    /** Android took the job back. True where its run was going, and is to be run again. */
    fun stop(): Boolean {
        val run = going ?: return false
        going = null
        run.page?.close()
        return true
    }

    /** The page asked could not be had, or is gone. */
    fun failed() {
        if (going == null) return
        log("the page could not be had")
        end(again = true)
    }

    /** A word of a page asked (public/satori-page-daily.js). */
    fun said(text: String) {
        val word = try {
            JSONObject(text)
        } catch (e: JSONException) {
            return
        }
        if (going == null) {
            // What stands, or the answer of a run that was cut off here and went on in the tab's page.
            if (word.has("next")) follow(word)
        } else if (word.has("failed")) {
            log("the run failed")
            end(again = true)
        } else if (word.has("ran")) {
            log("answered: " + listOf("ran", "why", "wallets", "left").filter(word::has).joinToString(" ") { "$it=${word.get(it)}" })
            // Due still, straight after a run: something stands in its way (another page holding the site,
            // say). Set for now it would run again at once, for ever: Android's own backoff is the wait.
            val at = nextOf(word)
            val still = at != null && at - now() < SOON_MS
            end(again = still)
            if (!still) follow(word)
        }
        // Else a word of what stood before this run was asked for.
    }

    /** The app started. A force stop takes its job (some phones do so as it is swiped away): set again. */
    fun appStarted() {
        val at = kept.at ?: return
        if (!jobs.pending()) set(at)
    }

    private fun end(again: Boolean) {
        val run = going ?: return
        going = null
        run.page?.close()
        run.finished(again)
    }

    /** The next start a word says, in the phone's milliseconds; the site counts in seconds. */
    private fun nextOf(word: JSONObject): Long? = word.optLong("next").takeIf { it > 0 }?.let { it * 1000 }

    /** The job for the next start the site says, or none where it says none: off, or no time saved yet. */
    private fun follow(word: JSONObject) {
        val at = nextOf(word)
        kept.at = at
        if (at != null) return set(at)
        log("no next run")
        jobs.cancel()
    }

    private fun set(at: Long) {
        // The site's next start is never more than a day off, an hour more where the clocks change: further
        // is the phone's clock having moved, and would leave days with no run.
        val after = (at - now()).coerceIn(0, FURTHEST_MS)
        log("next run in ${after / 60_000} min")
        jobs.set(after)
    }

    companion object {
        const val FURTHEST_MS = 25 * 60 * 60_000L

        /**
         * A run is cut off here, and the job run again goes on with the wallets left. Android stops a job at
         * 10 minutes where the phone needs its resources (JobScheduler's documentation), and in the less used
         * standby buckets counts 10 minutes over hours; a wallet takes seconds, two minutes on a slow phone.
         */
        const val LIMIT_MS = 8 * 60_000L

        /** A next start sooner than this after a run is the same run, due still. The site's own waits are longer. */
        const val SOON_MS = 30_000L
    }
}
