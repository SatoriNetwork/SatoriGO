package com.satori.wallet.launch

import com.satori.wallet.launch.LaunchDrawing as D

/**
 * The launch view's clock and when it goes, as LaunchView.swift has it: once the page has said its first
 * screen is up and the floor has passed, on a tap, or at the longest whatever the page does; then a fade.
 *
 * The drawing has its own time, moved on by each frame drawn, at most [STEP] a frame: a phone can take
 * seconds over its first frames as the app opens, and by the clock they would have gone past the brush. The
 * floor is that time, so the brush is drawn before the view goes. The longest wait, from the first frame on
 * the screen, and the fade are the clock's. The view gives it the clock and the posting, so the JVM tests
 * hold it. Main thread only.
 */
class LaunchRun(
    private val still: Boolean,
    private val now: () -> Long,
    private val later: (Long, Runnable) -> Unit,
    private val cancel: (Runnable) -> Unit,
    private val takeAway: () -> Unit,
) {
    // The last frame drawn, and the drawing's time at it.
    private var last: Long? = null
    private var drawn = 0L

    // The first frame on the screen, or the first drawn until the view says which that was.
    private var since: Long? = null
    private var ready = false
    private var leaving: Long? = null
    private var over = false
    private val waiting = mutableListOf<Runnable>()

    // Posted, not left to the frames: an app out of sight draws none, and it must go all the same.
    private val end = Runnable { finish() }

    /** A frame is about to be drawn: the drawing's time in seconds, or null when there is nothing left to draw. */
    fun frame(): Double? {
        if (over) return null
        val at = now()
        val before = last
        last = at
        if (before == null) {
            since = at
            post()
        } else {
            drawn += minOf(at - before, STEP)
        }
        since?.let { if (leaving == null && at >= it + LONGEST) leaving = it + LONGEST }
        // Back to the moment the floor was reached, so the fade does not wait for the frame after it.
        if (leaving == null && ready && drawn >= floor) leave(at - (drawn - floor))
        leaving?.let {
            if (at - it >= FADE) {
                post()
                return null
            }
        }
        return drawn / 1000.0
    }

    /** The first frame of the drawing is on the screen: the longest wait counts from now. */
    fun onScreen() {
        if (over || leaving != null) return
        since = now()
        post()
    }

    /** How much of the view is left: 1 until it leaves, 0 once it has faded. */
    fun opacity(): Double {
        val gone = leaving?.let { (now() - it).toDouble() / FADE } ?: 0.0
        return 1 - LaunchTimeline.ease(LaunchTimeline.EASE_IN_OUT, gone)
    }

    fun pageReady() {
        ready = true
        if (drawn >= floor) leave(now())
    }

    fun tap() = leave(now())

    /** Runs [done] once the view is gone, at once if it is. */
    fun onGone(done: Runnable) {
        if (over) done.run() else waiting.add(done)
    }

    /**
     * The page waits on a prompt of the phone's before it can draw on (a wallet with no password asking
     * its lock as the app opens): the view goes as for a page that said it was ready, then [prompt] runs.
     */
    fun ask(prompt: Runnable) {
        onGone(prompt)
        pageReady()
    }

    /** The view left its window with its activity: nothing of it runs on, and its page is gone too. */
    fun dropped() {
        if (over) return
        over = true
        cancel(end)
        waiting.clear()
    }

    private val floor = millis(if (still) D.SHORTEST_STILL else D.SHORTEST)

    private fun leave(at: Long) {
        if (leaving == null) leaving = at
        post()
    }

    private fun post() {
        val gone = leaving?.plus(FADE) ?: since?.plus(LONGEST + FADE) ?: return
        if (over) return
        cancel(end)
        later(maxOf(0L, gone - now()), end)
    }

    private fun finish() {
        if (over) return
        over = true
        cancel(end)
        takeAway()
        waiting.forEach { it.run() }
        waiting.clear()
    }

    private companion object {
        /** The most one frame moves the drawing on: it keeps the clock down to ten frames a second. */
        const val STEP = 100L
        val LONGEST = millis(D.LONGEST)
        val FADE = millis(D.FADE)

        fun millis(seconds: Double) = Math.round(seconds * 1000)
    }
}
