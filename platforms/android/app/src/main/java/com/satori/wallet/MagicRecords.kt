package com.satori.wallet

/**
 * The copies [MagicKeys] sealed of Magic's channels, multisigs and their waiting transactions, opened
 * for the page (src/services/magicRecords.ts), before and after the keys' move is over. They are only
 * ever read: a copy that will not open (a phone restored from a backup has the file and not the key)
 * is named as unreadable and left as it is.
 */
class MagicRecords(private val copies: BlobFiles, private val crypto: VaultCrypto) {
    /** [values]: the JSON Magic wrote, by Magic's name for it. [unreadable]: the names that would not open. */
    class Answer(val values: Map<String, String>, val unreadable: List<String>)

    fun read(): Answer {
        val values = LinkedHashMap<String, String>()
        val unreadable = ArrayList<String>()
        for (name in copies.keys()) {
            if (MagicKeys.COPIED_PREFIXES.none { name.startsWith(it) }) continue
            try {
                values[name] = String(crypto.open(name, copies.read(name)!!), Charsets.UTF_8)
            } catch (e: Exception) {
                unreadable.add(name)
            }
        }
        return Answer(values, unreadable)
    }
}
