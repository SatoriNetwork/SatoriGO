package com.satori.wallet

import android.os.Build

/**
 * Whether the app's window is to be secure (FLAG_SECURE: no screenshot, no screen recording, and no
 * picture of it in Recents). Three ask for the one flag, so it has one rule.
 */
object SecureWindow {
    /**
     * [secretOnScreen]: a recovery phrase, a private key or the recovery code is shown or being typed.
     * [secretOnPage]: the Satori page in view says it shows one.
     * A [paused] app is secure before Android 13, which has no other way to keep it out of Recents.
     */
    @JvmStatic
    fun wanted(secretOnScreen: Boolean, secretOnPage: Boolean, paused: Boolean, sdk: Int): Boolean =
        secretOnScreen || secretOnPage || (paused && sdk < Build.VERSION_CODES.TIRAMISU)
}
