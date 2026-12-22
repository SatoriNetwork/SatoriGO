package com.satori.wallet

import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStoreException
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.assertEquals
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
        "wifs" to """["L1vFqGDwX5wNQAgg93RXXD7Z7HnZ3G9kj67c9psnSA3eP4dzVFzC"]""",
        "walletNames" to longNames,
        "daily.evmPrivateKey" to "0x" + "ab".repeat(32),
    )

    private fun read(unwrap: (ByteArray) -> SecretKey = fixture.unwrap) = MagicSecrets(prefs, unwrap).read()

    @Test
    fun readsWhatThePluginWroteAndWhatItAskedFor() {
        fixture.write(secrets + ("someOtherKey" to "not asked for"))
        val found = read()
        assertEquals("found", found.status)
        assertEquals(secrets, found.values)
        assertEquals(emptyList<String>(), found.unreadable)
    }

    @Test
    fun theAlgorithmMarkersOfTheDefaultsChangeNothing() {
        fixture.write(
            secrets,
            mapOf("FlutterSecureSAlgorithmKey" to "RSA_ECB_PKCS1Padding", "FlutterSecureSAlgorithmStorage" to "AES_CBC_PKCS7Padding"),
        )
        assertEquals(secrets, read().values)
    }

    @Test
    fun anotherCipherIsSaidToBeUnreadableNotGuessed() {
        fixture.write(secrets, mapOf("FlutterSecureSAlgorithmStorage" to "AES_GCM_NoPadding"))
        assertEquals("lost", read().status)
    }

    @Test
    fun noFilesIsNothing() {
        assertEquals("none", read(noKeystore).status)
    }

    @Test
    fun aStorageWithoutAnyKeyIsNothingAndTheKeystoreIsNotTouched() {
        fixture.write(mapOf("authed" to "true", "clientID" to "x"))
        assertEquals("none", read(noKeystore).status)
    }

    @Test
    fun aMissingLockKeyFileIsLost() {
        fixture.write(secrets)
        File(prefs, MagicSecrets.KEY_FILE).delete()
        assertEquals("lost", read().status)
    }

    @Test
    fun aKeyThatCannotUnwrapIsLost() {
        fixture.write(secrets)
        val other = MagicFixture(File(tmp.root, "other")).rsa
        assertEquals("lost", read { MagicFixture.unwrapWith(other, it) }.status)
    }

    @Test
    fun anAesKeyThatOpensNothingIsLost() {
        fixture.write(secrets)
        val wrong = SecretKeySpec(ByteArray(16) { (it + 101).toByte() }, "AES")
        assertEquals("lost", read { wrong }.status)
    }

    @Test
    fun aValueThatCannotBeOpenedIsNamedAndTheRestStillRead() {
        fixture.write(secrets)
        // One value cut short: not a whole number of AES blocks.
        val file = File(prefs, MagicSecrets.VALUES_FILE)
        val broken = fixture.encrypt(fixture.aes, "x".repeat(40)).trim().dropLast(8)
        val entry = MagicSecrets.ENTRY_PREFIX + "wifs"
        file.writeText(file.readText().replace(Regex("(name=\"$entry\">)[^<]*"), "$1$broken"))
        val found = read()
        assertEquals("found", found.status)
        assertEquals(listOf("wifs"), found.unreadable)
        assertEquals(secrets - "wifs", found.values)
    }

    @Test
    fun whenNoSecretOpensItIsLost() {
        fixture.write(mapOf("walletNames" to "{}", "mnemonics" to "[]"))
        val file = File(prefs, MagicSecrets.VALUES_FILE)
        val entry = MagicSecrets.ENTRY_PREFIX + "mnemonics"
        file.writeText(file.readText().replace(Regex("(name=\"$entry\">)[^<]*"), "$1AAAA"))
        assertEquals("lost", read().status)
    }

    /**
     * Android's SharedPreferences writes by renaming X.xml to X.xml.bak, writing X.xml and deleting the
     * .bak; a .bak found at the next load wins (SharedPreferencesImpl.loadFromDisk). Magic killed in
     * between, by the update itself for one, leaves both.
     */
    @Test
    fun aSaveCutOffIsReadFromTheBackupAsAndroidWouldAndNothingIsTouched() {
        val halfWritten = "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n    <str"
        val wholeButNewer = "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map />\n"
        for (name in listOf(MagicSecrets.VALUES_FILE, MagicSecrets.KEY_FILE)) {
            for (leftBehind in listOf(null, "", halfWritten, wholeButNewer)) {
                prefs.deleteRecursively()
                fixture.write(secrets)
                val file = File(prefs, name)
                check(file.renameTo(File(prefs, "$name.bak")))
                if (leftBehind != null) file.writeText(leftBehind)
                val before = MagicFixture.snapshot(tmp.root)
                val answer = read()
                assertEquals("$name, then ${leftBehind?.length}", "found", answer.status)
                assertEquals(secrets, answer.values)
                assertEquals(before, MagicFixture.snapshot(tmp.root))
            }
        }
    }

    @Test
    fun aFileThatIsNotXmlFailsAndIsNotLost() {
        fixture.write(secrets)
        File(prefs, MagicSecrets.VALUES_FILE).writeText("not xml at all")
        assertEquals("failed", read().status)
    }

    @Test
    fun aKeystoreThatCannotBeUsedFailsAndIsNotLost() {
        fixture.write(secrets)
        assertEquals("failed", read { throw KeyStoreException("no keystore") }.status)
        assertEquals("failed", read { throw IOException("disk") }.status)
        assertEquals("failed", read { throw IllegalStateException("provider") }.status)
    }

    @Test
    fun aKeystoreWithoutMagicsKeyOrAnUnwrapThatFailsIsLost() {
        fixture.write(secrets)
        assertEquals("lost", read { throw GeneralSecurityException("bad padding") }.status)
    }

    @Test
    fun readingChangesNothingOfMagicsFilesWhateverTheAnswer() {
        fixture.write(secrets)
        val before = MagicFixture.snapshot(tmp.root)
        read()
        read { throw GeneralSecurityException("gone") }
        read { throw KeyStoreException("x") }
        assertEquals(before, MagicFixture.snapshot(tmp.root))
    }
}
