package com.satori.wallet

import java.io.File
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
        // Daily's address is not asked for either: it is worked out from the key.
        fixture.write(secrets + ("someOtherKey" to "not asked for") + ("daily.evmAddress" to "0x" + "cd".repeat(20)))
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
        assertEquals("failed", read().status)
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
    fun aMissingWrappedKeyIsFailed() {
        fixture.write(secrets)
        File(prefs, MagicSecrets.KEY_FILE).delete()
        assertEquals("failed", read().status)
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
        cutShort("wifs")
        val found = read()
        assertEquals("found", found.status)
        assertEquals(listOf("wifs"), found.unreadable)
        assertEquals(secrets - "wifs", found.values)
    }

    /** A name is not a key: nothing is said to be unread, and the wallets are moved without it. */
    @Test
    fun aNameThatCannotBeOpenedIsNotAKeyThatCouldNotBeRead() {
        fixture.write(secrets)
        cutShort("walletNames")
        val found = read()
        assertEquals("found", found.status)
        assertEquals(emptyList<String>(), found.unreadable)
        assertEquals(secrets - "walletNames", found.values)
    }

    /** Cuts the value under [name] short: not a whole number of AES blocks. */
    private fun cutShort(name: String) {
        val file = File(prefs, MagicSecrets.VALUES_FILE)
        val broken = fixture.encrypt(fixture.aes, "x".repeat(40)).trim().dropLast(8)
        val entry = MagicSecrets.ENTRY_PREFIX + name
        file.writeText(file.readText().replace(Regex("(name=\"$entry\">)[^<]*"), "$1$broken"))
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

    /** Whatever the two files end the reading with, [MagicSecrets.kept] ends with too, and asks for no lock key. */
    @Test
    fun keptAndReadEndAlikeWhereTheFilesAloneDoSo() {
        val notAsked: () -> Unit = { fail("the Keystore must not be touched") }
        fun both() = read(noKeystore).status to MagicSecrets(prefs, noKeystore).kept(notAsked).status
        fun afresh(change: () -> Unit) {
            prefs.deleteRecursively()
            fixture.write(secrets)
            change()
        }
        assertEquals("none" to "none", both())
        afresh { fixture.write(mapOf("authed" to "true")) }
        assertEquals("none" to "none", both())
        afresh { fixture.write(secrets, mapOf("FlutterSecureSAlgorithmStorage" to "AES_GCM_NoPadding")) }
        assertEquals("failed" to "failed", both())
        afresh { fixture.write(secrets, mapOf("FlutterSecureSAlgorithmKey" to "RSA_ECB_OAEPwithSHA_256andMGF1Padding")) }
        assertEquals("failed" to "failed", both())
        afresh { File(prefs, MagicSecrets.VALUES_FILE).writeText("not xml at all") }
        assertEquals("failed" to "failed", both())
        afresh { File(prefs, MagicSecrets.KEY_FILE).delete() }
        assertEquals("failed" to "failed", both())
        afresh { File(prefs, MagicSecrets.KEY_FILE).writeText("not xml at all") }
        assertEquals("failed" to "failed", both())
    }
}
