package com.satori.wallet.launch

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which activities open on the launch animation: a start of the app, never a return to a kept one. */
class LaunchOnceTest {
    @Test
    fun aFreshStartHasItEveryTimeInTheSameProcessToo() {
        val once = LaunchOnce()
        assertTrue(once.wanted(fromSavedState = false))
        assertTrue(once.wanted(fromSavedState = false))
    }

    @Test
    fun anAppAndroidEndedAndBringsBackHasIt() {
        assertTrue(LaunchOnce().wanted(fromSavedState = true))
    }

    @Test
    fun anActivityMadeAnewInARunningAppHasNone() {
        val once = LaunchOnce()
        once.wanted(fromSavedState = false)
        assertFalse(once.wanted(fromSavedState = true))
        assertFalse(once.wanted(fromSavedState = true))
    }
}
