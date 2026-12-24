package com.satori.wallet

import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.GeneralSecurityException
import java.security.Key
import java.security.KeyStore
import java.security.KeyStoreSpi
import java.security.cert.Certificate
import java.util.Collections
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/**
 * On Android 8 to 11 a key store that only did not answer gives no key, as one that never had it does, and
 * making a key deletes the one under that name: what it sealed would never open again.
 */
class KeystoreKeyTest {
    @get:Rule
    val tmp = TemporaryFolder()

    /** The phone's key store: what it holds, whether it answers, and its key maker. */
    private class Keystore {
        val keys = mutableMapOf<String, SecretKey>()
        var answers = true
        /** So many times more it gives nothing, and then answers again. */
        var silentFor = 0
        var made = 0

        val make: (String) -> SecretKey = { alias ->
            made++
            KeyGenerator.getInstance("AES").apply { init(256) }.generateKey().also { keys[alias] = it }
        }

        val store: () -> KeyStore = {
            val spi = object : KeyStoreSpi() {
                override fun engineGetKey(alias: String, password: CharArray?): Key? = if (!answers || silentFor-- > 0) null else keys[alias]
                override fun engineContainsAlias(alias: String) = answers && alias in keys
                override fun engineIsKeyEntry(alias: String) = engineContainsAlias(alias)
                override fun engineLoad(stream: InputStream?, password: CharArray?) = Unit
                override fun engineGetCertificateChain(alias: String) = null
                override fun engineGetCertificate(alias: String) = null
                override fun engineGetCreationDate(alias: String) = null
                override fun engineSetKeyEntry(alias: String, key: Key, password: CharArray?, chain: Array<out Certificate>?) = fail()
                override fun engineSetKeyEntry(alias: String, key: ByteArray, chain: Array<out Certificate>?) = fail()
                override fun engineSetCertificateEntry(alias: String, cert: Certificate) = fail()
                override fun engineDeleteEntry(alias: String) = fail()
                override fun engineAliases() = Collections.enumeration(keys.keys)
                override fun engineSize() = keys.size
                override fun engineIsCertificateEntry(alias: String) = false
                override fun engineGetCertificateAlias(cert: Certificate) = null
                override fun engineStore(stream: OutputStream?, password: CharArray?) = fail()
                private fun fail(): Unit = throw AssertionError("not used")
            }
            object : KeyStore(spi, null, "test") {}.apply { load(null) }
        }
    }

    private val phone = Keystore()
    private val vaultFolder by lazy { File(tmp.root, "vault") }
    private val copiesFolder by lazy { File(tmp.root, MagicKeys.COPIES_FOLDER) }
    private val copies by lazy { BlobFiles(copiesFolder) }
    private val magicDir by lazy { File(tmp.root, "magic") }

    /** As each of the three plugins has it. */
    private fun crypto() = VaultCrypto(KeystoreKey.vault(vaultFolder, copiesFolder, phone.store, phone.make))
    private fun vault() = VaultFiles(vaultFolder, crypto())
    private fun records() = MagicRecords(magicDir, copies, crypto()).read()

    /** Every file and folder there is, with each file's bytes and time. */
    private fun disk() = MagicFixture.snapshot(tmp.root)

    private fun magicKeys() =
        MagicKeys(magicDir, copies, crypto(), { throw AssertionError("no keys of Magic's here") }) { throw AssertionError("nor a lock key") }

    private fun aList() {
        MagicFixture.writeDataStore(magicDir, mapOf("channels:evrmore_mainnet" to """{"a":1}"""))
    }

    @Test
    fun openingNeverMakesAKey() {
        vault().set("liveWallets", "the wallets")
        phone.answers = false
        assertThrows(GeneralSecurityException::class.java) { vault().get("liveWallets") }
        assertEquals(1, phone.made)
        phone.answers = true
        assertEquals("the wallets", vault().get("liveWallets"))
        // Really gone, it is as a wrong key.
        phone.keys.clear()
        assertThrows(GeneralSecurityException::class.java) { vault().get("liveWallets") }
        assertEquals(1, phone.made)
        assertEquals(emptyMap<String, SecretKey>(), phone.keys)
    }

