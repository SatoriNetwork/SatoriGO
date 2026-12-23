package com.satori.wallet

import java.io.File
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.PrivateKey
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.IvParameterSpec
import javax.xml.parsers.DocumentBuilderFactory
import org.w3c.dom.Element

/**
 * Magic's `flutter_secure_storage` 9.2.4 values, read by hand and only read. The plugin's own classes
 * are never run: when it cannot unwrap its key it makes a NEW one and overwrites the stored one, which
 * would destroy what a restored phone can still be told apart from. So the two files in
 * `shared_prefs` are parsed here as XML (not through `getSharedPreferences`, whose load can rename or
 * delete a backup file), and nothing is written. The file Android would load is the one read: see [asLoaded].
 *
 * The scheme (verified against the plugin's source): `FlutterSecureStorage.xml` holds one entry per
 * value, named [ENTRY_PREFIX] plus Magic's key; its text is Base64 (with line breaks) of a 16-byte iv
 * and the AES/CBC/PKCS7 ciphertext. The AES key is in `FlutterSecureKeyStorage.xml`, Base64 of the key
 * wrapped with RSA/ECB/PKCS1Padding by a Keystore key. [unwrap] turns the wrapped bytes into the AES key
 * (the Keystore's RSA key on the phone, [MagicKeystore]; a plain RSA key in tests) and throws
 * [NoLockKey] when that key is not there.
 *
 * [read] answers `none` (Magic left nothing to read here), `found`, `lost` or `failed`. `lost` is said
 * only of two things: the lock key is not on this phone (as after a restore, which brings the files and
 * not the key), or the AES key it opened opens none of the secrets. Anything else that stops the reading
 * is `failed`: a key store that did not answer may well do so next time.
 */
class MagicSecrets(private val prefsFolder: File, private val unwrap: (ByteArray) -> SecretKey) {
    fun read(): MagicAnswer {
        val stored = try {
            entriesOf(File(prefsFolder, VALUES_FILE)) ?: return MagicAnswer("none")
        } catch (e: Exception) {
            return MagicAnswer("failed")
        }
        // Nothing of the wallets to read: no Keystore access at all (a phone that never had Magic).
        if (SECRET_KEYS.none { (ENTRY_PREFIX + it) in stored }) return MagicAnswer("none")
        // A cipher other than the defaults would need a different reading: say it cannot be read, never guess.
        if (stored[ALGORITHM_KEY].let { it != null && it != DEFAULT_KEY_ALGORITHM } ||
            stored[ALGORITHM_STORAGE].let { it != null && it != DEFAULT_STORAGE_ALGORITHM }
        ) return MagicAnswer("failed")

        val aes = try {
            val wrapped = entriesOf(File(prefsFolder, KEY_FILE))?.get(AES_KEY_ENTRY) ?: return MagicAnswer("failed")
            unwrap(Base64.getMimeDecoder().decode(wrapped))
        } catch (e: NoLockKey) {
            return MagicAnswer("lost")
        } catch (e: Exception) {
            return MagicAnswer("failed")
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
            // Only a key that will not open is said: without its name a wallet is still moved.
            if (plain != null) values[name] = plain else if (name in SECRET_KEYS) unreadable.add(name)
        }
        // A key that opens none of the secrets is not Magic's key (or not one that fits its data).
        return if (SECRET_KEYS.none { it in values }) MagicAnswer("lost") else MagicAnswer("found", values, unreadable)
    }

    private fun decrypt(key: SecretKey, text: String): String {
        val bytes = Base64.getMimeDecoder().decode(text)
        if (bytes.size < IV_BYTES + 16) throw GeneralSecurityException("value too short")
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(Cipher.DECRYPT_MODE, key, IvParameterSpec(bytes, 0, IV_BYTES))
        val plain = cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES)
        // A wrong key can still end in valid padding; its text is then not UTF-8.
        return try {
            Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(plain)).toString()
        } catch (e: CharacterCodingException) {
            throw GeneralSecurityException("not text")
        }
    }

    /**
     * Android saves preferences by renaming X.xml to X.xml.bak, writing X.xml and then deleting the .bak,
     * and a .bak it finds at the next load wins (SharedPreferencesImpl.loadFromDisk). Magic killed in
     * between, by the update itself for one, leaves the good copy there.
     */
    private fun asLoaded(file: File): File = File(file.path + ".bak").takeIf { it.exists() } ?: file

    /** Every `<string name=..>` directly under `<map>`; null when the file is not there. */
    private fun entriesOf(named: File): Map<String, String>? {
        val file = asLoaded(named)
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

        /** What is read: the secrets and the names given to wallets. */
        private val WANTED_KEYS = SECRET_KEYS + "walletNames"
    }
}

/** The key Magic locked its data with is not on this phone: the key store gives nothing under its alias. */
class NoLockKey : GeneralSecurityException("the key Magic locked its data with is not on this phone")

/**
 * Magic's lock key on the phone: the Keystore's RSA key under the alias the plugin made for this app id.
 *
 * Not there is getKey giving nothing. containsAlias is not asked: from Android 12 it also answers false for a
 * key store that did not answer, where getKey throws, and that is `failed`, to be tried again.
 */
object MagicKeystore {
    fun unwrapper(
        applicationId: String,
        keystore: () -> KeyStore = { KeyStore.getInstance("AndroidKeyStore").apply { load(null) } },
    ): (ByteArray) -> SecretKey = { wrapped ->
        val store = keystore()
        val alias = "$applicationId.FlutterSecureStoragePluginKey"
        val entry = store.getKey(alias, null) ?: throw NoLockKey()
        val key = entry as? PrivateKey ?: throw GeneralSecurityException("the key under Magic's alias is not a private key")
        // The same call as the plugin's (RSACipher18Implementation.unwrap).
        val cipher = Cipher.getInstance("RSA/ECB/PKCS1Padding", "AndroidKeyStoreBCWorkaround")
        cipher.init(Cipher.UNWRAP_MODE, key)
        cipher.unwrap(wrapped, "AES", Cipher.SECRET_KEY) as? SecretKey ?: throw GeneralSecurityException("not an AES key")
    }
}
