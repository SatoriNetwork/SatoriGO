package com.satori.wallet

import java.io.File
import java.security.GeneralSecurityException
import javax.crypto.KeyGenerator
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class VaultFilesTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private fun vault(folder: File = File(tmp.root, "vault")) = VaultFiles(folder, VaultCrypto { key })

    @Test
    fun nothingStoredReadsAsNull() {
        assertNull(vault().get("vault"))
    }

    @Test
    fun aStoredValueSurvivesANewVaultOverTheSameFolder() {
        vault().set("vault", "the encrypted blob")
        assertEquals("the encrypted blob", vault().get("vault"))
    }

    @Test
    fun aValueIsReplacedWhole() {
        val v = vault()
        v.set("vault", "old")
        v.set("vault", "new")
        assertEquals("new", v.get("vault"))
        assertEquals(listOf("vault"), v.keys())
    }

    // A rename can reach the disk before the bytes it names: after a power cut the
    // one file that holds every wallet would be there, and empty.
    @Test
    fun theNewBytesAreOnTheDiskBeforeTheyReplaceTheOld() {
        val folder = File(tmp.root, "blobs")
        BlobFiles(folder).write("vault", "old".toByteArray())
        val synced = mutableListOf<String>()
        val blobs = BlobFiles(folder) {
            val temp = folder.listFiles()!!.single { it.name.endsWith(".tmp") }
            synced += "${temp.readText()} while the entry is ${String(BlobFiles(folder).read("vault")!!)}"
        }

        blobs.write("vault", "new".toByteArray())

        assertEquals(listOf("new while the entry is old"), synced)
    }

    @Test
    fun aRemovedValueReadsAsNullAndRemovingAMissingOneIsFine() {
        val v = vault()
        v.set("vault", "x")
        v.remove("vault")
        v.remove("vault")
        assertNull(v.get("vault"))
        assertEquals(emptyList<String>(), v.keys())
    }

    @Test
    fun keysListEveryNameWhateverItsCharacters() {
        val v = vault()
        for (n in listOf("satori:vault:main", "b", "a/b", "../escape", "caf\u00e9")) v.set(n, n)
        assertEquals(listOf("../escape", "a/b", "b", "caf\u00e9", "satori:vault:main").sorted(), v.keys())
        assertEquals("../escape", v.get("../escape"))
    }

    @Test
    fun noNameWritesOutsideItsFolder() {
        val folder = File(tmp.root, "vault")
        vault(folder).set("../../outside", "x")
        assertEquals(listOf(folder.name), tmp.root.list()!!.toList())
        assertEquals(1, folder.list()!!.size)
    }

    @Test
    fun aFailedReadThrowsAndNeverAnswersNull() {
        val folder = File(tmp.root, "vault")
        vault(folder).set("vault", "x")
        val other = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        try {
            VaultFiles(folder, VaultCrypto { other }).get("vault")
            fail("a read that cannot be decrypted must throw")
        } catch (_: GeneralSecurityException) {
        }
    }

    @Test
    fun aDamagedFileThrowsAndStaysInTheListOfKeys() {
        val folder = File(tmp.root, "vault")
        val v = vault(folder)
        v.set("vault", "x")
        folder.listFiles()!!.single().writeBytes(ByteArray(3))
        try {
            v.get("vault")
            fail("a damaged entry must throw")
        } catch (_: GeneralSecurityException) {
        }
        assertEquals(listOf("vault"), v.keys())
    }

    @Test
    fun aLeftOverTemporaryFileIsNotAnEntryAndNoneIsLeftBehindBySet() {
        val folder = File(tmp.root, "vault")
        val v = vault(folder)
        v.set("vault", "x")
        File(folder, "7661756c74.tmp").writeBytes(ByteArray(2))
        assertEquals(listOf("vault"), v.keys())
        v.set("other", "y")
        assertTrue(folder.list()!!.none { it == "6f74686572.tmp" })
    }
}
