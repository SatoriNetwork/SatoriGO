package com.satori.wallet.launch

import com.satori.wallet.launch.LaunchDrawing as D

/**
 * When the launch view goes, as LaunchView.swift has it: once the page has said its first screen is up and
 * the floor has passed, on a tap, or at the longest whatever the page does; then a fade. Times are since
 * its first drawn frame. The view gives it the clock and the posting, so the JVM tests hold it. Main
 * thread only.
 */
class LaunchRun(
    private val still: Boolean,
    private val now: () -> Long,
    private val later: (Long, Runnable) -> Unit,
    private val cancel: (Runnable) -> Unit,
    private val takeAway: () -> Unit,
) {
    private var first: Long? = null
    private var ready: Long? = null
    private var tapped: Long? = null
    private var over = false
    private val waiting = mutableListOf<Runnable>()

    // Posted, not left to the frames: an app out of sight draws none, and it must go all the same.
    private val end = Runnable { finish() }

    /** A frame is about to be drawn: its time in seconds, or null when there is nothing left to draw. */
    fun frame(): Double? {
        if (over) return null
        val at = now()
        if (first == null) {
            first = at
            post()
        }
        val t = since(at)
        if (t < goneAt()) return t
        post()
        return null
    }

    /** How much of the view is left at [t]: 1 until it leaves, 0 once it has faded. */
    fun opacity(t: Double) = 1 - LaunchTimeline.ease(LaunchTimeline.EASE_IN_OUT, (t - leavesAt()) / D.FADE)

    fun pageReady() {
        if (ready == null) ready = now()
        post()
    }

    fun tap() {
        if (tapped == null) tapped = now()
        post()
    }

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

    private fun since(at: Long) = maxOf(0L, at - (first ?: at)) / 1000.0

    private fun leavesAt(): Double {
        var leaves = D.LONGEST
        val floor = if (still) D.SHORTEST_STILL else D.SHORTEST
        ready?.let { leaves = minOf(leaves, maxOf(since(it), floor)) }
        tapped?.let { leaves = minOf(leaves, since(it)) }
        return leaves
    }

    private fun goneAt() = leavesAt() + D.FADE

    private fun post() {
        val started = first
        if (over || started == null) return
        cancel(end)
        later(maxOf(0L, Math.round(goneAt() * 1000) - (now() - started)), end)
    }

    private fun finish() {
        if (over) return
        over = true
        cancel(end)
        takeAway()
        waiting.forEach { it.run() }
        waiting.clear()
    }
}
