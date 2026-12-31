package com.satori.wallet.daily

import org.json.JSONException
import org.json.JSONObject
import java.util.TimeZone

/** What is made for one run with no screen, and asks for it as it comes up (DailyNative's task). */
fun interface Page {
    fun close()
}

/** Android's one alarm for the run, which rings with the phone idle too. Set, it takes the place of the one before. */
interface Alarm {
    /** Whether Android lets the app ring at the very time: from Android 12 the person may have a say. */
    fun mayBeExact(): Boolean

    /** Ring at [at]. Only where [mayBeExact]: elsewhere Android throws. */
    fun exactly(at: Long)

    /** Ring at [at] or some time after it. */
    fun about(at: Long)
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
    var times: String?

    /** As the section last said it, a wallet is still to be tried again. */
    var owed: Boolean
}

/** What a ring from outside shows the person, and how long it stands at most: none has anything to open by a tap. */
enum class Notice(val standsMs: Long) {
    /** The service takes it over where one holds the run; else it goes once no run can still be going. */
    SENDING(Daily.LIMIT_MS),
    NOTHING_DUE(60 * 60_000L),
    LATER(60 * 60_000L),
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
    private val now: () -> Long = System::currentTimeMillis,
    private val log: (String) -> Unit = {},
    private val ringed: Holder = holder,
    private val notice: (Notice) -> Unit = {},
    private val push: ((String?) -> Unit) -> Unit = { it(null) },
    private val zone: () -> String = { TimeZone.getDefault().id },
    private val rezone: (() -> Unit) -> Unit = { it() },
) {
    private val times = Times(kept)

    /** [set]: the start it is for, in unix seconds; null where none was due as it was held. */
    private class Run(val finished: (Boolean) -> Unit, val set: Long?) {
        var page: Page? = null
    }

    private var going: Run? = null

    /**
     * The holder is up. [finished] tells it the run is done: true where it is to be run again. False where a run is
     * held already: this holder holds nothing, and [finished] is never called.
     */
    fun start(finished: (Boolean) -> Unit): Boolean {
        if (going != null) return false
        val run = Run(finished, due())
        going = run
        run.set?.let { times.first(it, "held", seconds()) }
        // The holder is answered first: making the task can take longer than Android waits for that. Up just before the
        // start ([keptStart]), the task is asked at it: the section counts a run due from its second.
        val early = kept.at?.minus(now())?.takeIf { it in 1 until SOON_MS } ?: 0
        main(early) { if (going === run) hidden(run) }
        main(LIMIT_MS) {
            if (going === run) {
                log("cut off at the bound")
                end(again = true, how = "cut off")
            }
        }
        return true
    }

    private fun hidden(run: Run) {
        log("the task is asked for")
        run.set?.let { times.first(it, "started", seconds()) }
        run.page = open(this) ?: return end(again = false, how = "no page")
    }

    /** Android took the holder back. True where its run was going, and is to be run again. */
    fun stop(): Boolean {
        val run = going ?: return false
        going = null
        ended(run, "stopped")
        run.page?.close()
        return true
    }

    /** The page asked could not be had, or is gone. */
    fun failed() {
        if (going == null) return
        log("the page could not be had")
        end(again = true, how = "failed")
    }

    /** A word of the section's: the run's task's (satori-native/src/dailytask.js), or of a change (app.js). */
    fun said(text: String) {
        val word = try {
            JSONObject(text)
        } catch (e: JSONException) {
            return
        }
        if (word.has("left")) kept.owed = word.optInt("left") > 0
        if (going == null) {
            // What stands now, or the answer of a run that was cut off here.
            if (word.has("next")) follow(word)
        } else if (word.has("failed")) {
            log("the run failed")
            end(again = true, how = "failed")
        } else if (word.has("ran")) {
            log("answered: " + listOf("ran", "why", "wallets", "left").filter(word::has).joinToString(" ") { "$it=${word.get(it)}" })
            // Due still, straight after a run: something stands in its way (another page holding the site,
            // say). Held anew it would run again at once, for ever: the holder's backoff is the wait.
            val at = nextOf(word)
            val still = at != null && at - now() < SOON_MS
            end(again = still, how = "answered")
            if (!still) follow(word)
        }
        // Else a word of a change: the run's own answer says the next start, and to drop what holds it would stop it.
    }

    /**
     * The kept start, held to: the alarm rang, the app started (a force stop takes the alarm, and some phones do one
     * as the app is swiped away), the phone was restarted or the app updated. Still ahead, the alarm is set again;
     * due, the run is asked. A ring while a run goes asks for no second one. One run a day whatever asks: the section
     * runs only one that is due.
     */
    fun keptStart(rang: Boolean = false) {
        val at = kept.at ?: return
        if (rang) due()?.let { times.first(it, "rang", seconds()) }
        if (going != null) return standBy()
        if (at - now() >= SOON_MS) return book(at)
        log("due")
        ask()
    }

    /**
     * The server's ring from outside, for a phone whose own alarm has not done it. With a run due and none held, one is
     * held at once: by the service ([ringed]), which Android lets a message of high priority start from the background,
     * and for one Google has lowered ([high] false) by the job. The person is shown it either way, as a ring that shows
     * nothing is lowered later. With no run wanted it does nothing: the section has no account left to tell the
     * Service by, which rings no phone it has not heard from in 7 days.
     */
    fun rung(high: Boolean) {
        val at = kept.at ?: return
        // Ahead after a run that failed is its wait to try again: not sent is not the same as nothing to send.
        if (going == null && at - now() >= SOON_MS) return notice(if (kept.owed) Notice.LATER else Notice.NOTHING_DUE)
        notice(Notice.SENDING)
        due()?.let {
            times.first(it, "pushed", seconds())
            if (!high) times.first(it, "lowered", true)
        }
        standBy()
        if (going != null) return
        log("rung from outside" + if (high) "" else ", lowered")
        if (!high) return holder.now()
        holder.cancel() // a job asked and not started: the service's run is in its place
        try {
            ringed.now()
        } catch (e: IllegalStateException) {
            // Android refuses it (the app restricted by the person, say). Left to go, this would end the app.
            log("the service was refused: the job")
            holder.now()
        }
    }

    /**
     * What the section tells the Satori Service of this phone, as JSON text: its push id (`fid`, none where there is no
     * push), its time zone and the kept starts' times. [answered]: asked by the run as it answers, while what holds it
     * still does. [then] on the main thread.
     */
    fun phone(answered: Boolean, then: (String) -> Unit) = push { fid ->
        if (answered) going?.let { ended(it, "answered") }
        then(JSONObject().put("fid", fid).put("tz", zone()).put("starts", times.all()).toString())
    }

    /** The Satori Service has [text], as [phone] gave it: a start that has ended, and not changed since, is let go. */
    fun told(text: String) = times.told(JSONObject(text).getJSONArray("starts"))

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
     * The phone's time zone changed. React Native's engine keeps the one it first read (Hermes caches it, and React
     * Native never has it look again), so one that runs reads it again ([rezone]) before the section is asked anything:
     * the next start it says, and a first prediction's time of day, are by the clock of where the phone is.
     */
    fun zoneChanged() = rezone { clockChanged() }

    /**
     * A run asked of the holder, which has one at most: asked again, it is in place of one not started. The alarm is set
     * behind it first: Android may drop what it is asked, or never start it.
     */
    private fun ask() {
        standBy()
        holder.now()
    }

    /** The alarm to ring [AGAIN_MS] on, to ask again should nothing come of the run asked or going. */
    private fun standBy() {
        ringAt(now() + AGAIN_MS)
    }

    /**
     * The alarm at [at] itself, exact: from Android 12 that one is not counted against the app's standby bucket, as an
     * inexact one is, which Android may then hold for an hour or a day. Where the person has turned exact alarms off
     * (Android 12 and 12L), the inexact one, at the same time.
     */
    private fun ringAt(at: Long) = if (alarm.mayBeExact()) alarm.exactly(at) else alarm.about(at)

    private fun seconds() = now() / 1000

    /** The start that is due, in unix seconds. */
    private fun due(): Long? = kept.at?.takeIf { it - now() < SOON_MS }?.let { it / 1000 }

    private fun ended(run: Run, how: String) {
        run.set?.let { times.ended(it, seconds(), how) }
    }

    private fun end(again: Boolean, how: String) {
        val run = going ?: return
        going = null
        ended(run, how)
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
        val to = minOf(at, now() + FURTHEST_MS)
        ringAt(to)
        log("next run in ${(at - now()) / 60_000} min, alarm in ${(to - now()) / 60_000}")
    }

    companion object {
        const val FURTHEST_MS = 25 * 60 * 60_000L

        /** A run asked is asked again after this, should nothing come of it. */
        const val AGAIN_MS = 30 * 60_000L

        /**
         * A run is cut off here, and the job run again goes on with the wallets left. Android stops a job at
         * 10 minutes where the phone needs its resources (JobScheduler's documentation), and in the less used
         * standby buckets counts 10 minutes over hours; a wallet takes seconds, two minutes on a slow phone.
         */
        const val LIMIT_MS = 8 * 60_000L

        /**
         * A next start sooner than this is taken as now: no alarm is set for it, and after a run it is the same run,
         * due still. The site's own waits are longer.
         */
        const val SOON_MS = 30_000L
    }
}
