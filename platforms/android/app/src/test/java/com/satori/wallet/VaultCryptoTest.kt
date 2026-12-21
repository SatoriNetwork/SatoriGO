package com.satori.wallet

import java.security.GeneralSecurityException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.fail
import org.junit.Test

class VaultCryptoTest {
    private fun newKey(): SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val key = newKey()
    private val crypto = VaultCrypto { key }

    private fun assertRejected(block: () -> Unit) {
        try {
            block()
            fail("expected the vault entry not to open")
        } catch (_: GeneralSecurityException) {
        }
    }

    @Test
    fun anEntryOpensToWhatWasSealed() {
        val plain = "{\"vault\":\"ciphertext\"} \u20ac".toByteArray()
        assertArrayEquals(plain, crypto.open("vault", crypto.seal("vault", plain)))
    }

    @Test
    fun anEmptyValueIsStillAnEntry() {
        assertEquals(0, crypto.open("empty", crypto.seal("empty", ByteArray(0))).size)
    }

    @Test
    fun everySealingGetsItsOwnNonce() {
        val a = crypto.seal("vault", "same".toByteArray())
        val b = crypto.seal("vault", "same".toByteArray())
        assertFalse(a.contentEquals(b))
    }

    @Test
    fun theTextIsNotInTheSealedBytes() {
        val sealed = String(crypto.seal("vault", "recoveryphrase".toByteArray()), Charsets.ISO_8859_1)
        assertFalse(sealed.contains("recoveryphrase"))
    }

    @Test
    fun anEntryCopiedOverAnotherNameDoesNotOpen() {
        val sealed = crypto.seal("vault.a", "x".toByteArray())
        assertRejected { crypto.open("vault.b", sealed) }
    }

    @Test
    fun aChangedByteDoesNotOpen() {
        val sealed = crypto.seal("vault", "x".toByteArray())
        sealed[sealed.size - 1] = (sealed[sealed.size - 1].toInt() xor 1).toByte()
        assertRejected { crypto.open("vault", sealed) }
    }

    @Test
    fun anotherKeyDoesNotOpen() {
        val sealed = crypto.seal("vault", "x".toByteArray())
        assertRejected { VaultCrypto { newKey() }.open("vault", sealed) }
    }

    @Test
    fun aTruncatedFileDoesNotOpen() {
        assertRejected { crypto.open("vault", ByteArray(5)) }
    }
}
