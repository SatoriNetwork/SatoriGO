package com.satori.wallet

import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.security.InvalidKeyException
import java.security.Key
import java.security.KeyStore
import java.security.KeyStoreSpi
import java.security.NoSuchProviderException
import java.security.UnrecoverableKeyException
import java.security.cert.Certificate
import java.util.Collections
import javax.crypto.BadPaddingException
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** "lost" says Magic's keys can never be opened here. A key store that only did not answer must not say it. */
class MagicLockKeyTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val prefs by lazy { File(tmp.root, "shared_prefs") }
    private val secrets = mapOf("wifs" to """["a key"]""")

    /** A key store holding what [aliases] names, whose getKey does [give]; [contains] is what its containsAlias says. */
    private fun keystore(aliases: Set<String>, contains: (String) -> Boolean = { it in aliases }, give: () -> Key?): KeyStore {
        val spi = object : KeyStoreSpi() {
            override fun engineContainsAlias(alias: String) = contains(alias)
            override fun engineGetKey(alias: String, password: CharArray?): Key? = if (alias in aliases) give() else null
            override fun engineLoad(stream: InputStream?, password: CharArray?) = Unit
            override fun engineGetCertificateChain(alias: String) = null
            override fun engineGetCertificate(alias: String) = null
            override fun engineGetCreationDate(alias: String) = null
            override fun engineSetKeyEntry(alias: String, key: Key, password: CharArray?, chain: Array<out Certificate>?) = fail()
            override fun engineSetKeyEntry(alias: String, key: ByteArray, chain: Array<out Certificate>?) = fail()
            override fun engineSetCertificateEntry(alias: String, cert: Certificate) = fail()
            override fun engineDeleteEntry(alias: String) = fail()
            override fun engineAliases() = Collections.enumeration(aliases)
            override fun engineSize() = aliases.size
            override fun engineIsKeyEntry(alias: String) = alias in aliases
            override fun engineIsCertificateEntry(alias: String) = false
            override fun engineGetCertificateAlias(cert: Certificate) = null
            override fun engineStore(stream: OutputStream?, password: CharArray?) = fail()
            private fun fail(): Unit = throw AssertionError("Magic's key store is only read")
        }
        return object : KeyStore(spi, null, "test") {}.apply { load(null) }
    }

    private val there = setOf("com.satori.wallet.FlutterSecureStoragePluginKey")

    private fun status(store: KeyStore) = MagicSecrets(prefs, MagicKeystore.unwrapper("com.satori.wallet") { store }).read().status

    private fun kept(store: () -> KeyStore) =
        MagicSecrets(prefs) { throw AssertionError("nothing is unwrapped") }.kept(MagicKeystore.lockKeyAsker("com.satori.wallet", store)).status

    @Test
    fun lostIsWhenGetKeyGivesNothingUnderMagicsAlias() {
        MagicFixture(prefs).write(secrets)
        assertEquals("lost", status(keystore(emptySet()) { null }))
        // getKey is the one that says it, whatever containsAlias answers.
        assertEquals("lost", status(keystore(there) { null }))
    }

    @Test
    fun anEntryThatIsThereAndNotGivenIsFailed() {
        val fixture = MagicFixture(prefs)
        fixture.write(secrets)
        assertEquals("failed", status(keystore(there) { throw UnrecoverableKeyException("busy") }))
        // Given, and the cipher for it does not come: here the JVM has no provider of that name.
        assertEquals("failed", status(keystore(there) { fixture.rsa.private }))
    }

    /** Android 12 and up: a key store in trouble answers containsAlias with false, and its getKey throws. */
    @Test
    fun aKeyStoreInTroubleThatSaysTheAliasIsNotThereIsFailed() {
        MagicFixture(prefs).write(secrets)
        assertEquals("failed", status(keystore(there, contains = { false }) { throw UnrecoverableKeyException("busy") }))
    }

    @Test
    fun aKeyStoreThatOnlyDidNotAnswerIsFailedNotLost() {
        MagicFixture(prefs).write(secrets)
        // What getKey, Cipher.getInstance, cipher.init and unwrap throw with the key still there.
        val trouble = listOf(UnrecoverableKeyException("busy"), InvalidKeyException("busy"), NoSuchProviderException("x"), BadPaddingException("x"), IllegalStateException("provider"))
        for (e in trouble) {
            assertEquals(e.javaClass.simpleName, "failed", MagicSecrets(prefs) { throw e }.read().status)
        }
    }

    @Test
    fun keptIsLostWhereGetKeyGivesNothingAndKeptWhereItGivesTheKey() {
        val fixture = MagicFixture(prefs)
        fixture.write(secrets)
        assertEquals("lost", kept { keystore(emptySet()) { null } })
        assertEquals("lost", kept { keystore(there) { null } })
        // The key is given and nothing is done with it: this JVM has no cipher to unwrap with.
        assertEquals("kept", kept { keystore(there) { fixture.rsa.private } })
    }

    @Test
    fun aKeyStoreThatThrowsIsFailedNotLostToKeptToo() {
        MagicFixture(prefs).write(secrets)
        assertEquals("failed", kept { keystore(there) { throw UnrecoverableKeyException("busy") } })
        assertEquals("failed", kept { keystore(there, contains = { false }) { throw UnrecoverableKeyException("busy") } })
        assertEquals("failed", kept { throw IllegalStateException("no provider") })
    }

    /** What [MagicSecrets.read] would not unwrap with, [MagicSecrets.kept] does not call kept. */
    @Test
    fun anEntryUnderTheAliasThatIsNotAPrivateKeyIsFailed() {
        MagicFixture(prefs).write(secrets)
        val notPrivate = { keystore(there) { SecretKeySpec(ByteArray(16), "AES") } }
        assertEquals("failed", status(notPrivate()))
        assertEquals("failed", kept(notPrivate))
    }
}
