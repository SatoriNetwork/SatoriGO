package com.satori.wallet.alerts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RunTest {
    private val box = FakeBox()
    private val notices = FakeNotices()
    private var time = 1_000L
    private val alerts = Alerts(box, notices, FakeJobs()) { time }

    /** The main thread: what was posted, waiting to be run. */
    private val posted = mutableListOf<Pair<Long, () -> Unit>>()
    private val pages = mutableListOf<String>()
    private var closed = 0
    private var finished = 0
    private val run = Run(
        alerts,
        { after, what -> posted.add(after to what) },
        { _, input -> pages.add(input); Page { closed++ } },
        { finished++ },
    )

    private fun on() {
        alerts.set(true)
        alerts.watch("""{"v":1}""", listOf("w1:evrmore"))
    }

    private fun next(after: Long = 0) {
        val due = posted.filter { it.first == after }
        posted.removeAll(due)
        due.forEach { it.second() }
    }

    @Test
    fun theJobIsAnsweredBeforeTheWebViewIsBuilt() {
        on()
        assertTrue(run.start())
        assertEquals("nothing is built inside the answer", emptyList<String>(), pages)
        next()
        assertEquals(1, pages.size)
    }

    @Test
    fun nothingToRunBuildsNothing() {
        assertFalse(run.start())
        on()
        notices.on = false
        assertFalse(run.start())
        assertTrue(posted.isEmpty())
        assertTrue(box.kept["ran"] == null)
    }

    @Test
    fun withNoAccountToWatchNothingIsBuiltAndNoRunIsNoted() {
        alerts.set(true)
        alerts.watch("""{"v":1,"accounts":[]}""", emptyList())
        assertFalse(run.start())
        assertTrue(posted.isEmpty())
        assertNull("no run that no server answered", alerts.status().lastRun)
    }

    @Test
    fun aPageThatIsDoneEndsTheRunOnce() {
        on()
        run.start()
        next()
        time = 3_000
        run.done()
        next()
        run.done()
        next()
        next(Run.LIMIT_MS)
        assertEquals(1, closed)
        assertEquals(1, finished)
        assertEquals(3_000L, alerts.status().lastRun)
        assertFalse(alerts.status().answered)
    }

    @Test
    fun aRunTooLongIsEnded() {
        on()
        run.start()
        next()
        next(Run.LIMIT_MS)
        assertEquals(1, closed)
        assertEquals(1, finished)
    }

    @Test
    fun aPageThatNeverSpokeIsGivenUpOnLongBeforeTheRunsWholeLength() {
        on()
        run.start()
        next()
        next(Run.START_MS)
        assertEquals(1, closed)
        assertEquals(1, finished)
        assertTrue("about what a start takes, not the run's length", Run.START_MS * 5 <= Run.LIMIT_MS)
    }

    @Test
    fun aPageThatSpokeHasTheRunsWholeLength() {
        on()
        run.start()
        next()
        run.spoke()
        next(Run.START_MS)
        assertEquals(0, closed)
        assertEquals(0, finished)
        next(Run.LIMIT_MS)
        assertEquals(1, closed)
        assertEquals(1, finished)
    }

    @Test
    fun aRunEndsAndAndroidIsToldWhenThePhoneCannotWrite() {
        on()
        run.start()
        next()
        box.full = true
        run.done()
        next()
        assertEquals(1, closed)
        assertEquals(1, finished)
    }

    @Test
    fun aRunAndroidStopsWhileThePhoneCannotWriteThrowsNothing() {
        on()
        run.start()
        next()
        run.report("w1:evrmore", "[]", "1")
        box.full = true
        run.stop()
        assertEquals(1, closed)
    }

    @Test
    fun aRunAndroidStopsClosesItsPageAndTellsAndroidNothing() {
        on()
        run.start()
        next()
        run.stop()
        assertEquals(1, closed)
        assertEquals(0, finished)
    }

    @Test
    fun aRunAndroidStopsBeforeAnyAccountWasReadLeavesTheLastLookAsItWas() {
        on()
        alerts.ran(true)
        time = 2_000
        run.start()
        next()
        run.stop()
        assertEquals(1_000L, alerts.status().lastRun)
        assertTrue("not said of a run that was cut off: no server answered", alerts.status().answered)
    }

    @Test
    fun aRunAndroidStopsAfterAnAccountWasReadIsTheLastLook() {
        on()
        time = 2_000
        run.start()
        next()
        run.report("w1:evrmore", "[]", "1")
        run.stop()
        assertEquals(2_000L, alerts.status().lastRun)
        assertTrue(alerts.status().answered)
    }

    @Test
    fun aRunStoppedBeforeItsWebViewWasBuiltBuildsNone() {
        on()
        run.start()
        run.stop()
        next()
        assertTrue(pages.isEmpty())
    }

    @Test
    fun anAccountReadMeansAServerAnswered() {
        on()
        run.start()
        next()
        assertTrue(run.report("w1:evrmore", "[]", "1"))
        run.done()
        next()
        assertTrue(alerts.status().answered)
    }

    @Test
    fun anAccountOnlyTriedIsKeptAndSaysNoServerAnswered() {
        on()
        run.start()
        next()
        assertTrue(run.tried("w1:evrmore", "1"))
        run.done()
        next()
        assertEquals("1", box.get("state:w1:evrmore"))
        assertFalse(alerts.status().answered)
    }

    @Test
    fun aReportNotKeptIsSaidSoToThePage() {
        on()
        run.start()
        next()
        box.full = true
        assertFalse(run.report("w1:evrmore", "[]", "1"))
        assertFalse(run.report("w1:evrmore", "not json", "1"))
    }
}