    @Test
    fun sealingMakesNoKeyWhileTheVaultHoldsAnEntry() {
        vault().set("liveWallets", "the wallets")
        val before = disk()
        phone.answers = false
        assertThrows(GeneralSecurityException::class.java) { vault().set("liveWallets", "others") }
        assertThrows(GeneralSecurityException::class.java) { vault().set("liveWallet", "a second entry") }
        assertEquals(1, phone.made)
        assertEquals(before, disk())
        phone.answers = true
        assertEquals("the wallets", vault().get("liveWallets"))
    }

    @Test
    fun theCopiesOfMagicsListsMakeNoKeyOverTheVaultEither() {
        vault().set("liveWallets", "the wallets")
        aList()
        phone.answers = false
        magicKeys().read()
        assertEquals(emptyList<String>(), copies.keys())
        assertEquals(1, phone.made)
        phone.answers = true
        assertEquals("the wallets", vault().get("liveWallets"))
    }

    @Test
    fun readingTheCopiesMakesNoKey() {
        copies.write("channels:evrmore_mainnet", crypto().seal("channels:evrmore_mainnet", "{}".toByteArray()))
        phone.answers = false
        assertEquals(listOf("channels:evrmore_mainnet"), MagicRecords(magicDir, copies, crypto()).read().unreadable)
        assertEquals(1, phone.made)
    }

    @Test
    fun aVaultFolderThatCannotBeListedMayHoldAnEntry() {
        vaultFolder.writeText("no folder to list")
        phone.answers = false
        assertThrows(GeneralSecurityException::class.java) { crypto().seal("liveWallets", ByteArray(1)) }
        assertEquals(0, phone.made)
    }

    @Test
    fun withCopiesAloneASilentKeyStoreRefusesTheSaveAndTheCopiesStillOpen() {
        aList()
        magicKeys().read()
        val before = disk()
        phone.answers = false
        assertThrows(GeneralSecurityException::class.java) { vault().set("liveWallets", "the first wallet") }
        assertEquals(1, phone.made)
        assertEquals(before, disk())
        assertFalse(vaultFolder.exists())
        phone.answers = true
        assertEquals("""{"a":1}""", records().values["channels:evrmore_mainnet"])
        vault().set("liveWallets", "the first wallet")
        assertEquals(1, phone.made)
    }

    /** The marker that the move is over is not sealed: counted, one whose old version held no wallet could never make one. */
    @Test
    fun theMarkerOfTheFinishedMoveAloneDoesNotKeepTheFirstKeyFromBeingMade() {
        magicKeys().finish()
        assertEquals(listOf(".done"), copies.keys())
        vault().set("liveWallets", "the first wallet")
        assertEquals("the first wallet", vault().get("liveWallets"))
        assertEquals(1, phone.made)
    }

    @Test
    fun aKeyStoreSilentOnceCostsOneReadAndNothingElse() {
        vault().set("liveWallets", "the wallets")
        val before = disk()
        phone.silentFor = 1
        // Thrown, never null: null would say there is no wallet here.
        assertThrows(GeneralSecurityException::class.java) { vault().get("liveWallets") }
        assertEquals(1, phone.made)
        assertEquals(before, disk())
        assertEquals("the wallets", vault().get("liveWallets"))
    }

    @Test
    fun onANewPhoneTheFirstSealMakesTheKeyAndTheLaterOnesUseIt() {
        assertNull(vault().get("liveWallets"))
        assertEquals(0, phone.made)
        // The first move: the copies, then the vault.
        aList()
        magicKeys().read()
        vault().set("liveWallets", "one")
        vault().set("liveWallets", "two")
        assertEquals("two", vault().get("liveWallets"))
        assertEquals("""{"a":1}""", MagicRecords(magicDir, copies, crypto()).read().values["channels:evrmore_mainnet"])
        assertEquals(1, phone.made)
    }

    /**
     * Unlike the vault's, any seal makes it anew where none is given: only the code is sealed under it, each scan
     * replaces the code, and "scan again" is what a code that will not open asks for. Refused, no pairing again.
     */
    @Test
    fun theNeuronsKeyIsNotMadeByOpeningAndIsBySealing() {
        val neuron = { VaultCrypto(KeystoreKey.named("neuron", phone.store, phone.make)) }
        val sealed = neuron().seal("code", "a code".toByteArray())
        phone.answers = false
        assertThrows(GeneralSecurityException::class.java) { neuron().open("code", sealed) }
        assertEquals(1, phone.made)
        neuron().seal("code", "another".toByteArray())
        assertEquals(2, phone.made)
    }
}
