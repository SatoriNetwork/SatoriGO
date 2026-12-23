package com.satori.wallet

import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import java.io.File
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runBlocking

/**
 * What `flutter_secure_storage` 9.2.4 leaves in an app's `shared_prefs`, made the way the plugin makes
 * it: a 16-byte AES key wrapped by an RSA key (RSA/ECB/PKCS1Padding), each value iv(16) + AES/CBC/PKCS7,
 * Base64 as android.util.Base64.DEFAULT writes it (a line break every 76 characters and one at the end),
 * in the XML Android's SharedPreferences writes (a newline as `&#10;`).
 */
class MagicFixture(val prefs: File) {
    val rsa: KeyPair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
    val aes: SecretKey = SecretKeySpec(ByteArray(16) { (it + 1).toByte() }, "AES")

    /** Magic's lock key as the phone's Keystore would give it back from the wrapped bytes. */
    val unwrap: (ByteArray) -> SecretKey = { unwrapWith(rsa, it) }

    fun write(values: Map<String, String>, extraEntries: Map<String, String> = emptyMap(), key: SecretKey = aes) {
        prefs.mkdirs()
        val plain = LinkedHashMap<String, String>(extraEntries)
        values.forEach { (name, value) -> plain[MagicSecrets.ENTRY_PREFIX + name] = encrypt(key, value) }
        File(prefs, MagicSecrets.VALUES_FILE).writeText(xml(plain))
        writeKeyFile()
    }

    fun writeKeyFile() {
        val wrap = Cipher.getInstance("RSA/ECB/PKCS1Padding").apply { init(Cipher.WRAP_MODE, rsa.public) }
        val wrapped = Base64.getMimeEncoder(76, "\n".toByteArray()).encodeToString(wrap.wrap(aes)) + "\n"
        File(prefs, MagicSecrets.KEY_FILE).writeText(xml(mapOf(MagicSecrets.AES_KEY_ENTRY to wrapped)))
    }

    fun encrypt(key: SecretKey, text: String): String {
        val iv = ByteArray(16) { (200 - it).toByte() }
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding").apply { init(Cipher.ENCRYPT_MODE, key, IvParameterSpec(iv)) }
        return Base64.getMimeEncoder(76, "\n".toByteArray()).encodeToString(iv + cipher.doFinal(text.toByteArray())) + "\n"
    }

    private fun xml(entries: Map<String, String>): String =
        "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n" +
            entries.entries.joinToString("") { (name, value) -> "    <string name=\"$name\">${value.replace("\n", "&#10;")}</string>\n" } +
            "</map>\n"

    companion object {
        fun unwrapWith(pair: KeyPair, wrapped: ByteArray): SecretKey =
            Cipher.getInstance("RSA/ECB/PKCS1Padding").run {
                init(Cipher.UNWRAP_MODE, pair.private)
                unwrap(wrapped, "AES", Cipher.SECRET_KEY) as SecretKey
            }

        /**
         * Magic's plain preferences as `shared_preferences_android` writes them: AndroidX DataStore itself, under [dataDir].
         *
         * A DataStore lets go of its file when its scope's job has ended, which is later than the cancel while
         * anything of it still runs. So it runs on the caller's thread and is waited for: the next write to the
         * same file never finds it held.
         */
        fun writeDataStore(dataDir: File, entries: Map<String, String>): File =
            writeDataStore(dataDir) { entries.forEach { (k, v) -> this[stringPreferencesKey(k)] = v } }

        fun writeDataStore(dataDir: File, write: MutablePreferences.() -> Unit): File = runBlocking {
            val file = File(dataDir, "files/datastore/FlutterSharedPreferences.preferences_pb")
            val job = SupervisorJob()
            try {
                PreferenceDataStoreFactory.create(scope = CoroutineScope(coroutineContext + job)) { file }.edit { it.write() }
            } finally {
                job.cancelAndJoin()
            }
            file
        }

        /** A disk that refuses [name] in [copies]: a folder stands where its file is first written. */
        fun refuse(copies: File, name: String): File =
            File(copies, name.toByteArray().joinToString("") { "%02x".format(it) } + ".tmp").apply { mkdirs() }

        /** Magic's preferences as a file that does not parse: an entry said to be longer than what follows. */
        fun damageDataStore(dataDir: File) {
            val file = File(dataDir, "files/datastore/FlutterSharedPreferences.preferences_pb")
            file.parentFile!!.mkdirs()
            file.writeBytes(byteArrayOf(0x0a, 0x7f, 1))
        }

        /** The bytes of every file under [folder] by path, to see that a read changed nothing. */
        fun snapshot(folder: File): Map<String, String> =
            folder.walkTopDown().filter { it.isFile }.associate {
                it.relativeTo(folder).path to
                    MessageDigest.getInstance("SHA-256").digest(it.readBytes()).joinToString("") { b -> "%02x".format(b) } + "@" + it.lastModified()
            } + folder.walkTopDown().filter { it.isDirectory }.associate { it.relativeTo(folder).path + "/" to "dir" }
    }
}
