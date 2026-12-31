package com.satori.wallet.daily

import android.os.Build
import org.json.JSONException
import org.json.JSONObject

/** What is made for one run with no screen, and asks for it as it comes up (DailyNative's task). */
fun interface Page {
    fun close()
}

/** Android's one alarm for the run, which rings with the phone idle too. */
interface Alarm {
    /** Ring at [at] or some time after it, in place of the time set before. */
    fun set(at: Long)
    fun cancel()
}

/** What holds a run to its end with no screen: Android's job, a foreground service before Android 12. */
interface Holder {
    /** Start a run now, in place of one not started yet. */
    fun now()
    fun cancel()

    /** A run is asked for or going. */
    fun pending(): Boolean
}

/** The next start as last said, in the app's own keeping: what takes Android's alarm away leaves this. */
interface Kept {
    var at: Long?
}

/**
 * The phone app's side of the Satori section's daily run. The section runs it (every account in turn, once
 * a day, going on where one was cut off) and says when the next would start, at each change while it runs; the alarm is
 * set by that at once, so that no way of leaving the app matters. At that time the app holds a run, open or not, which
 * asks the headless task, never two. While a next start is kept an alarm always stands, whatever becomes of what
 * Android was asked.
 * Nothing of the run is kept here.
 *
 * One instance in the app's process, on the main thread only.
 *
 * @param main posts a task to the main thread, after so many milliseconds
 * @param open makes the task, null where it cannot
 */
