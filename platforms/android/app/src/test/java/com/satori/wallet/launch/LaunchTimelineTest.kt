package com.satori.wallet.launch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import com.satori.wallet.launch.LaunchDrawing as D

/** The launch animation at a time since its first drawn frame: LaunchView.swift's drawing. */
class LaunchTimelineTest {
    private fun at(t: Double, still: Boolean = false) = LaunchTimeline.frame(t, still)

    private fun near(expected: Double, actual: Double) = assertEquals(expected, actual, 0.002)

    @Test
    fun theFirstFrameIsTheDarkAlone() {
        val f = at(0.0)
        near(0.0, f.backdrop)
        for (share in f.brush) near(0.0, share)
        near(0.0, f.settle)
        near(0.0, f.figureAlpha)
        near(0.0, f.lightAlpha)
        for (ring in f.rings) near(0.0, ring.alpha)
        assertEquals(D.BRISTLES.size, f.brush.size)
        assertEquals(D.RINGS, f.rings.size)
    }

    // Android's splash screen paints one colour only, so the light behind comes in.
    @Test
    fun theLightBehindComesInOverTheFirst300Milliseconds() {
        near(0.3, LaunchTimeline.LIGHT_IN)
        near(0.5, at(0.15).backdrop)
        near(1.0, at(0.3).backdrop)
    }

    @Test
    fun eachBristleBrushesFromItsDelayForItsDuration() {
        D.BRISTLES.forEachIndexed { i, (_, delay, duration) ->
            val start = D.BRUSH_AT + delay
            near(0.0, at(start).brush[i])
            near(1.0, at(start + duration).brush[i])
            // cubic-bezier(.5, 0, .14, 1) is past half way at half its time.
            val half = at(start + duration / 2).brush[i]
            assert(half > 0.7 && half < 0.9) { "half way, bristle $i had $half" }
        }
    }

    @Test
    fun theFigureArrivesAndTheWholeCircleSettles() {
        near(0.0, at(D.FIGURE_AT).figureAlpha)
        near(D.FIGURE_FROM, at(D.FIGURE_AT).figureScale)
        near(1.0, at(D.FIGURE_AT + D.FIGURE_FOR).figureAlpha)
        near(1.0, at(D.FIGURE_AT + D.FIGURE_FOR).figureScale)
        near(0.0, at(D.SETTLE_AT).settle)
        near(1.0, at(D.SETTLE_AT + D.SETTLE_FOR).settle)
    }

    @Test
    fun theLightRisesAndThenBreathes() {
        near(0.0, at(D.LIGHT_RISE_AT).lightAlpha)
        near(D.LIGHT_RISE_FROM, at(D.LIGHT_RISE_AT).lightScale)
        near(D.LIGHT_ALPHA, at(D.BREATH_AT).lightAlpha)
        near(1.0, at(D.BREATH_AT).lightScale)
        near(D.BREATH_ALPHA, at(D.BREATH_AT + D.BREATH_FOR).lightAlpha)
        near(D.BREATH_SCALE, at(D.BREATH_AT + D.BREATH_FOR).lightScale)
        near(D.LIGHT_ALPHA, at(D.BREATH_AT + 2 * D.BREATH_FOR).lightAlpha)
    }

    @Test
    fun theTwoRingsLetGoOneAfterTheOtherAndAgain() {
        listOf(D.RING_FIRST, D.RING_SECOND).forEachIndexed { i, begins ->
            for (turn in 0..1) {
                val start = begins + turn * D.RING_EVERY
                near(D.RING_ALPHAS[1], at(start + D.RING_ALPHA_AT[1] * D.RING_EVERY).rings[i].alpha)
                near(0.0, at(start + D.RING_ALPHA_AT[2] * D.RING_EVERY).rings[i].alpha)
                near(D.RING_SCALES[1], at(start + D.RING_SCALE_AT[1] * D.RING_EVERY).rings[i].scale)
            }
        }
        near(0.0, at(D.RING_SECOND - 0.5 * D.RING_EVERY).rings[1].alpha)
    }

    // Animations turned off on the phone: the iPhone's Reduce Motion.
    @Test
    fun stillTheMarkStandsLitFromTheFirstFrame() {
        for (t in listOf(0.0, 1.0, 5.0)) {
            val f = at(t, still = true)
            near(1.0, f.backdrop)
            for (share in f.brush) near(1.0, share)
            near(1.0, f.settle)
            near(1.0, f.figureAlpha)
            near(1.0, f.figureScale)
            near(D.LIGHT_ALPHA, f.lightAlpha)
            near(1.0, f.lightScale)
            for (ring in f.rings) near(0.0, ring.alpha)
        }
    }

    // By the window's size, as the iPhone by its view's, which is the whole screen.
    @Test
    fun theMarkIsAShareOfTheShortSideHeldBetweenTwoSizes() {
        fun size(width: Int, height: Int, density: Float) = LaunchTimeline.markSize(width, height, density).toDouble()
        near(720 * D.MARK_SHARE, size(720, 1600, 1.75f))
        near(720 * D.MARK_SHARE, size(1600, 720, 1.75f))
        near(D.MARK_LEAST * 2, size(640, 960, 2f))
        near(D.MARK_MOST * 2, size(1600, 2560, 2f))
    }

    // The traced mark: x and y of each point in turn, from the first to the last, all in the square.
    @Test
    fun theOutlineIsTheTracedMarkWhole() {
        val points = LaunchTimeline.outline()
        assertEquals(0, points.size % 2)
        assertTrue("${points.size} numbers", points.size > 800)
        assertTrue(points.all { it >= 0 && it <= D.SQUARE })
        assertEquals(listOf(541.5f, 62.5f), points.take(2))
        assertEquals(listOf(521.5f, 63.2f), points.takeLast(2))
    }
}
