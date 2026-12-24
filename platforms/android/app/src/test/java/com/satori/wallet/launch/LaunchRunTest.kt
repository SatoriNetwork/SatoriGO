package com.satori.wallet.launch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.satori.wallet.launch.LaunchDrawing as D

/** When the launch view goes. A phone of its own: a clock, and what is posted to run later. */
class LaunchRunTest {
    private var now = 50_000L
    private val posted = mutableListOf<Pair<Long, Runnable>>()
    private var taken = 0

    private fun run(still: Boolean = false) = LaunchRun(
        still,
        now = { now },
        later = { delay, what -> posted.add(now + delay to what) },
        cancel = { what -> posted.removeAll { it.second === what } },
        takeAway = { taken++ },
    )

    private fun pass(ms: Long) {
        val end = now + ms
        while (true) {
            val next = posted.filter { it.first <= end }.minByOrNull { it.first } ?: break
            posted.remove(next)
            now = next.first
            next.second.run()
        }
        now = end
    }

    private fun ms(seconds: Double) = Math.round(seconds * 1000)

    private val floor = ms(D.SHORTEST)
    private val most = ms(D.LONGEST)
    private val fade = ms(D.FADE)

    /** Gone `after` ms from here, and not a millisecond before. */
    private fun goneIn(after: Long) {
        pass(after - 1)
        assertEquals("gone too soon", 0, taken)
        pass(1)
        assertEquals("still there", 1, taken)
    }

    @Test
    fun aPageThatNeverSaysReadyCannotKeepItUp() {
        run().frame()
        assertTrue(most + fade <= 6400)
        goneIn(most + fade)
    }

    @Test
    fun itLeavesOnPageReadyButNotBeforeItsFloor() {
        val run = run()
        run.frame()
        pass(200)
        run.pageReady()
        goneIn(floor + fade - 200)
    }

    @Test
    fun aPageReadyAfterTheFloorSendsItAwayAtOnce() {
        val run = run()
        run.frame()
        pass(3000)
        run.pageReady()
        goneIn(fade)
    }

    @Test
    fun theFloorCountsFromTheFirstDrawnFrameWhateverCameBefore() {
        val run = run()
        run.pageReady()
        pass(900)
        assertEquals(0, taken)
        assertEquals(0.0, run.frame()!!, 0.0)
        goneIn(floor + fade)
    }

    @Test
    fun aTapSkipsIt() {
        val run = run()
        run.frame()
        pass(500)
        run.tap()
        goneIn(fade)
    }

    @Test
    fun nothingBringsItBackOnceItIsLeaving() {
        val run = run()
        run.frame()
        pass(most + 100)
        run.pageReady()
        run.tap()
        goneIn(fade - 100)
    }

    @Test
    fun itFadesFromWholeToNothing() {
        val run = run()
        run.frame()
        assertEquals(1.0, run.opacity(D.LONGEST), 0.001)
        assertEquals(0.5, run.opacity(D.LONGEST + D.FADE / 2), 0.001)
        assertEquals(0.0, run.opacity(D.LONGEST + D.FADE), 0.001)
    }

    // Animations off: the still mark 0.5 s at the least, and no later at the most.
    @Test
    fun stillItsFloorIsTheShorterOne() {
        val run = run(still = true)
        run.frame()
        run.pageReady()
        goneIn(ms(D.SHORTEST_STILL) + fade)
    }

    @Test
    fun stillItWaitsNoLongerAtTheMost() {
        run(still = true).frame()
        goneIn(most + fade)
    }

    // What a dropped frame does: the next one is further on, and nothing lasts longer.
    @Test
    fun aFramesTimeIsTheClocksSinceTheFirst() {
        val run = run()
        assertEquals(0.0, run.frame()!!, 0.0)
        pass(1700)
        assertEquals(1.7, run.frame()!!, 0.0)
    }

    // Posted work waits out a phone's sleep, the clock does not: the first frame after sends it away.
    @Test
    fun comeBackToLateItIsFinished() {
        val run = run()
        run.frame()
        now += 60_000
        assertNull(run.frame())
        pass(0)
        assertEquals(1, taken)
    }

    @Test
    fun onceGoneNoFrameIsDrawnAndNothingIsLeftPosted() {
        val run = run()
        run.frame()
        pass(most + fade)
        assertNull(run.frame())
        run.pageReady()
        run.tap()
        assertTrue(posted.isEmpty())
        assertEquals(1, taken)
    }

    @Test
    fun whoWaitsForItIsToldOnceItIsGone() {
        val run = run()
        var told = 0
        run.frame()
        run.onGone { told++ }
        pass(most + fade - 1)
        assertEquals(0, told)
        pass(1)
        assertEquals(1, told)
        run.onGone { told++ }
        assertEquals(2, told)
    }

    // The activity torn down under it (a lost renderer): nothing runs on after.
    @Test
    fun droppedWithItsWindowItLeavesNothingPosted() {
        val run = run()
        var told = 0
        run.frame()
        run.onGone { told++ }
        run.dropped()
        assertTrue(posted.isEmpty())
        pass(most + fade)
        assertEquals(0, taken)
        assertEquals(0, told)
        assertNull(run.frame())
    }
}
