package com.satori.wallet

import java.io.File
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.KeyStoreException
import java.security.PrivateKey
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.IvParameterSpec
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element

/** What reading Magic's secure storage found. */
sealed interface MagicRead {
    /** Magic left nothing to read here. */
    object None : MagicRead

    /** [values] by Magic's own key names; [unreadable] names a key that is stored and could not be decrypted. */
    class Found(val values: Map<String, String>, val unreadable: List<String>) : MagicRead

    /** Magic's data is here and cannot be opened: its lock key is not on this phone (a restore brings the files, not the key). */
    object Lost : MagicRead

    /** Something went wrong that may not be so next time: nothing is decided from it. */
    class Failed(val reason: String) : MagicRead
}

/** The Keystore holds no key under Magic's alias. */
class MagicKeyGone : GeneralSecurityException("the key Magic locked its data with is not on this phone")

/**
 * Magic's `flutter_secure_storage` 9.2.4 values, read by hand and only read. The plugin's own classes
 * are never run: when it cannot unwrap its key it makes a NEW one and overwrites the stored one, which
 * would destroy what a restored phone can still be told apart from. So the two files in
 * `shared_prefs` are parsed here as XML (not through `getSharedPreferences`, whose load can rename or
 * delete a backup file), and nothing is written.
 *
 * The scheme (verified against the plugin's source): `FlutterSecureStorage.xml` holds one entry per
 * value, named [ENTRY_PREFIX] plus Magic's key; its text is Base64 (with line breaks) of a 16-byte iv
 * and the AES/CBC/PKCS7 ciphertext. The AES key is in `FlutterSecureKeyStorage.xml`, Base64 of the key
 * wrapped with RSA/ECB/PKCS1Padding by a Keystore key. [unwrap] turns the wrapped bytes into the AES key
 * (the Keystore's RSA key on the phone, [MagicKeystore]; a plain RSA key in tests) and throws
 * [MagicKeyGone] when that key is missing.
 */
class MagicSecrets(private val prefsFolder: File, private val unwrap: (ByteArray) -> SecretKey) {
    fun read(): MagicRead {
        val stored = try {
            entriesOf(File(prefsFolder, VALUES_FILE)) ?: return MagicRead.None
        } catch (e: Exception) {
            return MagicRead.Failed("could not read Magic's stored values: ${e.javaClass.simpleName}")
        }
        // Nothing of the wallets to read: no Keystore access at all (a phone that never had Magic).
        if (SECRET_KEYS.none { (ENTRY_PREFIX + it) in stored }) return MagicRead.None
        // A cipher other than the defaults would need a different reading: say it cannot be read, never guess.
        if (stored[ALGORITHM_KEY].let { it != null && it != DEFAULT_KEY_ALGORITHM } ||
            stored[ALGORITHM_STORAGE].let { it != null && it != DEFAULT_STORAGE_ALGORITHM }
        ) return MagicRead.Lost

        val wrapped = try {
            entriesOf(File(prefsFolder, KEY_FILE))?.get(AES_KEY_ENTRY)
        } catch (e: Exception) {
            return MagicRead.Failed("could not read Magic's lock key file: ${e.javaClass.simpleName}")
        } ?: return MagicRead.Lost
        val aes = try {
            unwrap(Base64.getMimeDecoder().decode(wrapped))
        } catch (e: MagicKeyGone) {
            return MagicRead.Lost
        } catch (e: KeyStoreException) {
            return MagicRead.Failed("the Keystore could not be used: ${e.javaClass.simpleName}")
        } catch (e: GeneralSecurityException) {
            return MagicRead.Lost
        } catch (e: IllegalArgumentException) {
            return MagicRead.Lost
        } catch (e: Exception) {
            return MagicRead.Failed("could not open Magic's lock key: ${e.javaClass.simpleName}")
        }

        val values = LinkedHashMap<String, String>()
        val unreadable = ArrayList<String>()
        for (name in WANTED_KEYS) {
            val text = stored[ENTRY_PREFIX + name] ?: continue
            val plain = try {
                decrypt(aes, text)
            } catch (e: GeneralSecurityException) {
                null
            } catch (e: IllegalArgumentException) {
                null
            }
            if (plain == null) unreadable.add(name) else values[name] = plain
        }
        // A key that opens none of the secrets is not Magic's key (or not one that fits its data).
        return if (SECRET_KEYS.none { it in values }) MagicRead.Lost else MagicRead.Found(values, unreadable)
    }

