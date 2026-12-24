package com.satori.wallet

import java.io.File
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MagicKeysTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val magicDir by lazy { File(tmp.root, "data") }
    private val fixture by lazy { MagicFixture(File(magicDir, "shared_prefs")) }
    private val vaultKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val crypto = VaultCrypto { vaultKey }
    private val copyFolder by lazy { File(tmp.root, "files/magic-copy") }
    private val noKeystore: (ByteArray) -> SecretKey = { fail("the Keystore must not be touched"); throw IllegalStateException() }

    private val secrets = mapOf("mnemonics" to """["a b c"]""", "wifs" to "[]")

    private val lockKeyThere: () -> Unit = {}
    private val lockKeyGone: () -> Unit = { throw NoLockKey() }

    private fun keys(unwrap: (ByteArray) -> SecretKey = fixture.unwrap) = MagicKeys(magicDir, BlobFiles(copyFolder), crypto, unwrap, lockKeyThere)

    /** [MagicKeys.kept] with an unwrap that fails the test if it is called: nothing is opened to answer it. */
    private fun kept(askLockKey: () -> Unit = lockKeyThere) =
        MagicKeys(magicDir, BlobFiles(copyFolder), crypto, noKeystore, askLockKey).kept()

    private fun writeDataStore(entries: Map<String, String>) = MagicFixture.writeDataStore(magicDir, entries)

    private fun opened(name: String) = String(crypto.open(name, BlobFiles(copyFolder).read(name)!!))

    @Test
    fun aPhoneWithoutMagicAnswersNoneAndMakesNothing() {
        assertEquals("none", keys(noKeystore).read().status)
        assertFalse(copyFolder.exists())
    }

    @Test
    fun foundGivesTheValuesAndSealsACopyOfChannelsAndMultisigs() {
        fixture.write(secrets)
        writeDataStore(
            mapOf(
                "channels:evrmore" to """[{"id":"c1"}]""",
                "multisigs:evrmore" to """[{"id":"m1"}]""",
                "multisigTransactions:evrmore" to """[{"id":"t1"}]""",
                "addressBook" to "not kept",
            ),
        )
        val answer = keys().read()
        assertEquals("found", answer.status)
        assertEquals(secrets, answer.values)
        assertEquals(listOf("channels:evrmore", "multisigTransactions:evrmore", "multisigs:evrmore"), BlobFiles(copyFolder).keys())
        assertEquals("""[{"id":"c1"}]""", opened("channels:evrmore"))
        assertEquals("""[{"id":"t1"}]""", opened("multisigTransactions:evrmore"))
        // Sealed: the plain text is nowhere in the folder's files.
        val onDisk = copyFolder.listFiles()!!.joinToString("") { String(it.readBytes(), Charsets.ISO_8859_1) }
        assertFalse(onDisk.contains("c1"))
    }

    @Test
    fun aCopyThatExistsIsNeverReplaced() {
        fixture.write(secrets)
        writeDataStore(mapOf("channels:evrmore" to "first"))
        keys().read()
        writeDataStore(mapOf("channels:evrmore" to "second", "channels:ravencoin" to "other"))
        keys().read()
        assertEquals("first", opened("channels:evrmore"))
        assertEquals("other", opened("channels:ravencoin"))
    }

    @Test
    fun readingChangesNothingOfMagicsFiles() {
        fixture.write(secrets)
        writeDataStore(mapOf("channels:evrmore" to "[]"))
        val before = MagicFixture.snapshot(magicDir)
        keys().read()
        keys { throw NoLockKey() }.read()
        keys().finish()
        assertEquals(before, MagicFixture.snapshot(magicDir))
    }

    @Test
    fun lostStillKeepsTheCopyAndWritesNoMarker() {
        fixture.write(secrets)
        writeDataStore(mapOf("multisigs:evrmore" to """[{"id":"m1"}]"""))
        val answer = keys { throw NoLockKey() }.read()
        assertEquals("lost", answer.status)
        assertEquals(emptyMap<String, String>(), answer.values)
        assertEquals("""[{"id":"m1"}]""", opened("multisigs:evrmore"))
        assertEquals("lost", keys { throw NoLockKey() }.read().status)
    }

    @Test
    fun aCopyThatCannotBeMadeDoesNotHoldTheKeysBack() {
        fixture.write(secrets)
        writeDataStore(mapOf("channels:evrmore" to "[]"))
        // The folder's place is taken by a file: nothing can be written there.
        copyFolder.parentFile!!.mkdirs()
        copyFolder.writeText("in the way")
        val answer = keys().read()
        assertEquals("found", answer.status)
        assertEquals(secrets, answer.values)
        assertFalse(answer.copied)
        // Tried again at the next read, and only then said to be made.
        copyFolder.delete()
        assertTrue(keys().read().copied)
        assertEquals("[]", opened("channels:evrmore"))
    }

    /** Channels and multisigs are only a copy: the keys come over whatever happens to it. */
    @Test
    fun aPreferencesFileThatCannotBeReadDoesNotHoldTheKeysBack() {
        fixture.write(secrets)
        MagicFixture.damageDataStore(magicDir)
        val answer = keys().read()
        assertEquals("found", answer.status)
        assertEquals(secrets, answer.values)
        assertFalse(answer.copied)
    }

    @Test
    fun aListThatCannotBeCopiedDoesNotStopTheOthers() {
        fixture.write(secrets)
        val lists = mapOf("channels:evrmore" to "[1]", "multisigs:evrmore" to "[2]", "multisigTransactions:evrmore" to "[3]")
        writeDataStore(lists)
        // Each refused in turn, so that whichever is copied first is one of them.
        for (refused in lists.keys) {
            copyFolder.deleteRecursively()
            val obstacle = MagicFixture.refuse(copyFolder, refused)
            val answer = keys().read()
            assertFalse(answer.copied)
            assertEquals(secrets, answer.values)
            assertEquals((lists.keys - refused).sorted(), BlobFiles(copyFolder).keys())
            obstacle.delete()
            assertTrue(keys().read().copied)
            assertEquals(lists[refused], opened(refused))
        }
    }

    @Test
    fun finishLeavesAMarkerAndNothingIsReadAfterIt() {
        fixture.write(secrets)
        writeDataStore(mapOf("channels:evrmore" to "[]"))
        assertEquals("found", keys().read().status)
        keys().finish()
        assertEquals("done", keys(noKeystore).read().status)
        // Even with Magic's files gone.
        magicDir.deleteRecursively()
        assertEquals("done", keys(noKeystore).read().status)
        assertTrue(BlobFiles(copyFolder).has("channels:evrmore"))
    }

    @Test
    fun askedForAgainItIsReadThoughTheMoveIsOverAndTheMarkerStays() {
        fixture.write(secrets)
        writeDataStore(mapOf("channels:evrmore" to "[]"))
        keys().finish()
        val before = MagicFixture.snapshot(magicDir)
        val answer = keys().read(again = true)
        assertEquals("found", answer.status)
        assertEquals(secrets, answer.values)
        assertEquals(before, MagicFixture.snapshot(magicDir))
        // Still over: an ordinary read touches no Keystore.
        assertEquals("done", keys(noKeystore).read().status)
    }

    @Test
    fun keptOpensNothingGivesNoValueAndMakesNoCopy() {
        fixture.write(secrets)
        writeDataStore(mapOf("channels:evrmore" to "[]"))
        val before = MagicFixture.snapshot(magicDir)
        val answer = kept()
        assertEquals("kept", answer.status)
        assertEquals(emptyMap<String, String>(), answer.values)
        assertEquals(emptyList<String>(), answer.unreadable)
        assertFalse(copyFolder.exists())
        assertEquals(before, MagicFixture.snapshot(magicDir))
    }

    @Test
    fun keptGivesNoValueWhereTheLockKeyWouldOpenThem() {
        fixture.write(secrets)
        assertEquals(emptyMap<String, String>(), keys().kept().values)
    }

    /** The marker says the move is over, not that there was ever anything to move. */
    @Test
    fun keptAnswersNoneAfterTheMarkerWhereNothingIsKept() {
        keys().finish()
        assertEquals("none", kept { fail("the Keystore must not be touched") }.status)
        fixture.write(mapOf("authed" to "true"))
        assertEquals("none", kept { fail("the Keystore must not be touched") }.status)
    }

    @Test
    fun keptAnswersLostWhereTheLockKeyIsNotThereBeforeAndAfterTheMarker() {
        fixture.write(secrets)
        assertEquals("lost", kept(lockKeyGone).status)
        keys().finish()
        assertEquals("lost", kept(lockKeyGone).status)
        assertEquals("kept", kept().status)
    }
}
