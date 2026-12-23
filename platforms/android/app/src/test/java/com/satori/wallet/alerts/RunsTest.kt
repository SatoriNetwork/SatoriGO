package com.satori.wallet.alerts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RunsTest {
    private val alerts = Alerts(FakeBox(), FakeNotices(), FakeJobs()) { 1_000L }

    /** The main thread: what was posted, waiting to be run. */
    private val posted = mutableListOf<Pair<Long, () -> Unit>>()

    /** What each run's page was given to look at. */
    private val pages = mutableListOf<String>()
    private val begun = mutableListOf<Run>()
    private var closed = 0

    /** The jobs Android was told are done. */
    private val finished = mutableListOf<String>()
    private val runs: Runs<String> = Runs({ id, _ -> begin(id) }, { finished.add(it) })

    private fun begin(id: Int): Run? = Run(
        alerts,
        { after, what -> posted.add(after to what) },
        { _, input -> pages.add(input); Page { closed++ } },
        { runs.ended(id) },
    ).takeIf { it.start() }?.also { begun.add(it) }

    private fun watch(vararg keys: String) =
        alerts.watch("""{"v":1,"accounts":"${keys.joinToString()}"}""", keys.toList())

    /** On, one wallet watched, the quarter hour's run going. */
    private fun going() {
        alerts.set(true)
        watch("w1:evrmore")
        assertTrue(runs.start(EVERY, "every"))
        next()
        assertEquals(1, pages.size)
    }

    private fun next() {
        val due = posted.filter { it.first == 0L }
        posted.removeAll(due)
        due.forEach { it.second() }
    }

    /** The run's page is done, and the main thread has taken it in. */
    private fun done(run: Run) {
        run.done()
        next()
    }

    @Test
    fun withNothingToRunAJobIsDoneAtOnce() {
        assertFalse(runs.start(EVERY, "every"))
        assertTrue(posted.isEmpty())
        assertTrue(finished.isEmpty())
    }

    @Test
    fun aJobThatComesWhileARunIsGoingRunsWhenThatOneEnds() {
        going()
        // A wallet added: the run going was not told of it.
        watch("w1:evrmore", "w2:evrmore")
        assertTrue("kept, not dropped", runs.start(NOW, "now"))
        next()
        assertEquals("one run at a time", 1, pages.size)
        done(begun[0])
        assertEquals(listOf("every"), finished)
        next()
        assertEquals(2, pages.size)
        assertTrue("it looks at the wallet added", "w2:evrmore" in pages[1])
        done(begun[1])
        assertEquals(listOf("every", "now"), finished)
        assertEquals(2, closed)
    }

    @Test
    fun aJobThatWaitedAndFindsNothingToRunIsToldDone() {
        going()
        runs.start(NOW, "now")
        alerts.set(false)
        done(begun[0])
        next()
        assertEquals(listOf("every", "now"), finished)
        assertEquals(1, pages.size)
    }

    @Test
    fun aJobAndroidTakesBackWhileItWaitsIsNotRun() {
        going()
        runs.start(NOW, "now")
        runs.stop(NOW)
        done(begun[0])
        next()
        assertEquals(listOf("every"), finished)
        assertEquals(1, pages.size)
    }

    @Test
    fun aRunAndroidStopsIsToldNothingAndTheJobWaitingRuns() {
        going()
        runs.start(NOW, "now")
        runs.stop(EVERY)
        assertEquals(1, closed)
        next()
        assertEquals(2, pages.size)
        assertTrue(finished.isEmpty())
        done(begun[1])
        assertEquals(listOf("now"), finished)
    }

    @Test
    fun afterARunTheNextJobStartsOneOfItsOwn() {
        going()
        done(begun[0])
        assertTrue(runs.start(NOW, "now"))
        next()
        assertEquals(2, pages.size)
        assertEquals(listOf("every"), finished)
    }

    private companion object {
        const val EVERY = 1
        const val NOW = 2
    }
}
