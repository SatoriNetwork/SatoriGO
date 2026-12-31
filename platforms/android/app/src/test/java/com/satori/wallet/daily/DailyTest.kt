package com.satori.wallet.daily

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L

/** Android's alarm and holder, the app's keeping of the start, and the main thread, shared by one process and the next. */
private class Phone(val sdk: Int = 34) {
    var time = 1_000_000_000_000L

    /** What was asked of Android, in order. */
    val asked = mutableListOf<String>()
    var pending = false
    var kept: Long? = null

    /** The alarm as last set: the time asked for and when it was asked. */
    var alarm: Pair<Long, Long>? = null

    val holder = object : Holder {
        override fun now() = Unit.also { asked.add("hold"); pending = true }
        override fun cancel() = Unit.also { asked.add("drop"); pending = false }
        override fun pending() = pending
    }
    val alarms = object : Alarm {
        override fun set(at: Long) = Unit.also { asked.add("alarm ${(at - time) / MINUTE}"); alarm = at to time }
        override fun cancel() = Unit.also { asked.add("alarm off"); alarm = null }
    }
    val box = object : Kept {
        override var at: Long?
            get() = kept
            set(value) { kept = value }
    }

    /** A word of a page's, with a next start [minutes] from now. */
    fun next(minutes: Long?) = """{"next":${minutes?.let { (time + it * MINUTE) / 1000 }}}"""
    fun ran(minutes: Long?) = """{"ran":true,"left":0,"wallets":2,${next(minutes).drop(1)}"""

    /**
     * The latest Android rings the alarm as set: three quarters of the wait from setting it on, and from Android 12 an
     * hour at most (AlarmManagerService.maxTriggerTime).
     */
    fun latest(): Long {
        val (to, set) = checkNotNull(alarm) { "no alarm stands" }
        val window = (to - set) * 3 / 4
        return to + if (sdk >= 31) minOf(window, 60 * MINUTE) else window
    }

    /** The alarm rings, as late or as early as Android may, in [app] or a process started for it. */
    fun ring(app: Process = Process(this), late: Boolean = true) {
        time = if (late) latest() else alarm!!.first
        alarm = null
        app.daily.keptStart()
    }
}

/** A process of the app. */
private class Process(phone: Phone, private val able: Boolean = true) {
    /** The main thread: what was posted, waiting to be run. */
    private val posted = mutableListOf<Pair<Long, () -> Unit>>()

    /** The tasks made for a run out of sight, and how many of them are closed. */
    var made = 0
    var closed = 0

    /** The jobs Android was told are done, and whether each is to be run again. */
    val finished = mutableListOf<Boolean>()
    val daily: Daily = Daily(
        phone.holder,
        phone.alarms,
        phone.box,
        { after, what -> posted.add(after to what) },
        { _ -> if (able) Page { closed++ }.also { made++ } else null },
        sdk = phone.sdk,
        now = { phone.time },
    )

    fun start() = daily.start { finished.add(it) }

    /** The oldest bound posted comes, and no later one. */
    fun firstBound() = posted.removeAt(posted.indexOfFirst { it.first == Daily.LIMIT_MS }).second()

    fun next(after: Long = 0) {
        val due = posted.filter { it.first == after }
        posted.removeAll(due)
        due.forEach { it.second() }
    }
}

class DailyTest {
    private val phone = Phone()
    private val app = Process(phone)

    // The booking from a status.

    @Test
    fun aRunDueAlreadyIsHeldNow() {
        app.daily.said(phone.next(-30))
        assertEquals(listOf("alarm 17", "hold"), phone.asked)
    }

    // The app says it as a run begins, and at its every change while a day is due: asked anew each time, a run waiting
    // out Android's backoff after a failed one would run at once, again and again.
    @Test
    fun aRunDueAndHeldAlreadyIsLeftAsItIs() {
        app.daily.said(phone.next(-30))
        app.daily.said(phone.next(-29))
        assertEquals(listOf("alarm 17", "hold"), phone.asked)
    }

    @Test
    fun aStartAheadIsAnAlarmSetBeforeItAndWhatWasHeldIsDropped() {
        app.daily.said(phone.next(600))
        assertEquals(listOf("drop", "alarm 540"), phone.asked)
    }

