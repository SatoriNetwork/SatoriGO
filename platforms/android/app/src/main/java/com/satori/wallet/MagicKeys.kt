package com.satori.wallet

import java.io.File
import javax.crypto.SecretKey

/** What [MagicKeys.read] tells the page: [status] is none, done, found, lost or failed. [copied] is false
 *  while the copies of Magic's channels and multisigs are not all made. */
class MagicAnswer(
    val status: String,
    val values: Map<String, String> = emptyMap(),
    val unreadable: List<String> = emptyList(),
    val copied: Boolean = true,
)

/**
 * Magic's keys, for the page to move into the wallet once. Magic was the app on this id before the
 * update, so its files are in this app's own data folder ([dataDir]). Nothing there is ever written,
 * moved or deleted: [MagicSecrets] reads the secure storage and [MagicPrefs] the plain preferences,
 * both only to read.
 *
 * Channels, multisigs and their half-signed transactions hold coins, so they are copied, sealed with
 * the vault's key, into a folder of their own ([copies]), where [MagicRecords] reads them; a copy
 * that exists is never replaced. The keys do not wait for that copy: one that cannot be made is tried
 * again at the next [read]. The page asks for the keys in [read] and says it is finished with
 * [finish], which leaves a marker so the question is not asked again (no Keystore access after it).
 */
class MagicKeys(
    private val dataDir: File,
    private val copies: BlobFiles,
    private val crypto: VaultCrypto,
    private val unwrap: (ByteArray) -> SecretKey,
) {
    fun read(): MagicAnswer {
        if (copies.has(DONE)) return MagicAnswer("done")
        val copied = runCatching { copyPlainData() }.isSuccess
        val keys = MagicSecrets(File(dataDir, "shared_prefs"), unwrap).read()
        return MagicAnswer(keys.status, keys.values, keys.unreadable, copied)
    }

    /** Everything Magic held is in, whether or not the page had anything to show: do not offer the move again. */
    fun finish() = copies.write(DONE, "1".toByteArray())

    private fun copyPlainData() {
        val all = MagicPrefs.strings(File(dataDir, "files/datastore/FlutterSharedPreferences.preferences_pb"))
        for ((name, text) in all) {
            if (COPIED_PREFIXES.none { name.startsWith(it) } || copies.has(name)) continue
            copies.write(name, crypto.seal(name, text.toByteArray(Charsets.UTF_8)))
        }
    }

    companion object {
        /** Where the copies are, under the app's files. */
        const val COPIES_FOLDER = "magic-copy"

        /** A name no Magic key can have: names in the folder are Magic's own. */
        private const val DONE = ".done"
        val COPIED_PREFIXES = listOf("channels:", "multisigs:", "multisigTransactions:")
    }
}
