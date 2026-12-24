package com.satori.wallet

import android.security.keystore.KeyPermanentlyInvalidatedException
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.GeneralSecurityException
import java.security.InvalidKeyException
import java.security.Key
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.KeyStoreException
import java.security.KeyStoreSpi
import java.security.ProviderException
import java.security.PublicKey
import java.security.UnrecoverableKeyException
import java.security.cert.Certificate
import java.util.Collections
import javax.crypto.IllegalBlockSizeException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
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
    fun keepingTheWalletsNamedForgetsTheOtherWalletsAndNeverTheApps() {
        val v = vault()
        for (slot in listOf("app", "wallet:7", "wallet:8", "wallet:9")) v.save(slot, "pw of $slot")
        v.keepWallets(listOf("wallet:8", "wallet:not-saved"))
        assertEquals(listOf("app", "wallet:8"), listOf("app", "wallet:7", "wallet:8", "wallet:9").filter(v::has))
        v.keepWallets(emptyList())
        assertEquals(listOf("app"), listOf("app", "wallet:8").filter(v::has))
        assertEquals("pw of app", read(v, "app"))
    }

    @Test
    fun thePasswordIsNotInTheFile() {
        val v = vault()
        v.save("app", "a-very-recognisable-password")
        val bytes = v.blob("app")!!
        assertFalse(String(bytes, Charsets.ISO_8859_1).contains("recognisable"))
    }

    /** The phone's key store as [BiometricKey] meets it: the pair it holds, whether it answers, and its pair maker. */
    private class Phone {
        var pair: KeyPair? = null
        var answers = true
        /** What it throws in place of giving the private half. */
        var refusal: Exception? = null
        var made = 0

        val make: () -> Unit = {
            made++
            refusal = null
            pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
        }

        val store: () -> KeyStore = {
            val spi = object : KeyStoreSpi() {
                override fun engineGetKey(alias: String, password: CharArray?): Key? =
                    if (!answers) null else refusal?.let { throw it } ?: pair?.private
                override fun engineContainsAlias(alias: String) = answers && pair != null
                override fun engineGetCertificate(alias: String) = pair?.takeIf { answers }?.let { cert(it.public) }
                override fun engineDeleteEntry(alias: String) {
                    if (answers) pair = null
                }
                override fun engineIsKeyEntry(alias: String) = engineContainsAlias(alias)
                override fun engineLoad(stream: InputStream?, password: CharArray?) = Unit
                override fun engineGetCertificateChain(alias: String) = null
                override fun engineGetCreationDate(alias: String) = null
                override fun engineSetKeyEntry(alias: String, key: Key, password: CharArray?, chain: Array<out Certificate>?) = unused()
                override fun engineSetKeyEntry(alias: String, key: ByteArray, chain: Array<out Certificate>?) = unused()
                override fun engineSetCertificateEntry(alias: String, cert: Certificate) = unused()
                override fun engineAliases() = Collections.emptyEnumeration<String>()
                override fun engineSize() = 0
                override fun engineIsCertificateEntry(alias: String) = false
                override fun engineGetCertificateAlias(cert: Certificate) = null
                override fun engineStore(stream: OutputStream?, password: CharArray?) = unused()
                private fun unused(): Unit = throw AssertionError("not used")
            }
            object : KeyStore(spi, null, "test") {}.apply { load(null) }
        }

        private fun cert(key: PublicKey) = object : Certificate("X.509") {
            override fun getPublicKey() = key
            override fun getEncoded() = ByteArray(0)
            override fun verify(by: PublicKey) = Unit
            override fun verify(by: PublicKey, provider: String) = Unit
            override fun toString() = "test"
        }
    }

    private val phone = Phone()

    /** As the plugin has it. */
    private fun onPhone() = BlobFiles(folder()).let { saved -> BiometricVault(saved) { slot -> BiometricKey.publicKey(saved, slot, phone.store, phone.make) } }

    /** A read as the plugin makes it, the prompt accepted: the password, or the word the page is told. */
    private fun ask(name: String): String? {
        var said: String? = null
        val no = { why: String -> said = why }
        val v = onPhone()
        val blob = v.blob(name)!!
        val cipher = BiometricAnswers.read(no) { BiometricKey.unwrapCipher(phone.store) } ?: return said
        return BiometricAnswers.read(no) { v.open(name, blob, cipher) } ?: said
    }

    @Test
    fun aKeyStoreThatDoesNotAnswerDeletesNothing() {
        onPhone().save("app", "pw")
        phone.answers = false
        assertEquals("failed", ask("app"))
        phone.answers = true
        for (e in listOf(UnrecoverableKeyException("Failed to obtain information about key"), ProviderException("busy"))) {
            phone.refusal = e
            assertEquals("failed", ask("app"))
        }
        phone.refusal = null
        assertEquals("pw", ask("app"))
    }

    @Test
    fun aPairAndroidSaysIsInvalidatedIsGone() {
        onPhone().save("app", "pw")
        phone.refusal = KeyPermanentlyInvalidatedException()
        assertEquals("gone", ask("app"))
    }

    @Test
    fun aSavedPasswordThePairCanNeverOpenIsGone() {
        onPhone().save("app", "pw")
        val kept = onPhone().blob("app")!!
        val entry = folder().listFiles()!!.single()
        entry.writeBytes(kept.copyOf().also { it[it.size - 1] = (it[it.size - 1] + 1).toByte() })
        assertEquals("gone", ask("app"))
        entry.writeBytes(kept.copyOf(40))
        assertEquals("gone", ask("app"))
        entry.writeBytes(kept)
        assertEquals("pw", ask("app"))
        phone.make()
        assertEquals("gone", ask("app"))
    }

    @Test
    fun anyOtherFailureOfAReadIsFailed() {
        // IllegalBlockSizeException is what Android's key store answers for any trouble of its own.
        val failures = listOf(
            IllegalBlockSizeException(), KeyStoreException(), InvalidKeyException(), GeneralSecurityException(),
            IllegalStateException("no biometric key"), ProviderException(), RuntimeException(),
        )
        for (e in failures) {
            var said: String? = null
            assertNull(BiometricAnswers.read<String>({ said = it }) { throw e })
            assertEquals(e.toString(), "failed", said)
        }
    }

    @Test
    fun aKeyStoreThatDoesNotAnswerMakesNoPairOverASavedPassword() {
        onPhone().save("app", "pw")
        phone.answers = false
        assertThrows(Exception::class.java) { onPhone().save("wallet:7", "two") }
        assertEquals(1, phone.made)
        assertFalse(onPhone().has("wallet:7"))
        phone.answers = true
        assertEquals("pw", ask("app"))
    }

    @Test
    fun aPairThatCannotBeHadIsMadeAnewForTheOnlySlotThatIsSaved() {
        onPhone().save("app", "old")
        // Deleted by Android, as 12 and up does when the screen lock is removed: no pair is given.
        phone.pair = null
        assertEquals("failed", ask("app"))
        onPhone().save("app", "new")
        assertEquals("new", ask("app"))
        // Held and not handed out.
        phone.refusal = UnrecoverableKeyException("Failed to obtain information about key")
        onPhone().save("app", "newer")
        assertEquals("newer", ask("app"))
        assertEquals(3, phone.made)
    }

    @Test
    fun aPairThatCannotBeHadIsNotMadeWhereAnotherSlotIsSaved() {
        onPhone().save("app", "one")
        onPhone().save("wallet:7", "two")
        fun kept() = listOf("app", "wallet:7").map { onPhone().blob(it)!!.toList() }
        val before = kept()
        fun neitherSlotMakesAPair() {
            assertThrows(Exception::class.java) { onPhone().save("app", "new") }
            assertThrows(Exception::class.java) { onPhone().save("wallet:7", "new") }
            assertEquals(1, phone.made)
            assertEquals(before, kept())
        }
        phone.answers = false
        neitherSlotMakesAPair()
        phone.answers = true
        phone.refusal = UnrecoverableKeyException("Failed to obtain information about key")
        neitherSlotMakesAPair()
        phone.refusal = null
        assertEquals("one", ask("app"))
        assertEquals("two", ask("wallet:7"))
        phone.pair = null
        neitherSlotMakesAPair()
    }

    @Test
    fun aPairThatIsGoneComesBackOnceAWalletThatLeftHasNoPasswordSaved() {
        onPhone().save("app", "one")
        onPhone().save("wallet:7", "two")
        onPhone().keepWallets(emptyList())
        // Deleted by Android with the screen lock: no pair is given until a password is typed again.
        phone.pair = null
        assertEquals("failed", ask("app"))
        onPhone().save("app", "one")
        assertEquals("one", ask("app"))
        assertEquals(2, phone.made)
    }

    @Test
    fun aFolderThatCannotBeListedMayHoldASavedPassword() {
        folder().writeText("no folder to list")
        assertThrows(Exception::class.java) { onPhone().save("app", "pw") }
        assertEquals(0, phone.made)
    }

    @Test
    fun thePairIsMadeOnceAndAnewOnceNothingIsSaved() {
        onPhone().save("app", "one")
        onPhone().save("wallet:7", "two")
        assertEquals(1, phone.made)
        assertEquals("one", ask("app"))
        onPhone().removeAll()
        phone.pair = null
        onPhone().save("app", "three")
        assertEquals(2, phone.made)
        assertEquals("three", ask("app"))
    }

    @Test
    fun anInvalidatedPairIsMadeAnewAndWhatItWrappedIsDeleted() {
        onPhone().save("app", "one")
        onPhone().save("wallet:7", "two")
        phone.refusal = KeyPermanentlyInvalidatedException()
        onPhone().save("app", "three")
        assertEquals(2, phone.made)
        assertFalse(onPhone().has("wallet:7"))
        assertTrue(onPhone().has("app"))
        assertEquals("three", ask("app"))
    }
}
