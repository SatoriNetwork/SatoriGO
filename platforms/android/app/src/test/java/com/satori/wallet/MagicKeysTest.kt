package com.satori.wallet

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import java.io.File
import java.security.GeneralSecurityException
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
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

    private fun keys(unwrap: (ByteArray) -> SecretKey = fixture.unwrap) = MagicKeys(magicDir, BlobFiles(copyFolder), crypto, unwrap)

    private fun writeDataStore(entries: Map<String, String>) {
        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val store = PreferenceDataStoreFactory.create(scope = scope) { File(magicDir, "files/datastore/FlutterSharedPreferences.preferences_pb") }
            runBlocking { store.edit { p -> entries.forEach { (k, v) -> p[stringPreferencesKey(k)] = v } } }
        } finally {
            scope.cancel()
        }
    }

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
        keys { throw GeneralSecurityException("gone") }.read()
        keys().finish()
        assertEquals(before, MagicFixture.snapshot(magicDir))
    }

    @Test
    fun lostStillKeepsTheCopyAndWritesNoMarker() {
        fixture.write(secrets)
        writeDataStore(mapOf("multisigs:evrmore" to """[{"id":"m1"}]"""))
        val answer = keys { throw GeneralSecurityException("gone") }.read()
        assertEquals("lost", answer.status)
        assertEquals(emptyMap<String, String>(), answer.values)
        assertEquals("""[{"id":"m1"}]""", opened("multisigs:evrmore"))
        assertEquals("lost", keys { throw GeneralSecurityException("gone") }.read().status)
    }

    @Test
    fun aCopyThatCannotBeMadeIsFailedAndGivesNoKeys() {
        fixture.write(secrets)
        writeDataStore(mapOf("channels:evrmore" to "[]"))
        // The folder's place is taken by a file: nothing can be written there.
        copyFolder.parentFile!!.mkdirs()
        copyFolder.writeText("in the way")
        val answer = keys().read()
        assertEquals("failed", answer.status)
        assertEquals(emptyMap<String, String>(), answer.values)
    }

    @Test
    fun aPreferencesFileThatCannotBeReadIsFailed() {
        fixture.write(secrets)
        File(magicDir, "files/datastore").mkdirs()
        File(magicDir, "files/datastore/FlutterSharedPreferences.preferences_pb").writeBytes(byteArrayOf(0x0a, 0x7f, 1))
        assertEquals("failed", keys().read().status)
    }

    @Test
    fun aStorageThatCannotBeReadIsFailedAndAskedAgainNextTime() {
        fixture.write(secrets)
        File(magicDir, "shared_prefs/${MagicSecrets.VALUES_FILE}").writeText("<broken")
        assertEquals("failed", keys().read().status)
        assertEquals("failed", keys().read().status)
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
}
