package com.satori.wallet

import androidx.biometric.BiometricPrompt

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
}
