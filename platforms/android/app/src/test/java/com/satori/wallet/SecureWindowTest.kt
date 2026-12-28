package com.satori.wallet

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Two ask for the one flag, a secret of the app's screens and Recents before Android 13: neither undoes the other. */
class SecureWindowTest {
    private fun wanted(secret: Boolean, paused: Boolean, sdk: Int) = SecureWindow.wanted(secret, paused, sdk)

    @Test
    fun aSecretOnTheScreenIsSecureOnEveryVersionPausedOrNot() {
        for (sdk in listOf(26, 29, 32, 33, 36)) {
            assertTrue(wanted(true, false, sdk))
            assertTrue(wanted(true, true, sdk))
        }
    }

    // Before Android 13 this is all that keeps the app's picture out of Recents.
    @Test
    fun aPausedAppIsSecureBeforeAndroid13WithNoSecretToo() {
        for (sdk in listOf(26, 29, 32)) assertTrue(wanted(false, true, sdk))
    }

    // Screenshots of the open wallet stay possible, and from 13 on Recents is told by another call.
    @Test
    fun otherwiseTheWindowIsAsUsual() {
        for (sdk in listOf(26, 29, 32, 33, 36)) assertFalse(wanted(false, false, sdk))
        for (sdk in listOf(33, 36)) assertFalse(wanted(false, true, sdk))
    }
}