    @Test
    fun withNoNextStartNothingIsBookedAndWhatWasIsTakenBack() {
        app.daily.said(phone.next(600))
        phone.asked.clear()
        app.daily.said(phone.next(null))
        assertEquals(listOf("alarm off", "drop"), phone.asked)
        assertEquals(null, phone.kept)
    }

    @Test
    fun aNextStartThatIsNoTimeIsNoneAndEndsNothing() {
        app.daily.said("""{"next":"soon"}""")
        assertEquals(listOf("alarm off", "drop"), phone.asked)
    }

    @Test
    fun aWordThatSaysNothingOfTheNextStartLeavesTheBookingAsItIs() {
        app.daily.said(phone.next(600))
        phone.asked.clear()
        app.daily.said("""{"failed":true}""")
        app.daily.said("not a word of the script's")
        assertEquals(emptyList<String>(), phone.asked)
    }

    // The phone's clock put back since the start was written down, say.
    @Test
    fun aStartMoreThanADayAndAnHourAheadRingsNoLaterThanThat() {
        app.daily.said(phone.next(5 * 1440))
        Process(phone).daily.keptStart()
        assertEquals(listOf("drop", "alarm 1440", "drop", "alarm 1440"), phone.asked)
    }

    // The alarm. Android rings it at the time set or after: later by three quarters of the wait from setting it at
    // most, and from Android 12 (API 31) by an hour at most; 8 to 11 have no such cap. So its latest ring is what is
    // aimed, never past the time it is for.

    @Test
    fun noAlarmCanRingPastItsStartAndEarlyRingsAreSetAgainTillTheRunIsAsked() {
        for (sdk in listOf(26, 30, 31, 34)) {
            for (minutes in listOf(1L, 3, 30, 35, 139, 141, 600, 1440, 1500)) {
                for (late in listOf(false, true)) {
                    val phone = Phone(sdk)
                    val at = (phone.time / 1000 + minutes * 60) * 1000
                    Process(phone).daily.said("""{"next":${at / 1000}}""")
                    val case = "API $sdk, $minutes min ahead, late=$late"
                    var rings = 0
                    while ("hold" !in phone.asked) {
                        assertTrue("$case: may ring ${(phone.latest() - at) / MINUTE} min after", phone.latest() <= at)
                        phone.ring(late = late)
                        assertTrue("$case: rung again and again", ++rings < 14)
                    }
                    assertTrue("$case: asked ${at - phone.time} ms before", phone.time in at - Daily.SOON_MS..at)
                    if (late) assertEquals("$case: an idle phone rings it once", 1, rings)
                }
            }
        }
    }

    // A day ahead, an alarm set an hour early may ring 17 hours late where Android has no cap.
    @Test
    fun aDayAheadTheAlarmIsSetAnHourEarlyFromAndroid12AndFourSeventhsOfTheWayBefore() {
        for ((sdk, minutes) in listOf(30 to 822, 31 to 1380)) {
            val phone = Phone(sdk)
            Process(phone).daily.said(phone.next(1440))
            assertEquals("API $sdk", listOf("drop", "alarm $minutes"), phone.asked)
        }
    }

    // The section counts a run due from its second: rung a moment before it, the run is held and waits for it.
    @Test
    fun aRingJustBeforeTheStartIsTakenAsItAndTheTaskAskedAtTheStart() {
        app.daily.said(phone.next(60))
        phone.time += 60 * MINUTE - 20_000
        phone.asked.clear()
        app.daily.keptStart()
        assertEquals(listOf("alarm 17", "hold"), phone.asked)
        app.start()
        app.next()
        assertEquals(0, app.made)
        app.next(20_000)
        assertEquals(1, app.made)
    }

    // Behind a run asked. Android may drop what it is asked (a bind that times out, an onStartJob unanswered) or never
    // start it, and a process may die with its run going: an alarm stands behind each, and asks again.

    @Test
    fun anAlarmIsSetBeforeARunIsAskedToRingWithinHalfAnHour() {
        app.daily.said(phone.next(-30))
        assertEquals(listOf("alarm 17", "hold"), phone.asked)
        assertTrue(phone.latest() <= phone.time + 30 * MINUTE)
    }

