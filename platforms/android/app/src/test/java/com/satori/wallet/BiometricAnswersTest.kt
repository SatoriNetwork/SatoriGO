package com.satori.wallet

import androidx.biometric.BiometricPrompt
import org.junit.Assert.assertEquals
import org.junit.Test

class BiometricAnswersTest {
    @Test
    fun aPhoneWithOneKindOfSensorIsNamedForIt() {
        assertEquals("fingerprint", BiometricAnswers.kind(fingerprint = true, face = false, iris = false))
        assertEquals("face", BiometricAnswers.kind(fingerprint = false, face = true, iris = false))
    }

    @Test
    fun anyOtherPhoneIsJustBiometrics() {
        assertEquals("biometrics", BiometricAnswers.kind(fingerprint = true, face = true, iris = false))
        assertEquals("biometrics", BiometricAnswers.kind(fingerprint = false, face = false, iris = true))
        assertEquals("biometrics", BiometricAnswers.kind(fingerprint = false, face = false, iris = false))
    }

    @Test
    fun closingThePromptIsCancelled() {
        for (code in listOf(BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_NEGATIVE_BUTTON, BiometricPrompt.ERROR_CANCELED)) {
            assertEquals("cancelled", BiometricAnswers.outcome(code))
        }
    }

    @Test
    fun nothingLeftToCheckAgainstIsGone() {
        for (code in listOf(BiometricPrompt.ERROR_NO_BIOMETRICS, BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL, BiometricPrompt.ERROR_HW_NOT_PRESENT)) {
            assertEquals("gone", BiometricAnswers.outcome(code))
        }
    }

    @Test
    fun aLockoutOrABusySensorIsFailedAndKeepsThePassword() {
        for (code in listOf(BiometricPrompt.ERROR_LOCKOUT, BiometricPrompt.ERROR_LOCKOUT_PERMANENT, BiometricPrompt.ERROR_HW_UNAVAILABLE, BiometricPrompt.ERROR_TIMEOUT, 999)) {
            assertEquals("failed", BiometricAnswers.outcome(code))
        }
    }

    @Test
    fun aPhoneWithNoLockHasNothingToAsk() {
        for (code in listOf(BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL, BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_LOCKOUT)) {
            assertEquals("none", BiometricAnswers.phoneLock(hasLock = false, errorCode = code))
        }
    }

    @Test
    fun aPhoneWithALockNeverAnswersNoneWhateverThePromptSaid() {
        val codes = listOf(
            BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL, BiometricPrompt.ERROR_NO_BIOMETRICS, BiometricPrompt.ERROR_HW_NOT_PRESENT,
            BiometricPrompt.ERROR_HW_UNAVAILABLE, BiometricPrompt.ERROR_LOCKOUT, BiometricPrompt.ERROR_LOCKOUT_PERMANENT,
            BiometricPrompt.ERROR_TIMEOUT, BiometricPrompt.ERROR_VENDOR, 999,
        )
        for (code in codes) assertEquals("failed", BiometricAnswers.phoneLock(hasLock = true, errorCode = code))
    }

    @Test
    fun aPromptThatCannotBeShownIsStillAnswered() {
        val said = mutableListOf<String>()
        val unshown = { said.add("unshown"); Unit }
        BiometricAnswers.ask(stateSaved = true, unshown = unshown) { said.add("shown") }
        BiometricAnswers.ask(stateSaved = false, unshown = unshown) { throw IllegalStateException("no prompt") }
        BiometricAnswers.ask(stateSaved = false, unshown = unshown) { said.add("shown") }
        assertEquals(listOf("unshown", "unshown", "shown"), said)
    }

    @Test
    fun closingThePhoneLockPromptIsCancelled() {
        for (code in listOf(BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_NEGATIVE_BUTTON, BiometricPrompt.ERROR_CANCELED)) {
            assertEquals("cancelled", BiometricAnswers.phoneLock(hasLock = true, errorCode = code))
        }
    }
}