class Daily(
    private val holder: Holder,
    private val alarm: Alarm,
    private val kept: Kept,
    private val main: (Long, () -> Unit) -> Unit,
    private val open: (Daily) -> Page?,
    /** Android's version: how late it may ring an alarm ([aim]). */
    private val sdk: Int,
    private val now: () -> Long = System::currentTimeMillis,
    private val log: (String) -> Unit = {},
) {
    private class Run(val finished: (Boolean) -> Unit) {
        var page: Page? = null
    }

    private var going: Run? = null

    /** The holder is up. [finished] tells it the run is done: true where it is to be run again. */
    fun start(finished: (Boolean) -> Unit) {
        val run = Run(finished)
        going = run
        // The holder is answered first: making the task can take longer than Android waits for that. Up just before the
        // start ([keptStart]), the task is asked at it: the section counts a run due from its second.
        val early = kept.at?.minus(now())?.takeIf { it in 1 until SOON_MS } ?: 0
        main(early) { if (going === run) hidden(run) }
        main(LIMIT_MS) {
            if (going === run) {
                log("cut off at the bound")
                end(again = true)
            }
        }
    }

    private fun hidden(run: Run) {
        log("the task is asked for")
        run.page = open(this) ?: return end(again = false)
    }

    /** Android took the holder back. True where its run was going, and is to be run again. */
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

    /** A word of the section's: the run's task's (satori-native/src/dailytask.js), or of a change (app.js). */
    fun said(text: String) {
        val word = try {
            JSONObject(text)
        } catch (e: JSONException) {
            return
        }
        if (going == null) {
            // What stands now, or the answer of a run that was cut off here.
            if (word.has("next")) follow(word)
        } else if (word.has("failed")) {
            log("the run failed")
            end(again = true)
        } else if (word.has("ran")) {
            log("answered: " + listOf("ran", "why", "wallets", "left").filter(word::has).joinToString(" ") { "$it=${word.get(it)}" })
            // Due still, straight after a run: something stands in its way (another page holding the site,
            // say). Held anew it would run again at once, for ever: the holder's backoff is the wait.
            val at = nextOf(word)
            val still = at != null && at - now() < SOON_MS
            end(again = still)
            if (!still) follow(word)
        }
        // Else a word of a change: the run's own answer says the next start, and to drop what holds it would stop it.
    }

    /**
     * The kept start, held to: the alarm rang, the app started (a force stop takes the alarm, and some phones do one
     * as the app is swiped away), the phone was restarted or the app updated. Still ahead, as a ring may find it, the
     * alarm is set again; due, the run is asked. A ring while a run goes asks for no second one. One run a day whatever
     * asks: the section runs only one that is due.
     */
    fun keptStart() {
        val at = kept.at ?: return
        if (going != null) return standBy()
        if (at - now() >= SOON_MS) return book(at)
        log("due")
        ask()
    }

    /**
     * The phone's clock or time zone changed. The section's day is a local one, so the kept start is the old clock's:
     * a run is asked, which runs only what is due and says the next start by the new one.
     */
    fun clockChanged() {
        if (kept.at == null) return
        if (going != null) return standBy()
        log("the clock or the time zone changed")
        ask()
    }

    /**
     * A run asked of the holder, which has one at most: asked again, it is in place of one not started. The alarm is set
     * behind it first: Android may drop what it is asked, or never start it.
     */
    private fun ask() {
        standBy()
        holder.now()
    }

    /** The alarm to ring within [AGAIN_MS], to ask again should nothing come of the run asked or going. */
    private fun standBy() {
        aim(now() + AGAIN_MS)
    }

    /**
     * The alarm, aimed so that Android cannot ring it past [at]; gives the time set. Android rings an inexact alarm at
     * its time or later, by up to three quarters of the wait from setting it: so it is set four sevenths of the way, and
     * rung before [at] it is set again ([keptStart]). From Android 12 (API 31) it is an hour late at most, so there it
     * is never needed more than an hour early; Android 8 to 11 (API 26 to 30) have no such cap.
     */
    private fun aim(at: Long): Long {
        val from = now()
        var to = from + (at - from) * 4 / 7
        if (sdk >= Build.VERSION_CODES.S) to = maxOf(to, at - HOUR_MS)
        alarm.set(to)
        return to
    }

    private fun end(again: Boolean) {
        val run = going ?: return
        going = null
        run.page?.close()
        run.finished(again)
    }

    /** The next start a word says, in the phone's milliseconds; the site counts in seconds. */
    private fun nextOf(word: JSONObject): Long? = word.optLong("next").takeIf { it > 0 }?.let { it * 1000 }

    /** Booked for the next start the section says, or nothing where it says none: off, or no time saved yet. */
    private fun follow(word: JSONObject) {
        val at = nextOf(word)
        kept.at = at
        if (at == null) {
            log("no next run")
            alarm.cancel()
            return holder.cancel()
        }
        if (at - now() >= SOON_MS) return book(at)
        // Due already, and held: that has the run. It may be waiting out Android's backoff after a run that failed, and
        // asked anew it would run at once, and again at each word while the run is due.
        if (!holder.pending()) ask()
    }

    /** A start still ahead: the alarm for it, and nothing held until then. */
    private fun book(at: Long) {
        holder.cancel()
        // The site's next start is never more than a day off, an hour more where the clocks change: further
        // is the phone's clock having moved, and would leave days with no run.
        val to = aim(minOf(at, now() + FURTHEST_MS))
        log("next run in ${(at - now()) / 60_000} min, alarm in ${(to - now()) / 60_000}")
    }

    companion object {
        const val FURTHEST_MS = 25 * 60 * 60_000L

        /** A run asked is asked again within this, should nothing come of it. */
        const val AGAIN_MS = 30 * 60_000L

        private const val HOUR_MS = 60 * 60_000L

        /**
         * A run is cut off here, and the job run again goes on with the wallets left. Android stops a job at
         * 10 minutes where the phone needs its resources (JobScheduler's documentation), and in the less used
         * standby buckets counts 10 minutes over hours; a wallet takes seconds, two minutes on a slow phone.
         */
        const val LIMIT_MS = 8 * 60_000L

        /**
         * A next start sooner than this is taken as now: a ring is not set again for it (the last seconds would be a
         * chain of rings), and after a run it is the same run, due still. The site's own waits are longer.
         */
        const val SOON_MS = 30_000L
    }
}
