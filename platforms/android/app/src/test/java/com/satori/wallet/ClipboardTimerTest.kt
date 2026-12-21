package com.satori.wallet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ClipboardTimerTest {
    private class Fake : ClipboardTimer.Clipboard {
        var held: String? = null
        var clears = 0
        override fun text() = held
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
    fun aDeadlineMissedInTheBackgroundIsCaughtOnReturn() {
        clipboard.held = "key"
        timer.copied("key", 30.0)
        queued.clear() // the app was not running when it came due
        time += 600_000
        timer.runIfDue()
        assertNull(clipboard.held)
    }

    @Test
    fun clearingNowBlanksItWhateverItHolds() {
        clipboard.held = "key"
        timer.copied("key", 30.0)
        timer.clearNow()
        assertNull(clipboard.held)
        advance(30_000)
        assertEquals(1, clipboard.clears)
    }
}
