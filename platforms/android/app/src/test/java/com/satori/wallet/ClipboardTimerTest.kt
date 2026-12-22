package com.satori.wallet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ClipboardTimerTest {
    private class Fake : ClipboardTimer.Clipboard {
        var held: String? = null
        var clears = 0
        /** Another app is in front: Android shows ours nothing, and still lets it write. */
        var hidden = false
        override fun text() = held.takeUnless { hidden }
        override fun clear() {
            held = null
            clears++
        }
    }

    private var time = 0L
    private val clipboard = Fake()
    private val queued = mutableListOf<Pair<Long, () -> Unit>>()
    private val timer = ClipboardTimer(clipboard, { delay, run -> queued += (time + delay) to run }, { time })

    private fun advance(ms: Long) {
        time += ms
        queued.filter { it.first <= time }.also { queued.removeAll(it) }.forEach { it.second() }
    }

    @Test
    fun aSecretIsTakenBackWhenItsTimeIsUp() {
        clipboard.held = "twelve words"
        timer.copied("twelve words", 30.0)
        advance(29_999)
        assertEquals("twelve words", clipboard.held)
        advance(1)
        assertNull(clipboard.held)
    }

    @Test
    fun aCopyWithNoTimeIsLeftAlone() {
        clipboard.held = "an address"
        timer.copied("an address", 0.0)
        assertEquals(0, queued.size)
        advance(3_600_000)
        assertEquals("an address", clipboard.held)
    }

    @Test
    fun whatTheUserCopiedInTheMeantimeIsKept() {
        clipboard.held = "twelve words"
        timer.copied("twelve words", 30.0)
        clipboard.held = "something else"
        advance(30_000)
        assertEquals("something else", clipboard.held)
        assertEquals(0, clipboard.clears)
    }

    @Test
    fun aSecondCopyRestartsTheClock() {
        clipboard.held = "one"
        timer.copied("one", 30.0)
        advance(20_000)
        clipboard.held = "two"
        timer.copied("two", 30.0)
        advance(10_000)
        assertEquals("two", clipboard.held)
        advance(20_000)
        assertNull(clipboard.held)
    }

    @Test
    fun aCopyThatCannotBeReadWhenItsTimeIsUpIsClearedAllTheSame() {
        clipboard.held = "twelve words"
        timer.copied("twelve words", 30.0)
        clipboard.hidden = true // pasting it in another app, and still there
        advance(30_000)
        assertNull(clipboard.held)
    }

    @Test
    fun clearedUnreadItIsDoneWith() {
        clipboard.held = "twelve words"
        timer.copied("twelve words", 30.0)
        clipboard.hidden = true
        advance(30_000)
        clipboard.hidden = false
        clipboard.held = "something else"
        timer.runIfDue()
        assertEquals("something else", clipboard.held)
        assertEquals(1, clipboard.clears)
    }

    @Test
    fun aTimerThatAndroidHeldBackIsCaughtUpWithOnReturn() {
        clipboard.held = "key"
        timer.copied("key", 30.0)
        queued.clear() // the phone slept, or the app was frozen: it has not run
        time += 600_000
        timer.runIfDue()
        assertNull(clipboard.held)
    }

    @Test
    fun backBeforeItsTimeIsUpTheCopyIsStillThere() {
        clipboard.held = "twelve words"
        timer.copied("twelve words", 30.0)
        time += 29_999
        timer.runIfDue() // the app is in front again, about to be read from
        assertEquals("twelve words", clipboard.held)
    }

    @Test
    fun theTimersOwnRunTakesItBackWhateverTheClockReads() {
        clipboard.held = "twelve words"
        timer.copied("twelve words", 30.0)
        time += 29_000 // the phone's clock set back a second while the timer waited
        queued.removeAt(0).second()
        assertNull(clipboard.held)
    }

    @Test
    fun clearingNowTakesTheCopyBackBeforeItsTime() {
        clipboard.held = "key"
        timer.copied("key", 30.0)
        timer.clearNow()
        assertNull(clipboard.held)
        advance(30_000)
        assertEquals(1, clipboard.clears)
    }

    @Test
    fun clearingNowLeavesWhatWasCopiedSince() {
        timer.copied("twelve words", 30.0)
        clipboard.held = "something copied in another app"
        timer.clearNow()
        assertEquals("something copied in another app", clipboard.held)
    }

    @Test
    fun clearingNowAfterTheTimerHasIsNothingToDo() {
        clipboard.held = "twelve words"
        timer.copied("twelve words", 30.0)
        advance(30_000)
        clipboard.held = "an address"
        timer.clearNow()
        assertEquals("an address", clipboard.held)
    }
}
