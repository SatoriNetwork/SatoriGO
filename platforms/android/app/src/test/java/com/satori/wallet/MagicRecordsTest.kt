package com.satori.wallet

import java.io.File
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MagicRecordsTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val magicDir by lazy { File(tmp.root, "data") }
    private val copyFolder by lazy { File(tmp.root, "files/magic-copy") }
    private val vaultKey = newKey()
    private val noKeystore: (ByteArray) -> SecretKey = { fail("the Keystore must not be touched"); throw IllegalStateException() }

    /** Text as Magic's jsonEncode writes it: other alphabets as they are, a 64-bit amount in full. */
    private val magic = mapOf(
        "channels:evrmore_mainnet" to """{"Exxx":{"valueSats":2100000000000000001,"label":"Zoë 私 🚀 \"q\""}}""",
        "multisigs:ravencoin_mainnet" to """{"rxxx":{"threshold":2,"label":"${"long ".repeat(400)}"}}""",
        "multisigTransactions:evrmore_mainnet" to "{}",
    )

    private fun newKey() = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()

    /** The first start of the app: [MagicKeys] copies what Magic left. */
    private fun firstStart(preferences: Map<String, String>): MagicKeys {
        MagicFixture.writeDataStore(magicDir, preferences)
        val keys = MagicKeys(magicDir, BlobFiles(copyFolder), VaultCrypto { vaultKey }, noKeystore)
        assertEquals("none", keys.read().status)
        return keys
    }

    private fun records(key: SecretKey = vaultKey) = MagicRecords(BlobFiles(copyFolder), VaultCrypto { key }).read()

    @Test
    fun whatMagicWroteIsReadBackTheSame() {
        firstStart(magic + ("addressBook" to "not kept"))
        val answer = records()
        assertEquals(magic, answer.values)
        assertEquals(emptyList<String>(), answer.unreadable)
    }

    @Test
    fun theyAreStillReadAfterTheImportIsDoneAndMagicsFileIsGone() {
        firstStart(magic).finish()
        magicDir.deleteRecursively()
        val keys = MagicKeys(magicDir, BlobFiles(copyFolder), VaultCrypto { vaultKey }, noKeystore)
        assertEquals("done", keys.read().status)
        assertEquals(magic, records().values)
    }

    @Test
    fun aPhoneWithoutMagicHasNoRecordsAndMakesNothing() {
        val answer = records()
        assertEquals(emptyMap<String, String>(), answer.values)
        assertEquals(emptyList<String>(), answer.unreadable)
        assertFalse(copyFolder.exists())
    }

    @Test
    fun onlyTheThreeKindsOfRecordAreGiven() {
        firstStart(magic).finish()
        val crypto = VaultCrypto { vaultKey }
        BlobFiles(copyFolder).write("mnemonics", crypto.seal("mnemonics", "secret".toByteArray()))
        val answer = records()
        assertEquals(magic.keys, answer.values.keys)
        assertEquals(emptyList<String>(), answer.unreadable)
    }

    @Test
    fun aPhoneWithoutTheKeyNamesEveryCopyAsUnreadableAndKeepsIt() {
        firstStart(magic).finish()
        val before = MagicFixture.snapshot(copyFolder)
        val answer = records(newKey())
        assertEquals(emptyMap<String, String>(), answer.values)
        assertEquals(magic.keys.sorted(), answer.unreadable)
        assertEquals(before, MagicFixture.snapshot(copyFolder))
    }

    @Test
    fun aCopyThatWillNotOpenDoesNotHideTheOthers() {
        firstStart(magic).finish()
        // The first of them by name sealed with a key this phone no longer has, and another cut short.
        BlobFiles(copyFolder).write("channels:evrmore_mainnet", VaultCrypto { newKey() }.seal("channels:evrmore_mainnet", "{}".toByteArray()))
        BlobFiles(copyFolder).write("multisigTransactions:evrmore_mainnet", byteArrayOf(1, 2, 3))
        val before = MagicFixture.snapshot(copyFolder)
        val answer = records()
        assertEquals(magic.filterKeys { it == "multisigs:ravencoin_mainnet" }, answer.values)
        assertEquals(listOf("channels:evrmore_mainnet", "multisigTransactions:evrmore_mainnet"), answer.unreadable)
        assertEquals(before, MagicFixture.snapshot(copyFolder))
    }

    @Test
    fun aKeystoreThatFailsNamesTheCopiesAsUnreadable() {
        firstStart(magic).finish()
        val answer = MagicRecords(BlobFiles(copyFolder), VaultCrypto { throw java.security.ProviderException("Keystore") }).read()
        assertEquals(magic.keys.sorted(), answer.unreadable)
    }
}
