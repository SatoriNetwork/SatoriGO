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
    private var last: LaunchRun? = null

    private fun run(still: Boolean = false) = LaunchRun(
        still,
        now = { now },
        later = { delay, what -> posted.add(now + delay to what) },
        cancel = { what -> posted.removeAll { it.second === what } },
        takeAway = { taken++ },
    ).also { last = it }

    /** Time passes with no frame drawn: the phone's thread is held, or the app is out of sight. */
    private fun stall(ms: Long) {
        val end = now + ms
        while (true) {
            val next = posted.filter { it.first <= end }.minByOrNull { it.first } ?: break
            posted.remove(next)
            now = next.first
            next.second.run()
        }
        now = end
    }

    /** Time passes on a phone that draws: once a frame has been drawn, another every `every` ms. */
    private fun pass(ms: Long, every: Long = 10) {
        val end = now + ms
        while (now < end) {
            stall(minOf(every, end - now))
            if (posted.isNotEmpty()) last?.frame()
        }
        stall(0)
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
    fun aSecondTapAsItLeavesDoesNotStartItsLeavingAgain() {
        val run = run()
        run.frame()
        pass(500)
        run.tap()
        pass(fade / 2)
        run.tap()
        goneIn(fade - fade / 2)
    }

    // The page says it is ready, then the phone's lock is asked, which says so again.
    @Test
    fun theLockAskedAsItLeavesDoesNotStartItsLeavingAgain() {
        val run = run()
        run.frame()
        pass(3000)
        run.pageReady()
        pass(fade / 2)
        run.ask {}
        goneIn(fade - fade / 2)
    }

    @Test
    fun itFadesFromWholeToNothing() {
        val run = run()
        run.frame()
        pass(most)
        assertEquals(1.0, run.opacity(), 0.001)
        stall(fade / 2)
        assertEquals(0.5, run.opacity(), 0.001)
        now += fade - fade / 2
        assertEquals(0.0, run.opacity(), 0.001)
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

    // Down to ten frames a second the drawing keeps the clock: a dropped frame is skipped, not slowed for.
    @Test
    fun framesAtTheirUsualPaceKeepTheClock() {
        for (every in listOf(16L, 33L, 100L)) {
            val run = run()
            assertEquals(0.0, run.frame()!!, 0.0)
            repeat(10) {
                now += every
                assertEquals((it + 1) * every / 1000.0, run.frame()!!, 1e-9)
            }
        }
    }

    // A phone whose first frames take seconds to reach the screen: nothing of the brush has gone by.
    @Test
    fun aFirstFrameFiveSecondsLateStillBeginsAtTheBrushsStart() {
        val run = run()
        run.frame()
        stall(5000)
        val next = run.frame()!!
        assertEquals(0.1, next, 1e-9)
        assertTrue(next < D.BRUSH_AT)
    }

    @Test
    fun aStallMidWayMovesTheDrawingOnByOneStepAndNoMore() {
        val run = run()
        run.frame()
        pass(800)
        stall(2000)
        assertEquals(0.9, run.frame()!!, 1e-9)
        now += 16
        assertEquals(0.916, run.frame()!!, 1e-9)
    }

    // The page is up while the thread was held: the mark is not sent away before its brush has been drawn.
    @Test
    fun aStallDoesNotCountToTheFloor() {
        val run = run()
        run.frame()
        run.pageReady()
        stall(3000)
        assertEquals(0, taken)
        // The first frame after it moves the drawing 100 ms, and the rest of the floor is still to come.
        run.frame()
        goneIn(floor + fade - 100)
    }

    @Test
    fun theCapCountsFromTheFirstFrameOnTheScreen() {
        val run = run()
        run.frame()
        stall(5000)
        run.onScreen()
        goneIn(most + fade)
    }

    @Test
    fun beforeAnyFrameIsSaidToBeOnTheScreenItsCapStillHolds() {
        run().frame()
        stall(most + fade)
        assertEquals(1, taken)
    }

    @Test
    fun aFrameSaidToBeOnTheScreenOnceItIsLeavingChangesNothing() {
        val run = run()
        run.frame()
        run.tap()
        stall(100)
        run.onScreen()
        goneIn(fade - 100)
    }

    // Out of sight it draws nothing, so it never sees its floor drawn: the longest wait takes it away.
    @Test
    fun outOfSightItGoesAtTheLongest() {
        val run = run()
        run.frame()
        run.pageReady()
        stall(most + fade - 1)
        assertEquals(0, taken)
        stall(1)
        assertEquals(1, taken)
    }

    // The fade is the clock's, however few frames are drawn in it: a touch is gone within it.
    @Test
    fun aStallDoesNotStretchTheFade() {
        val run = run()
        run.frame()
        run.tap()
        stall(fade)
        assertEquals(1, taken)
        assertNull(run.frame())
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

    // Dropped before its time: a frame still asked of it draws nothing, and so asks for no other.
    @Test
    fun droppedBeforeItsTimeNothingMoreIsDrawn() {
        val run = run()
        run.frame()
        pass(500)
        run.dropped()
        assertNull(run.frame())
    }

    // A wallet with no password asks the phone's lock as the app opens, before its page has drawn: the
    // prompt is held until the view is gone, and the view goes as for a page that said it was ready.
    @Test
    fun aPromptAskedWhileItShowsComesOnceItIsGoneAtItsFloor() {
        val run = run()
        var asked = 0
        run.frame()
        pass(200)
        run.ask { asked++ }
        pass(floor + fade - 201)
        assertEquals(0, asked)
        pass(1)
        assertEquals(1, taken)
        assertEquals(1, asked)
    }

    @Test
    fun aHeldPromptComesWhenATapSendsTheViewAway() {
        val run = run()
        var asked = 0
        run.frame()
        run.ask { asked++ }
        pass(500)
        run.tap()
        pass(fade - 1)
        assertEquals(0, asked)
        pass(1)
        assertEquals(1, asked)
    }

    @Test
    fun askedAsTheLongestWaitEndsItComesOnceItHasFaded() {
        val run = run()
        var asked = 0
        run.frame()
        pass(most + 100)
        run.ask { asked++ }
        pass(fade - 101)
        assertEquals(0, asked)
        pass(1)
        assertEquals(1, asked)
    }

    @Test
    fun askedBeforeTheFirstFrameItStillWaitsForTheWholeView() {
        val run = run()
        var asked = 0
        run.ask { asked++ }
        pass(900)
        assertEquals(0, asked)
        run.frame()
        pass(floor + fade - 1)
        assertEquals(0, asked)
        pass(1)
        assertEquals(1, asked)
    }

    @Test
    fun withAnimationsOffAHeldPromptComesAfterTheShorterFloor() {
        val run = run(still = true)
        var asked = 0
        run.frame()
        run.ask { asked++ }
        pass(ms(D.SHORTEST_STILL) + fade - 1)
        assertEquals(0, asked)
        pass(1)
        assertEquals(1, asked)
    }

    @Test
    fun askedOnceItIsGoneThePromptComesAtOnce() {
        val run = run()
        var asked = 0
        run.frame()
        pass(most + fade)
        run.ask { asked++ }
        assertEquals(1, asked)
    }

    // The activity torn down under it: its page is gone too, and nothing is left to ask or to run.
    @Test
    fun droppedWithItsActivityAHeldPromptIsNotLeftWaiting() {
        val run = run()
        var asked = 0
        run.frame()
        run.ask { asked++ }
        run.dropped()
        assertTrue(posted.isEmpty())
        pass(most + fade)
        assertEquals(0, asked)
    }
}

