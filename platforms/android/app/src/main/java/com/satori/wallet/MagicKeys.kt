package com.satori.wallet

import java.io.File
import javax.crypto.SecretKey

/** What [MagicKeys.read] tells the page: [status] is none, done, found, lost or failed. [copied] is false
 *  while the copies of Magic's channels and multisigs are not all made. [MagicKeys.kept] answers none, kept,
 *  lost or failed, and nothing else. */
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
 * again at the next [read], and until it is made [MagicRecords] names its list as one it cannot give. The page asks for the keys in [read] and says it is finished with
 * [finish], which leaves a marker so the question is not asked again (no Keystore access in [read] after it),
 * until the person asks for the keys once more. A page that only asks whether there are keys asks [kept].
 */
class MagicKeys(
    private val dataDir: File,
    private val copies: BlobFiles,
    private val crypto: VaultCrypto,
    private val unwrap: (ByteArray) -> SecretKey,
    private val askLockKey: () -> Unit,
) {
    /** [again]: the person asked for them once more, so the marker does not end it. It stays. */
    fun read(again: Boolean = false): MagicAnswer {
        if (!again && copies.has(DONE)) return MagicAnswer("done")
        val copied = runCatching { copyPlainData() }.getOrDefault(false)
        val keys = secrets().read()
        return MagicAnswer(keys.status, keys.values, keys.unreadable, copied)
    }

    /**
     * Whether Magic's keys are on this phone and can be opened: [MagicSecrets.kept]. Nothing is opened, copied or written.
     * The marker is not looked at: it says the move is over, not that there was ever anything to move.
     */
    fun kept(): MagicAnswer = secrets().kept(askLockKey)

    private fun secrets() = MagicSecrets(File(dataDir, "shared_prefs"), unwrap)

    /** Everything Magic held is in, whether or not the page had anything to show: do not offer the move again. */
    fun finish() = copies.write(DONE, "1".toByteArray())

    /** Each list by itself: one that cannot be sealed or written does not stop the others. False when one was not copied. */
    private fun copyPlainData(): Boolean =
        uncopied(dataDir, copies)
            .map { (name, text) -> runCatching { copies.write(name, crypto.seal(name, text.toByteArray(Charsets.UTF_8))) }.isSuccess }
            .all { it }

    companion object {
        /** Where the copies are, under the app's files. */
        const val COPIES_FOLDER = "magic-copy"

        /** A name no Magic key can have: names in the folder are Magic's own. */
        private const val DONE = ".done"

        /** Magic's plain preferences, under the app's data folder. */
        private const val PREFERENCES = "files/datastore/FlutterSharedPreferences.preferences_pb"
        private val COPIED_PREFIXES = listOf("channels:", "multisigs:", "multisigTransactions:")

        /** The kinds of list, for when Magic's preferences cannot say which lists there are. */
        val KINDS = COPIED_PREFIXES.map { it.removeSuffix(":") }

        fun isList(name: String) = COPIED_PREFIXES.any { name.startsWith(it) }

        /**
         * Magic's lists that [copies] has no copy of yet: Magic's name for each, and its text. None once the move is over,
         * when Magic's file is not looked at again. Throws when that file is there and cannot be read.
         */
        fun uncopied(dataDir: File, copies: BlobFiles): Map<String, String> =
            if (copies.has(DONE)) emptyMap()
            else MagicPrefs.strings(File(dataDir, PREFERENCES)).filter { (name, _) -> isList(name) && !copies.has(name) }
    }
}
