package com.satori.wallet

import java.io.InputStream
import java.io.OutputStream
import java.security.Key
import java.security.KeyStore
import java.security.KeyStoreSpi
import java.security.cert.Certificate
import java.util.Collections
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/** The phone's key store: what it holds, whether it answers, and its key maker. */
internal class PhoneKeystore {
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
