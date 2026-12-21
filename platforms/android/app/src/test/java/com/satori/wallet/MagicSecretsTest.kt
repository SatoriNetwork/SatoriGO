package com.satori.wallet

import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStoreException
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MagicSecretsTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val prefs by lazy { File(tmp.root, "shared_prefs") }
    private val fixture by lazy { MagicFixture(prefs) }
    private val noKeystore: (ByteArray) -> SecretKey = { fail("the Keystore must not be touched"); throw IllegalStateException() }

    private val words = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
    // Long enough that its Base64 breaks over several lines, and not only ASCII.
    private val longNames = """{"$words":"Wallet 1 ${"é".repeat(40)}"}"""
    private val secrets = mapOf(
        "mnemonics" to """["$words"]""",
        "wifs" to """["L1aW4aubDFB7yfras2S1mN3bqg9nwySY8nkoLmJebSLD5BWv3ENZ"]""",
        "walletNames" to longNames,
        "daily.evmPrivateKey" to "0x" + "ab".repeat(32),
    )

    private fun read(unwrap: (ByteArray) -> SecretKey = fixture.unwrap) = MagicSecrets(prefs, unwrap).read()

    @Test
    fun readsWhatThePluginWroteAndWhatItAskedFor() {
        fixture.write(secrets + ("someOtherKey" to "not asked for"))
        val found = read() as MagicRead.Found
        assertEquals(secrets, found.values)
        assertEquals(emptyList<String>(), found.unreadable)
    }

    @Test
    fun theAlgorithmMarkersOfTheDefaultsChangeNothing() {
        fixture.write(
            secrets,
            mapOf("FlutterSecureSAlgorithmKey" to "RSA_ECB_PKCS1Padding", "FlutterSecureSAlgorithmStorage" to "AES_CBC_PKCS7Padding"),
        )
        assertEquals(secrets, (read() as MagicRead.Found).values)
    }

    @Test
    fun anotherCipherIsSaidToBeUnreadableNotGuessed() {
        fixture.write(secrets, mapOf("FlutterSecureSAlgorithmStorage" to "AES_GCM_NoPadding"))
        assertEquals(MagicRead.Lost, read())
    }

    @Test
    fun noFilesIsNothing() {
        assertEquals(MagicRead.None, read(noKeystore))
    }

    @Test
    fun aStorageWithoutAnyKeyIsNothingAndTheKeystoreIsNotTouched() {
        fixture.write(mapOf("authed" to "true", "clientID" to "x"))
        assertEquals(MagicRead.None, read(noKeystore))
    }

    @Test
    fun aMissingLockKeyFileIsLost() {
        fixture.write(secrets)
        File(prefs, MagicSecrets.KEY_FILE).delete()
        assertEquals(MagicRead.Lost, read())
    }

    @Test
    fun aKeystoreWithoutMagicsKeyIsLost() {
        fixture.write(secrets)
        assertEquals(MagicRead.Lost, read { throw MagicKeyGone() })
    }

    @Test
    fun aKeyThatCannotUnwrapIsLost() {
        fixture.write(secrets)
        val other = MagicFixture(File(tmp.root, "other")).rsa
        assertEquals(MagicRead.Lost, read { MagicFixture.unwrapWith(other, it) })
    }

    @Test
    fun anAesKeyThatOpensNothingIsLost() {
        fixture.write(secrets)
        val wrong = SecretKeySpec(ByteArray(16) { (it + 101).toByte() }, "AES")
        assertEquals(MagicRead.Lost, read { wrong })
    }

    @Test
    fun aValueThatCannotBeOpenedIsNamedAndTheRestStillRead() {
        fixture.write(secrets)
        // One value cut short: not a whole number of AES blocks.
        val file = File(prefs, MagicSecrets.VALUES_FILE)
        val broken = fixture.encrypt(fixture.aes, "x".repeat(40)).trim().dropLast(8)
        val entry = MagicSecrets.ENTRY_PREFIX + "wifs"
        file.writeText(file.readText().replace(Regex("(name=\"$entry\">)[^<]*"), "$1$broken"))
        val found = read() as MagicRead.Found
        assertEquals(listOf("wifs"), found.unreadable)
        assertEquals(secrets - "wifs", found.values)
    }

    @Test
    fun whenNoSecretOpensItIsLost() {
        fixture.write(mapOf("walletNames" to "{}", "mnemonics" to "[]"))
        val file = File(prefs, MagicSecrets.VALUES_FILE)
        val entry = MagicSecrets.ENTRY_PREFIX + "mnemonics"
        file.writeText(file.readText().replace(Regex("(name=\"$entry\">)[^<]*"), "$1AAAA"))
        assertEquals(MagicRead.Lost, read())
    }

    @Test
    fun aFileThatIsNotXmlFailsAndIsNotLost() {
        fixture.write(secrets)
        File(prefs, MagicSecrets.VALUES_FILE).writeText("not xml at all")
        assertTrue(read() is MagicRead.Failed)
    }

    @Test
    fun aKeystoreThatCannotBeUsedFailsAndIsNotLost() {
        fixture.write(secrets)
        assertTrue(read { throw KeyStoreException("no keystore") } is MagicRead.Failed)
        assertTrue(read { throw IOException("disk") } is MagicRead.Failed)
        assertTrue(read { throw IllegalStateException("provider") } is MagicRead.Failed)
    }

    @Test
    fun aGeneralSecurityFailureOfTheUnwrapIsLost() {
        fixture.write(secrets)
        assertEquals(MagicRead.Lost, read { throw GeneralSecurityException("bad padding") })
    }

    @Test
    fun readingChangesNothingOfMagicsFilesWhateverTheAnswer() {
        fixture.write(secrets)
        val before = MagicFixture.snapshot(tmp.root)
        read()
        read { throw MagicKeyGone() }
        read { throw KeyStoreException("x") }
        assertEquals(before, MagicFixture.snapshot(tmp.root))
    }
}
