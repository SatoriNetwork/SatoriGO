package com.satori.wallet.daily

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L

/** Android's alarm and holder, the app's keeping of the start, and the main thread, shared by one process and the next. */
private class Phone {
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
        { phone.time },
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
        assertEquals(listOf("hold"), phone.asked)
    }

    // The app says it as a run begins, and at its every change while a day is due: asked anew each time, a run waiting
    // out Android's backoff after a failed one would run at once, again and again.
    @Test
    fun aRunDueAndHeldAlreadyIsLeftAsItIs() {
        app.daily.said(phone.next(-30))
        app.daily.said(phone.next(-29))
        assertEquals(listOf("hold"), phone.asked)
    }

    @Test
    fun aStartAheadIsAnAlarmSetBeforeItAndWhatWasHeldIsDropped() {
        app.daily.said(phone.next(600))
        assertEquals(listOf("drop", "alarm 565"), phone.asked)
    }

    @Test
    fun aStartSoonIsAnAlarmForItsTime() {
        app.daily.said(phone.next(20))
        assertEquals(listOf("drop", "alarm 20"), phone.asked)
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
        assertEquals(listOf("drop", "alarm 1500", "drop", "alarm 1500"), phone.asked)
    }

    // The alarm. Android rings it at its time or after, up to three quarters of the wait later and an hour at most.

    /** Rings the alarm as early or as late as Android may, until the run is held: the minutes after its time. */
    private fun heldAfter(minutes: Long, late: Boolean): Double {
        val phone = Phone()
        val at = (phone.time / 1000 + minutes * 60) * 1000
        Process(phone).daily.said("""{"next":${at / 1000}}""")
        var rings = 0
        while ("hold" !in phone.asked) {
            val (to, asked) = phone.alarm!!
            phone.alarm = null
            phone.time = to + if (late) minOf((to - asked) * 3 / 4, 60 * MINUTE) else 0L
            Process(phone).daily.keptStart()
            assertTrue("rung again and again", ++rings < 4)
        }
        return (phone.time - at).toDouble() / MINUTE
    }

    @Test
    fun howeverAndroidRingsTheRunStartsAtItsTimeOrWithin30Minutes() {
        for (minutes in listOf(1L, 3, 20, 34, 35, 36, 50, 80, 115, 600, 1440)) {
            for (late in listOf(false, true)) {
                val after = heldAfter(minutes, late)
                assertTrue("$minutes min ahead, late=$late: held $after min after its time", after >= 0 && after <= 30)
            }
        }
    }

    // A restart of the phone takes the alarm, an update of the app is followed the same way.

    @Test
    fun theKeptStartAheadIsSetAgain() {
        app.daily.said(phone.next(600))
        phone.alarm = null
        phone.time += 60 * MINUTE
        Process(phone).daily.keptStart()
        assertEquals(listOf("drop", "alarm 565", "drop", "alarm 505"), phone.asked)
    }

    // Also over what an app before this one left set for later, which Android would hold while the phone is idle.
    @Test
    fun theKeptStartDueIsHeldNowEvenOverWhatIsBooked() {
        app.daily.said(phone.next(600))
        phone.pending = true
        phone.time += 601 * MINUTE
        phone.asked.clear()
        Process(phone).daily.keptStart()
        assertEquals(listOf("hold"), phone.asked)
    }

    @Test
    fun theAlarmAsARunGoesAsksForNoSecondOne() {
        app.daily.said(phone.next(-1))
        app.start()
        phone.asked.clear()
        app.daily.keptStart()
        assertEquals(emptyList<String>(), phone.asked)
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
        assertEquals(listOf("hold"), phone.asked)
        app.start()
        app.next()
        app.daily.said("""{"ran":false,"why":"not due","next":${(phone.time + 600 * MINUTE) / 1000}}""")
        assertEquals(listOf("hold", "drop", "alarm 565"), phone.asked)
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
        assertEquals(emptyList<String>(), phone.asked)
    }

    // A holder with no backoff of Android's (the foreground service before Android 12).
    @Test
    fun aRunToBeRunAgainCanBeAskedLater() {
        app.daily.later()
        assertEquals(listOf("alarm 30"), phone.asked)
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
        assertEquals(listOf("drop", "alarm 1405"), phone.asked)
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
