package com.satori.wallet

import java.io.File

/**
 * The copies [MagicKeys] sealed of Magic's channels, multisigs and their waiting transactions, opened
 * for the page (src/services/magicRecords.ts), before and after the keys' move is over. They are only
 * ever read: a copy that will not open (a phone restored from a backup has the file and not the key)
 * is named as unreadable and left as it is. So is a list of Magic's there is no copy of, in Magic's
 * files under [dataDir], which are only read too: it can be the only way to that money.
 */
class MagicRecords(private val dataDir: File, private val copies: BlobFiles, private val crypto: VaultCrypto) {
    /** [values]: the JSON Magic wrote, by Magic's name for it. [unreadable]: the names that would not open or have no
     *  copy. A kind alone (`channels`) is every list of that kind: Magic's preferences cannot be read, so which chains
     *  it kept one of is not known. */
    class Answer(val values: Map<String, String>, val unreadable: List<String>)

    fun read(): Answer {
        val values = LinkedHashMap<String, String>()
        val unreadable = ArrayList<String>()
        for (name in copies.keys()) {
            if (!MagicKeys.isList(name)) continue
            try {
                values[name] = String(crypto.open(name, copies.read(name)!!), Charsets.UTF_8)
            } catch (e: Exception) {
                unreadable.add(name)
            }
        }
        try {
            // A list with nothing in it is nothing to miss.
            unreadable.addAll(MagicKeys.uncopied(dataDir, copies).filterValues { it != "" && it != "{}" }.keys)
        } catch (e: Exception) {
            unreadable.addAll(MagicKeys.KINDS)
        }
        return Answer(values, unreadable)
    }
}
