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
        val keys = MagicKeys(magicDir, BlobFiles(copyFolder), VaultCrypto { vaultKey }, noKeystore) { fail("the Keystore must not be touched") }
        assertEquals("none", keys.read().status)
        return keys
    }

    private fun records(key: SecretKey = vaultKey) = MagicRecords(magicDir, BlobFiles(copyFolder), VaultCrypto { key }).read()

    @Test
    fun whatMagicWroteIsReadBackTheSame() {
        firstStart(magic + ("addressBook" to "not kept"))
        val answer = records()
        assertEquals(magic, answer.values)
        assertEquals(emptyList<String>(), answer.unreadable)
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

    /** A list with no copy can be the only way to money: it is named, never left out. */
    @Test
    fun aListThatCouldNotBeCopiedIsNamed() {
        val refused = "multisigs:ravencoin_mainnet"
        MagicFixture.refuse(copyFolder, refused)
        firstStart(magic)
        val answer = records()
        assertEquals(magic - refused, answer.values)
        assertEquals(listOf(refused), answer.unreadable)
    }

    @Test
    fun whereNoCopyCouldBeMadeEveryListIsNamed() {
        // The folder's place is taken by a file: nothing can be written there.
        copyFolder.parentFile!!.mkdirs()
        copyFolder.writeText("in the way")
        firstStart(magic)
        val answer = records()
        assertEquals(emptyMap<String, String>(), answer.values)
        // The waiting transactions' list holds nothing, so there is nothing of it to miss.
        assertEquals(magic.filterValues { it != "{}" }.keys.sorted(), answer.unreadable.sorted())
    }

    /** Which lists there were, and of which chains, cannot be told: each kind is named. */
    @Test
    fun aPreferencesFileThatDoesNotParseNamesEveryKindAndTheCopiesAreStillRead() {
        MagicFixture.damageDataStore(magicDir)
        val kinds = listOf("channels", "multisigTransactions", "multisigs")
        val none = records()
        assertEquals(emptyMap<String, String>(), none.values)
        assertEquals(kinds, none.unreadable.sorted())

        magicDir.deleteRecursively()
        firstStart(magic)
        MagicFixture.damageDataStore(magicDir)
        val answer = records()
        assertEquals(magic, answer.values)
        assertEquals(kinds, answer.unreadable.sorted())
    }

    @Test
    fun nothingIsNamedWhereThereIsNoListToCopy() {
        // Magic's preferences with none of the lists, and then with lists that hold nothing, on a disk that takes nothing.
        copyFolder.parentFile!!.mkdirs()
        copyFolder.writeText("in the way")
        firstStart(mapOf("addressBook" to "not a list of these"))
        assertEquals(emptyList<String>(), records().unreadable)
        firstStart(mapOf("channels:evrmore_mainnet" to "{}", "multisigs:evrmore_mainnet" to ""))
        assertEquals(emptyList<String>(), records().unreadable)
    }

    @Test
    fun nothingIsNamedOnceEveryCopyIsMade() {
        firstStart(magic)
        assertEquals(emptyList<String>(), records().unreadable)
    }

    @Test
    fun afterTheMoveIsOverMagicsFileIsNotLookedAt() {
        firstStart(magic).finish()
        MagicFixture.damageDataStore(magicDir)
        val answer = records()
        assertEquals(magic, answer.values)
        assertEquals(emptyList<String>(), answer.unreadable)
        // Nor for a list that is new in it.
        MagicFixture.writeDataStore(magicDir.apply { deleteRecursively() }, magic + ("channels:evrmore_testnet" to """{"a":1}"""))
        assertEquals(emptyList<String>(), records().unreadable)
    }

    /** The two go by one list of names: what [MagicKeys] could not copy is exactly what is named. */
    @Test
    fun whatIsNotCopiedIsWhatIsNamed() {
        val lists = mapOf(
            "channels:evrmore_mainnet" to """{"a":1}""",
            "multisigs:evrmore_mainnet" to """{"b":2}""",
            "multisigTransactions:evrmore_mainnet" to """{"c":3}""",
        )
        for (refused in lists.keys) {
            copyFolder.deleteRecursively()
            magicDir.deleteRecursively()
            MagicFixture.refuse(copyFolder, refused)
            firstStart(lists + ("multisigNotes:evrmore_mainnet" to "another thing of Magic's"))
            val answer = records()
            assertEquals(lists - refused, answer.values)
            assertEquals(listOf(refused), answer.unreadable)
        }
    }

    @Test
    fun readingTheRecordsWritesNothing() {
        val refused = "multisigs:ravencoin_mainnet"
        MagicFixture.refuse(copyFolder, refused)
        firstStart(magic)
        var before = MagicFixture.snapshot(tmp.root)
        records()
        assertEquals(before, MagicFixture.snapshot(tmp.root))

        MagicFixture.damageDataStore(magicDir)
        before = MagicFixture.snapshot(tmp.root)
        records()
        assertEquals(before, MagicFixture.snapshot(tmp.root))
    }

    @Test
    fun aKeystoreThatFailsNamesTheCopiesAsUnreadable() {
        firstStart(magic).finish()
        val answer = MagicRecords(magicDir, BlobFiles(copyFolder), VaultCrypto { throw java.security.ProviderException("Keystore") }).read()
        assertEquals(magic.keys.sorted(), answer.unreadable)
    }
}
