package com.satori.wallet

import java.io.File
import java.security.GeneralSecurityException
import java.security.KeyPair
import java.security.KeyPairGenerator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class BiometricVaultTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private fun newPair(): KeyPair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
    private val pair = newPair()

    private fun folder() = File(tmp.root, "biometric")
    private fun vault(with: KeyPair = pair) = BiometricVault(BlobFiles(folder())) { with.public }

    /** What the prompt hands back after it approves: the cipher from the private half. */
    private fun read(v: BiometricVault, name: String, with: KeyPair = pair): String? {
        val blob = v.blob(name) ?: return null
        return v.open(name, blob, BiometricVault.unwrapCipher(with.private))
    }

    private fun assertRejected(block: () -> Unit) {
        try {
            block()
            fail("expected the saved password not to open")
        } catch (_: GeneralSecurityException) {
        }
    }

    @Test
    fun aSavedPasswordOpensWithThePrivateHalf() {
        val v = vault()
        v.save("app", "correct horse \u20ac")
        assertEquals("correct horse \u20ac", read(v, "app"))
    }

    @Test
    fun aPasswordTooLongForRsaAloneIsKept() {
        val long = "p".repeat(5000)
        val v = vault()
        v.save("app", long)
        assertEquals(long, read(v, "app"))
    }

    @Test
    fun nothingSavedAnswersNullAndNotSaved() {
        val v = vault()
        assertFalse(v.has("app"))
        assertNull(v.blob("app"))
    }

    @Test
    fun savingAgainReplacesThePassword() {
        val v = vault()
        v.save("app", "old")
        v.save("app", "new")
        assertEquals("new", read(v, "app"))
    }

    @Test
    fun eachSlotKeepsItsOwnPassword() {
        val v = vault()
        v.save("app", "one")
        v.save("wallet:7", "two")
        assertEquals("one", read(v, "app"))
        assertEquals("two", read(v, "wallet:7"))
    }

    @Test
    fun aPrivateHalfOfAnotherPairCannotOpenIt() {
        val v = vault()
        v.save("app", "pw")
        assertRejected { read(v, "app", with = newPair()) }
    }

    @Test
    fun anEntryCopiedOverAnotherSlotDoesNotOpen() {
        val v = vault()
        v.save("app", "pw")
        val blob = v.blob("app")!!
        assertRejected { v.open("wallet:1", blob, BiometricVault.unwrapCipher(pair.private)) }
    }

    @Test
    fun aChangedByteDoesNotOpen() {
        val v = vault()
        v.save("app", "pw")
        val blob = v.blob("app")!!
        blob[blob.size - 1] = (blob[blob.size - 1] + 1).toByte()
        assertRejected { v.open("app", blob, BiometricVault.unwrapCipher(pair.private)) }
    }

    @Test
    fun aTruncatedEntryDoesNotOpen() {
        val v = vault()
        v.save("app", "pw")
        val blob = v.blob("app")!!
        assertRejected { v.open("app", blob.copyOf(1), BiometricVault.unwrapCipher(pair.private)) }
        assertRejected { v.open("app", blob.copyOf(40), BiometricVault.unwrapCipher(pair.private)) }
    }

    @Test
    fun removeAllForgetsEverySlot() {
        val v = vault()
        v.save("app", "one")
        v.save("wallet:7", "two")
        v.removeAll()
        assertFalse(v.has("app"))
        assertFalse(v.has("wallet:7"))
        v.removeAll()
    }

    @Test
    fun thePasswordIsNotInTheFile() {
        val v = vault()
        v.save("app", "a-very-recognisable-password")
        val bytes = v.blob("app")!!
        assertFalse(String(bytes, Charsets.ISO_8859_1).contains("recognisable"))
    }
}
