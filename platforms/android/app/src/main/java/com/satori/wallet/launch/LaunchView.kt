package com.satori.wallet.launch

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import com.satori.wallet.R

/**
 * The launch animation over the web view, from the app's first frame: LaunchView.swift on Android
 * ([LaunchTimeline] what it shows, [LaunchRun] when it goes). It is placed by the window's size, as the
 * iPhone's fills the screen, not by its own bounds: Capacitor pads the window by the system bars, and may
 * take the padding away once the page shows.
 */
@SuppressLint("ViewConstructor")
class LaunchView(context: Context) : View(context) {
    // Animator duration scale 0 (animations removed): the mark stands still.
    private val still = !ValueAnimator.areAnimatorsEnabled()
    private val run = LaunchRun(
        still,
        now = SystemClock::elapsedRealtime,
        later = { ms, what -> postDelayed(what, ms) },
        cancel = { removeCallbacks(it) },
        takeAway = { (parent as? ViewGroup)?.removeView(this) },
    )
    private val scene = LaunchScene(resources.displayMetrics.density, context.getColor(R.color.satori_canvas))
    private val corner = IntArray(2)
    private val unclipped = mutableListOf<Triple<ViewGroup, Boolean, Boolean>>()

    // A tap skips it. Every touch on it ends here: none reaches the page beneath.
    init {
        setOnClickListener { run.tap() }
    }

    fun pageReady() = run.pageReady()

    fun onGone(done: Runnable) = run.onGone(done)

    fun ask(prompt: Runnable) = run.ask(prompt)

    override fun onDraw(canvas: Canvas) {
        val window = rootView
        if (window.width == 0 || window.height == 0) return
        val t = run.frame() ?: return
        getLocationInWindow(corner)
        canvas.translate(-corner[0].toFloat(), -corner[1].toFloat())
        scene.draw(canvas, window.width, window.height, LaunchTimeline.frame(t, still), run.opacity(t))
        postInvalidateOnAnimation()
    }

    // It draws over the padding round the window too, so no ancestor may clip to it while this is up.
    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        var above = parent
        while (above is ViewGroup) {
            unclipped.add(Triple(above, above.clipChildren, above.clipToPadding))
            above.clipChildren = false
            above.clipToPadding = false
            above = above.parent
        }
    }

    override fun onDetachedFromWindow() {
        for ((group, children, padding) in unclipped) {
            group.clipChildren = children
            group.clipToPadding = padding
        }
        unclipped.clear()
        run.dropped()
        super.onDetachedFromWindow()
    }
}