    // Asked again of a holder that has it still, it is in place of the one not started: one run.
    @Test
    fun aRunAskedAndDroppedOrNeverStartedIsAskedAgainAtTheRing() {
        for (dropped in listOf(true, false)) {
            val phone = Phone()
            Process(phone).daily.said(phone.next(-1))
            phone.pending = !dropped
            phone.asked.clear()
            phone.ring()
            assertEquals("dropped=$dropped", listOf("alarm 17", "hold"), phone.asked)
        }
    }

    @Test
    fun aRunWhoseProcessDiesUnansweredIsAskedAgainAtTheRing() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        phone.pending = false // gone with its process
        phone.asked.clear()
        phone.ring()
        assertEquals(listOf("alarm 17", "hold"), phone.asked)
    }

    @Test
    fun aRunThatAnswersLeavesTheAlarmAtTheNextStartAndARingAsksForNoOther() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        app.daily.said(phone.ran(1439))
        assertEquals(listOf("alarm 17", "hold", "drop", "alarm 1379"), phone.asked)
        phone.asked.clear()
        phone.ring(late = false)
        assertEquals(listOf("drop", "alarm 34"), phone.asked)
    }

    // A restart of the phone takes the alarm, an update of the app is followed the same way.

    @Test
    fun theKeptStartAheadIsSetAgain() {
        app.daily.said(phone.next(600))
        phone.alarm = null
        phone.time += 60 * MINUTE
        Process(phone).daily.keptStart()
        assertEquals(listOf("drop", "alarm 540", "drop", "alarm 480"), phone.asked)
    }

    // Also over what an app before this one left set for later, which Android would hold while the phone is idle.
    @Test
    fun theKeptStartDueIsHeldNowEvenOverWhatIsBooked() {
        app.daily.said(phone.next(600))
        phone.pending = true
        phone.time += 601 * MINUTE
        phone.asked.clear()
        Process(phone).daily.keptStart()
        assertEquals(listOf("alarm 17", "hold"), phone.asked)
    }

    @Test
    fun aRingAsARunGoesAsksForNoSecondOneAndAnAlarmStandsStill() {
        app.daily.said(phone.next(-1))
        app.start()
        phone.asked.clear()
        phone.ring(app)
        assertEquals(listOf("alarm 17"), phone.asked)
    }

    @Test
    fun withNoRunWantedNothingIsBooked() {
        app.daily.keptStart()
        app.daily.said(phone.next(null))
        phone.asked.clear()
        Process(phone).daily.keptStart()
        assertEquals(emptyList<String>(), phone.asked)
    }

    // A change of the phone's clock or time zone. The day's time is a local one, so the kept start is the old clock's:
    // the section is asked, by a run, which runs only what is due and says the next start by the new one.

    @Test
    fun aChangeOfClockOrZoneHoldsARunAndItsAnswerSetsTheAlarmAnew() {
        app.daily.said(phone.next(600))
        phone.time -= 3 * 1440 * MINUTE // the clock set back: the alarm is days off
        phone.asked.clear()
        app.daily.clockChanged()
        assertEquals(listOf("alarm 17", "hold"), phone.asked)
        app.start()
        app.next()
        app.daily.said("""{"ran":false,"why":"not due","next":${(phone.time + 600 * MINUTE) / 1000}}""")
        assertEquals(listOf("alarm 17", "hold", "drop", "alarm 540"), phone.asked)
        assertEquals(listOf(false), app.finished)
    }

    @Test
    fun aChangeOfClockWithNothingBookedAsksNothing() {
        app.daily.clockChanged()
        app.daily.said(phone.next(null))
        phone.asked.clear()
        app.daily.clockChanged()
        assertEquals(emptyList<String>(), phone.asked)
    }

    // Its answer, when it comes, is by the new clock already.
    @Test
    fun aChangeOfClockAsARunGoesAsksForNoSecondOne() {
        app.daily.said(phone.next(600))
        app.start()
        phone.asked.clear()
        app.daily.clockChanged()
        assertEquals(listOf("alarm 17"), phone.asked)
    }

    // The run.

    // A process started by Android for the job, as after the phone's restart: nothing of the tab's is there.
    @Test
    fun withNoViewAHiddenPageIsMadeInATaskOfItsOwn() {
        app.start()
        assertEquals("nothing is built inside the job's answer", 0, app.made)
        app.next()
        assertEquals(1, app.made)
    }

    @Test
    fun aPhoneThatCanMakeNoPageEndsTheJobForGood() {
        val old = Process(phone, able = false)
        old.start()
        old.next()
        assertEquals(listOf(false), old.finished)
    }

    // The job after a run.

    @Test
    fun aRunAnsweredClosesItsPageEndsTheJobOnceAndSetsTheNext() {
        app.start()
        app.next()
        app.daily.said(phone.ran(1440))
        assertEquals(1, app.closed)
        assertEquals(listOf(false), app.finished)
        assertEquals(listOf("drop", "alarm 1380"), phone.asked)
        app.next(Daily.LIMIT_MS)
        assertEquals(listOf(false), app.finished)
    }

    @Test
    fun aRunTheSiteAnswersAsOffLeavesNothingBooked() {
        app.start()
        app.next()
        app.daily.said("""{"ran":false,"why":"off","next":null}""")
        assertEquals(listOf("alarm off", "drop"), phone.asked)
        assertEquals(listOf(false), app.finished)
    }

    // Set for now it would run again at once, and again, for as long as it is in its way.
    @Test
    fun aRunThatLeavesTheRunDueStillIsRunAgainByAndroidsBackoffNotSetForNow() {
        app.start()
        app.next()
        app.daily.said("""{"ran":false,"why":"Satori is open in another page","next":${phone.time / 1000}}""")
        assertEquals(listOf(true), app.finished)
        assertEquals(1, app.closed)
        assertEquals(emptyList<String>(), phone.asked)
    }

    // The bound.

    @Test
    fun aRunPastTheBoundIsCutOffItsPageClosedAndTheJobRunAgain() {
        app.start()
        app.next()
        app.next(Daily.LIMIT_MS)
        assertEquals(1, app.closed)
        assertEquals(listOf(true), app.finished)
        assertEquals("Android's backoff sets it: the app sets none", emptyList<String>(), phone.asked)
    }

    @Test
    fun theBoundIsUnderTheTenMinutesAndroidGivesAJob() {
        assertTrue(Daily.LIMIT_MS < 10 * MINUTE)
        assertTrue("room for every wallet of a few, at two minutes the slowest", Daily.LIMIT_MS >= 5 * MINUTE)
    }

    @Test
    fun theBoundOfARunBeforeDoesNotCutTheOneAfter() {
        app.start()
        app.next()
        app.daily.said(phone.ran(600))
        app.start()
        app.next()
        app.firstBound()
        assertEquals(listOf(false), app.finished)
        assertEquals(1, app.closed)
    }

    @Test
    fun theJobAfterACutOffRunAsksAgain() {
        app.start()
        app.next()
        app.next(Daily.LIMIT_MS)
        app.start()
        app.next()
        assertEquals(2, app.made)
        app.daily.said(phone.ran(600))
        assertEquals(listOf(true, false), app.finished)
    }

    // A run cut off or failed.

    @Test
    fun aRunThatFailedIsRunAgain() {
        app.start()
        app.next()
        app.daily.said("""{"failed":true}""")
        assertEquals(1, app.closed)
        assertEquals(listOf(true), app.finished)
    }

    @Test
    fun aPageThatCouldNotBeHadIsRunAgain() {
        app.start()
        app.next()
        app.daily.failed()
        app.daily.failed()
        assertEquals(1, app.closed)
        assertEquals(listOf(true), app.finished)
    }

    @Test
    fun aRunAndroidStopsClosesItsPageAndAsksToBeRunAgain() {
        app.start()
        app.next()
        assertTrue(app.daily.stop())
        assertEquals(1, app.closed)
        assertEquals("nothing is told to a job taken back", emptyList<Boolean>(), app.finished)
    }

    // Set for the next start while its run still goes, the job is stopped by Android: nothing is to run again.
    @Test
    fun aStopAfterTheRunIsOverAsksForNothing() {
        app.start()
        app.next()
        app.daily.said(phone.ran(600))
        assertEquals(false, app.daily.stop())
        assertEquals(1, app.closed)
    }

    @Test
    fun aWordOfAChangeOnceARunHasStartedSetsNothingAndEndsNothing() {
        app.start()
        app.daily.said(phone.next(600))
        assertEquals(emptyList<String>(), phone.asked)
        assertEquals(emptyList<Boolean>(), app.finished)
    }
}
