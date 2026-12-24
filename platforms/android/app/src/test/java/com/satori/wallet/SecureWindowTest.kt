package com.satori.wallet

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Three ask for the one flag, a secret of the app's own screens, one of the Satori page's and Recents before Android 13: none undoes another. */
class SecureWindowTest {
    private fun wanted(secret: Boolean, paused: Boolean, sdk: Int, onPage: Boolean = false) =
        SecureWindow.wanted(secret, onPage, paused, sdk)

    @Test
    fun aSecretOnTheScreenIsSecureOnEveryVersionPausedOrNot() {
        for (sdk in listOf(26, 29, 32, 33, 36)) {
            assertTrue(wanted(true, false, sdk))
            assertTrue(wanted(true, true, sdk))
        }
    }

    @Test
    fun aSecretOfTheSatoriPagesIsSecureWithNoneOfTheAppsOwnAndBesideOne() {
        for (sdk in listOf(26, 29, 32, 33, 36)) {
            assertTrue(wanted(false, false, sdk, onPage = true))
            assertTrue(wanted(true, false, sdk, onPage = true))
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
