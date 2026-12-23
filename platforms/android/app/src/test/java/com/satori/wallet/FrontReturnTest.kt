package com.satori.wallet

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A return is told by Android's word of the front or, when that does not come, by the window's focus: once. */
class FrontReturnTest {
    private val front = FrontReturn(34)
    private fun comesOnFocus() = front.focusReturns(true)
    private fun leavesOnFocus() = front.focusLeaves(false)

    // Android's word of the loss, on which MainActivity leaves: to a permission prompt too.
    private fun lostAsAndroidTells() {
        front.top(false)
        front.left()
    }

    // The fault: back from another app, or from a permission prompt, the focus came and the word of the front
    // did not. The cover stayed on, or Recents later showed the open wallet.
    @Test
    fun backOnTheFocusAloneIsAReturnAndTheNextFocusLostLeaves() {
        assertTrue(front.top(true))
        lostAsAndroidTells()
        assertTrue(comesOnFocus())
        assertTrue(leavesOnFocus())
    }

    // The prompt that took the front takes the focus too: a second leave() would put the cover on behind it.
    @Test
    fun focusLostAfterTheFrontWasLostDoesNotLeaveASecondTime() {
        assertTrue(front.top(true))
        lostAsAndroidTells()
        assertFalse(leavesOnFocus())
    }

    // The very first return, by whichever word comes first, is one return.
    @Test
    fun theFrontToldAfterTheFocusIsNoSecondReturn() {
        assertTrue(comesOnFocus())
        assertFalse(front.top(true))
    }

    // A fingerprint prompt or the notification shade closed: the page is not told a second time.
    @Test
    fun theFrontToldFirstLeavesTheFocusNothingToDo() {
        assertTrue(front.top(true))
        assertFalse(comesOnFocus())
    }

    // Lent to a prompt that is read behind, the app stays in front, and its page still wants the next return.
    @Test
    fun aReturnTakenOnTheFocusDoesNotSilenceTheNextOne() {
        assertTrue(comesOnFocus())
        front.left()
        assertTrue(front.top(true))
    }

    // Nothing was told of that return, so nothing will be told of the loss: Recents must find the cover on.
    @Test
    fun focusLostAfterAReturnTakenOnTheFocusLeaves() {
        assertTrue(comesOnFocus())
        assertFalse(front.focusLeaves(true))
        assertTrue(leavesOnFocus())
    }

    @Test
    fun focusLostInAnOrdinaryStayDoesNot() {
        assertFalse(leavesOnFocus())
        assertTrue(front.top(true))
        assertFalse(leavesOnFocus())
    }

    @Test
    fun leavingAndComingBackByTheFocusAloneGivesAReturnEachTime() {
        repeat(2) {
            assertTrue(comesOnFocus())
            assertTrue(leavesOnFocus())
            front.left()
        }
    }

    @Test
    fun androidsWordEitherWayPutsBackTheOrdinaryRule() {
        for (isTop in listOf(true, false)) {
            assertTrue(comesOnFocus())
            front.top(isTop)
            if (!isTop) front.left()
            assertFalse(leavesOnFocus())
            front.left()
        }
    }

    // Recents, a system prompt, the other half of a split screen: the focus is theirs, the cover stays.
    @Test
    fun focusElsewhereNeverBringsItBack() {
        assertFalse(front.focusReturns(false))
    }

    @Test
    fun beforeAndroid10TheFocusSaysNothing() {
        for (sdk in listOf(26, 28)) {
            val old = FrontReturn(sdk)
            assertFalse(old.focusReturns(true))
            assertFalse(old.focusLeaves(false))
        }
        assertTrue(FrontReturn(29).focusReturns(true))
    }
}
