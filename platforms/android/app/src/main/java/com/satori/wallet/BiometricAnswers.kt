package com.satori.wallet

import android.security.keystore.KeyPermanentlyInvalidatedException
import androidx.biometric.BiometricPrompt
import javax.crypto.BadPaddingException

/**
 * What the web side is told (src/platform/native.ts), in its words: [kind] for `biometry`, [outcome]
 * for a read that gave no password. Plain functions, so the JVM can test them.
 */
object BiometricAnswers {
    /**
     * Which biometric the phone has. Android does not say which one is enrolled, only that one is;
     * a phone with a single kind of sensor is named for it, any other is just "biometrics".
     */
    fun kind(fingerprint: Boolean, face: Boolean, iris: Boolean): String = when {
        fingerprint && !face && !iris -> "fingerprint"
        face && !fingerprint && !iris -> "face"
        else -> "biometrics"
    }

    /**
     * Why a prompt gave no password (a BiometricPrompt error code): "cancelled" when the user
     * closed it, "gone" when the phone has nothing left to check against (no finger or face
     * enrolled, no screen lock), "failed" for the rest (too many tries, sensor busy). The same three
     * words the iPhone answers with; only "gone" makes the web side drop the saved password.
     */
    fun outcome(errorCode: Int): String = when (errorCode) {
        BiometricPrompt.ERROR_CANCELED,
        BiometricPrompt.ERROR_USER_CANCELED,
        BiometricPrompt.ERROR_NEGATIVE_BUTTON -> "cancelled"
        BiometricPrompt.ERROR_NO_BIOMETRICS,
        BiometricPrompt.ERROR_HW_NOT_PRESENT,
        BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL -> "gone"
        else -> "failed"
    }

    /**
     * What the phone's own lock answered for a wallet that has no password (`phoneLock`). "none" only
     * on a phone with no lock at all: there is nothing to ask, and the wallet opens as it did in
     * Magic. On a phone that has one, no error reads as "none": "cancelled" when the person closed
     * the prompt, "failed" for the rest, and the wallet stays shut until it is asked again.
     */
    fun phoneLock(hasLock: Boolean, errorCode: Int): String = when {
        !hasLock -> "none"
        outcome(errorCode) == "cancelled" -> "cancelled"
        else -> "failed"
    }

    /**
     * One [step] of reading a saved password, or null once [no] is told why it could not be done: "gone" only
     * for what can never work again, which is a pair Android says is permanently invalidated, and saved bytes
     * the pair does not fit (BadPaddingException, a GCM tag that does not match among them). Every other
     * failure is "failed", and the next try can work: Android's key store answers IllegalBlockSizeException
     * for any trouble of its own.
     */
    fun <T : Any> read(no: (String) -> Unit, step: () -> T): T? = try {
        step()
    } catch (e: Exception) {
        no(if (e is KeyPermanentlyInvalidatedException || e is BadPaddingException) "gone" else "failed")
        null
    }

    /**
     * Shows a prompt, or calls [unshown] where none can be shown: BiometricPrompt drops a request made
     * once the activity has saved its state and calls nothing back, and asking can throw. The page waits
     * on every prompt to answer, so each is shown through here.
     */
    fun ask(stateSaved: Boolean, unshown: () -> Unit, show: () -> Unit) {
        if (stateSaved) return unshown()
        try {
            show()
        } catch (e: Exception) {
            unshown()
        }
    }
}