    private fun decrypt(key: SecretKey, text: String): String {
        val bytes = Base64.getMimeDecoder().decode(text)
        if (bytes.size < IV_BYTES + 16) throw GeneralSecurityException("value too short")
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(Cipher.DECRYPT_MODE, key, IvParameterSpec(bytes, 0, IV_BYTES))
        val plain = cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES)
        // A wrong key can still end in valid padding; its text is then not UTF-8.
        return try {
            Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(plain)).toString()
        } catch (e: java.nio.charset.CharacterCodingException) {
            throw GeneralSecurityException("not text")
        }
    }

    /** Every `<string name=..>` directly under `<map>`; null when the file is not there. */
    private fun entriesOf(file: File): Map<String, String>? {
        if (!file.isFile) return null
        val factory = DocumentBuilderFactory.newInstance()
        runCatching { factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true) }
        val root = file.inputStream().use { factory.newDocumentBuilder().parse(it) }.documentElement
        val out = LinkedHashMap<String, String>()
        val children = root.childNodes
        for (i in 0 until children.length) {
            val node = children.item(i) as? Element ?: continue
            if (node.tagName == "string") out[node.getAttribute("name")] = node.textContent
        }
        return out
    }

    companion object {
        const val VALUES_FILE = "FlutterSecureStorage.xml"
        const val KEY_FILE = "FlutterSecureKeyStorage.xml"
        const val ENTRY_PREFIX = "VGhpcyBpcyB0aGUgcHJlZml4IGZvciBhIHNlY3VyZSBzdG9yYWdlCg_"
        const val AES_KEY_ENTRY = "VGhpcyBpcyB0aGUga2V5IGZvciBhIHNlY3VyZSBzdG9yYWdlIEFFUyBLZXkK"
        private const val ALGORITHM_KEY = "FlutterSecureSAlgorithmKey"
        private const val ALGORITHM_STORAGE = "FlutterSecureSAlgorithmStorage"
        private const val DEFAULT_KEY_ALGORITHM = "RSA_ECB_PKCS1Padding"
        private const val DEFAULT_STORAGE_ALGORITHM = "AES_CBC_PKCS7Padding"
        private const val IV_BYTES = 16

        /** Where Magic keeps a key someone could spend with. */
        private val SECRET_KEYS = listOf("mnemonics", "wifs", "daily.evmPrivateKey", "daily.evmMnemonic")

        /** What is read: the secrets, the names given to wallets, and Daily's own record of its address. */
        val WANTED_KEYS = SECRET_KEYS + listOf("walletNames", "daily.evmAddress")
    }
}

/** Magic's lock key on the phone: the Keystore's RSA key under the alias the plugin made for this app id. */
object MagicKeystore {
    fun unwrapper(applicationId: String): (ByteArray) -> SecretKey = { wrapped ->
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val key = store.getKey("$applicationId.FlutterSecureStoragePluginKey", null) as? PrivateKey ?: throw MagicKeyGone()
        // The same call as the plugin's (RSACipher18Implementation.unwrap).
        val cipher = Cipher.getInstance("RSA/ECB/PKCS1Padding", "AndroidKeyStoreBCWorkaround")
        cipher.init(Cipher.UNWRAP_MODE, key)
        cipher.unwrap(wrapped, "AES", Cipher.SECRET_KEY) as? SecretKey ?: throw GeneralSecurityException("not an AES key")
    }
}
