package com.satori.wallet

import java.io.File
import javax.crypto.SecretKey

/** What [MagicKeys.read] tells the page: [status] is none, done, found, lost or failed. */
class MagicAnswer(val status: String, val values: Map<String, String> = emptyMap(), val unreadable: List<String> = emptyList())

/**
 * Magic's keys, for the page to move into the wallet once. Magic was the app on this id before the
 * update, so its files are in this app's own data folder ([dataDir]). Nothing there is ever written,
 * moved or deleted: [MagicSecrets] reads the secure storage and [MagicPrefs] the plain preferences,
 * both only to read.
 *
 * Channels, multisigs and their half-signed transactions hold coins and have no place in the wallet
 * yet, so they are copied, sealed with the vault's key, into a folder of their own ([copies]); a copy
 * that exists is never replaced. The page asks for the keys in [read] and says it is finished with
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
        try {
            copyPlainData()
        } catch (e: Exception) {
            return MagicAnswer("failed")
        }
        return when (val read = MagicSecrets(File(dataDir, "shared_prefs"), unwrap).read()) {
            is MagicRead.None -> MagicAnswer("none")
            is MagicRead.Lost -> MagicAnswer("lost")
            is MagicRead.Failed -> MagicAnswer("failed")
            is MagicRead.Found -> MagicAnswer("found", read.values, read.unreadable)
        }
    }

    /** The page has shown what it moved and the person went on: do not offer it again. */
    fun finish() = copies.write(DONE, "1".toByteArray())

    private fun copyPlainData() {
        val all = MagicPrefs.strings(File(dataDir, "files/datastore/FlutterSharedPreferences.preferences_pb"))
        for ((name, text) in all) {
            if (COPIED_PREFIXES.none { name.startsWith(it) } || copies.has(name)) continue
            copies.write(name, crypto.seal(name, text.toByteArray(Charsets.UTF_8)))
        }
    }

    companion object {
        /** A name no Magic key can have: names in the folder are Magic's own. */
        private const val DONE = ".done"
        private val COPIED_PREFIXES = listOf("channels:", "multisigs:", "multisigTransactions:")
    }
}
