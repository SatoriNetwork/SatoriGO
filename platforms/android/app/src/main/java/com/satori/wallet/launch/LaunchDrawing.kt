// Written by `npm run launch:android` from platforms/ios/App/App/LaunchView.swift: a number is changed there.
// Times in seconds, colours 0xAARRGGBB, curves as cubic-bezier(x1, y1, x2, y2).
package com.satori.wallet.launch

object LaunchDrawing {
    const val SHORTEST = 2.1
    const val SHORTEST_STILL = 0.5
    const val LONGEST = 6.0
    const val FADE = 0.38
    val BACKDROP = intArrayOf(0xff171b30.toInt(), 0xff0d0d0d.toInt(), 0xff080808.toInt())
    val BACKDROP_AT = floatArrayOf(0.0f, 0.6f, 1.0f)
    const val BACKDROP_X = 0.5
    const val BACKDROP_Y = 0.44
    const val BACKDROP_ACROSS = 0.8
    const val BACKDROP_DOWN = 0.62
    const val MARK_SHARE = 0.46
    const val MARK_LEAST = 176.0
    const val MARK_MOST = 260.0
    const val MARK_Y = 0.47
    const val SQUARE = 1098.0
    const val MIDDLE = 548.5
    const val LIGHT_SIZE = 0.92
    const val LIGHT_Y = 0.44
    val LIGHT = intArrayOf(0xff909fff.toInt(), 0x9e5a5aff.toInt(), 0x335a5aff.toInt(), 0x005a5aff.toInt())
    val LIGHT_AT = floatArrayOf(0.0f, 0.26f, 0.58f, 1.0f)
    const val LIGHT_ALPHA = 0.62
    const val LIGHT_RISE_AT = 1.05
    const val LIGHT_RISE_FOR = 1.1
    const val LIGHT_RISE_FROM = 0.7
    val LIGHT_RISE_CURVE = doubleArrayOf(0.0, 0.0, 0.58, 1.0)
    const val BREATH_AT = 2.15
    const val BREATH_FOR = 2.6
    const val BREATH_ALPHA = 0.95
    const val BREATH_SCALE = 1.12
    const val RINGS = 2
    const val RING_RADIUS = 0.444
    val RING_COLOUR = 0xff9caaff.toInt()
    const val RING_WIDTH = 1.0
    const val RING_FIRST = 1.5
    const val RING_SECOND = 4.1
    const val RING_EVERY = 5.2
    val RING_CURVE = doubleArrayOf(0.2, 0.6, 0.3, 1.0)
    val RING_ALPHAS = doubleArrayOf(0.0, 0.55, 0.0, 0.0)
    val RING_ALPHA_AT = doubleArrayOf(0.0, 0.12, 0.7, 1.0)
    val RING_SCALES = doubleArrayOf(1.0, 1.5, 1.5)
    val RING_SCALE_AT = doubleArrayOf(0.0, 0.7, 1.0)
    val GLOW = 0xff5a5aff.toInt()
    const val GLOW_ALPHA = 0.38
    const val GLOW_RADIUS = 0.03
    val INK = intArrayOf(0xffffffff.toInt(), 0xffd8daff.toInt())
    val INK_AT = floatArrayOf(0.1f, 1.0f)
    const val OUTSIDE = 386.0
    const val INSIDE = 392.0
    const val FIGURE_X = 0.5
    const val FIGURE_Y = 0.56
    const val FIGURE_AT = 0.85
    const val FIGURE_FOR = 0.85
    const val FIGURE_FROM = 0.965
    val FIGURE_CURVE = doubleArrayOf(0.2, 0.7, 0.2, 1.0)
    val BRISTLES = arrayOf(
        doubleArrayOf(381.5, 0.0, 1.3),
        doubleArrayOf(400.5, 0.03, 1.33),
        doubleArrayOf(419.5, 0.012, 1.31),
        doubleArrayOf(438.5, 0.055, 1.36),
        doubleArrayOf(457.5, 0.03, 1.33),
        doubleArrayOf(476.5, 0.075, 1.39),
        doubleArrayOf(495.5, 0.05, 1.35),
    )
    const val BRISTLE_FROM = 38.0
    const val BRISTLE_WIDTH = 27.0
    const val BRUSH_AT = 0.12
    val BRUSH_CURVE = doubleArrayOf(0.5, 0.0, 0.14, 1.0)
    const val SETTLE_AT = 1.5
    const val SETTLE_FOR = 0.35
    val SETTLE_CURVE = doubleArrayOf(0.0, 0.0, 0.58, 1.0)
}
