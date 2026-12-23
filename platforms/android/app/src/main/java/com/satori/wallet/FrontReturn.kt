package com.satori.wallet

import android.os.Build

/**
 * A return is taken on Android's word of the front or on the window's focus, whichever comes first, and while
 * Android's last word is the loss, the focus tells the next loss too, because Android tells the front only when
 * it differs from what it told last (ActivityThread.reportTopResumedActivityChanged): after a return it never
 * told of, it does not tell the next loss either.
 */
class FrontReturn(private val sdk: Int) {
    // What Android said last of the front.
    private var saidTop = false

    // A return is owed from the start and after every leave(), and the first of the two words takes it.
    private var owed = true

    /** leave(): the front was lost, or lent to a prompt. */
    fun left() {
        owed = true
    }

    /** Android's word of the front: true to come back. */
    fun top(isTop: Boolean): Boolean {
        saidTop = isTop
        return isTop && take()
    }

    /** The window's focus: true to come back. */
    fun focusReturns(hasFocus: Boolean): Boolean = hasFocus && sdk >= Build.VERSION_CODES.Q && take()

    /** The window's focus: true to leave. */
    fun focusLeaves(hasFocus: Boolean): Boolean = !hasFocus && !saidTop && !owed

    private fun take(): Boolean = owed.also { owed = false }
}
