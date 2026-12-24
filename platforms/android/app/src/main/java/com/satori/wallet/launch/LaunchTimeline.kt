package com.satori.wallet.launch

import com.satori.wallet.launch.LaunchDrawing as D

/** A ring the circle has let go: how strong, and how far out as a share of its radius. */
class LaunchRing(val alpha: Double, val scale: Double)

/** What the launch animation shows at one moment. */
class LaunchFrame(
    /** The light behind everything, come in over the flat canvas: 0 to 1. */
    val backdrop: Double,
    /** How much of its turn each bristle of the brush has made. */
    val brush: DoubleArray,
    /** The whole circle turning solid, once brushed. */
    val settle: Double,
    val figureAlpha: Double,
    val figureScale: Double,
    val lightAlpha: Double,
    val lightScale: Double,
    val rings: List<LaunchRing>,
)

/**
 * LaunchView.swift's drawing as a function of the time since the first drawn frame, in seconds
 * ([LaunchDrawing] has its numbers): a dropped frame skips ahead and never slows it. No Android in it.
 */
object LaunchTimeline {
    /** Android's splash screen paints one colour only, so the backdrop's light comes in: the one departure. */
    const val LIGHT_IN = 0.3

    /** Core Animation's easeInEaseOut: the fade and the light's breath. */
    val EASE_IN_OUT = doubleArrayOf(0.42, 0.0, 0.58, 1.0)

    /** [still]: animations are off, and the mark stands, lit (the iPhone's Reduce Motion). */
    fun frame(t: Double, still: Boolean): LaunchFrame {
        if (still) {
            val whole = DoubleArray(D.BRISTLES.size) { 1.0 }
            val unseen = List(D.RINGS) { LaunchRing(0.0, 1.0) }
            return LaunchFrame(1.0, whole, 1.0, 1.0, 1.0, D.LIGHT_ALPHA, 1.0, unseen)
        }
        val arrive = ease(D.FIGURE_CURVE, (t - D.FIGURE_AT) / D.FIGURE_FOR)
        val rise = ease(D.LIGHT_RISE_CURVE, (t - D.LIGHT_RISE_AT) / D.LIGHT_RISE_FOR)
        val breathing = t >= D.BREATH_AT
        val breath = breath(t - D.BREATH_AT)
        return LaunchFrame(
            backdrop = (t / LIGHT_IN).coerceIn(0.0, 1.0),
            brush = DoubleArray(D.BRISTLES.size) { i ->
                val (_, delay, duration) = D.BRISTLES[i]
                ease(D.BRUSH_CURVE, (t - D.BRUSH_AT - delay) / duration)
            },
            settle = ease(D.SETTLE_CURVE, (t - D.SETTLE_AT) / D.SETTLE_FOR),
            figureAlpha = arrive,
            figureScale = mix(D.FIGURE_FROM, 1.0, arrive),
            lightAlpha = if (breathing) mix(D.LIGHT_ALPHA, D.BREATH_ALPHA, breath) else D.LIGHT_ALPHA * rise,
            lightScale = if (breathing) mix(1.0, D.BREATH_SCALE, breath) else mix(D.LIGHT_RISE_FROM, 1.0, rise),
            rings = List(D.RINGS) { ring(t - if (it == 0) D.RING_FIRST else D.RING_SECOND) },
        )
    }

    /** [LaunchDrawing.OUTLINE]'s points, x and y of each in turn, in the square they were traced in. */
    fun outline(): FloatArray = D.OUTLINE.trim().split(Regex("[,\\s]+")).map { it.toFloat() }.toFloatArray()

    /** The side of the mark's square in a window, in pixels: a dp for each of the iPhone's points. */
    fun markSize(width: Int, height: Int, density: Float): Float =
        (minOf(width, height) / density * D.MARK_SHARE).coerceIn(D.MARK_LEAST, D.MARK_MOST).toFloat() * density

    /** cubic-bezier(x1, y1, x2, y2) at the share [x] of its time, held at 0 and 1 outside it. */
    fun ease(curve: DoubleArray, x: Double): Double {
        if (x <= 0) return 0.0
        if (x >= 1) return 1.0
        var low = 0.0
        var high = 1.0
        repeat(24) {
            val mid = (low + high) / 2
            if (bezier(curve[0], curve[2], mid) < x) low = mid else high = mid
        }
        return bezier(curve[1], curve[3], (low + high) / 2)
    }

    private fun bezier(a: Double, b: Double, u: Double) = 3 * u * (1 - u) * ((1 - u) * a + u * b) + u * u * u

    private fun mix(from: Double, to: Double, share: Double) = from + (to - from) * share

    // There and back, each way eased, from the moment it begins.
    private fun breath(since: Double): Double {
        if (since <= 0) return 0.0
        val turn = since % (2 * D.BREATH_FOR)
        return ease(EASE_IN_OUT, minOf(turn, 2 * D.BREATH_FOR - turn) / D.BREATH_FOR)
    }

    private fun ring(since: Double): LaunchRing {
        if (since < 0) return LaunchRing(0.0, 1.0)
        val share = since % D.RING_EVERY / D.RING_EVERY
        return LaunchRing(keyed(D.RING_ALPHAS, D.RING_ALPHA_AT, share), keyed(D.RING_SCALES, D.RING_SCALE_AT, share))
    }

    // Core Animation's keyframes: from value to value, each step eased by the rings' curve.
    private fun keyed(values: DoubleArray, at: DoubleArray, share: Double): Double {
        val next = at.indexOfFirst { share < it }
        if (next < 1) return values.last()
        val step = ease(D.RING_CURVE, (share - at[next - 1]) / (at[next] - at[next - 1]))
        return mix(values[next - 1], values[next], step)
    }
}
