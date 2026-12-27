package com.satori.wallet.satorinative

import android.content.Context
import com.satori.wallet.BlobFiles
import com.satori.wallet.KeystoreKey
import com.satori.wallet.VaultCrypto
import com.satori.wallet.VaultFiles
import java.io.File
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

/**
 * The Satori keys of the accounts Satori is on for: one sealed file an account, named by its address (in lower case, so
 * an account has one however it is written), under a Keystore key of their own with no password over them, as a job reads
 * them with the app closed. An entry holds the account's two Satori keys and the alias's link: no words, no wallet key, no
 * password. The wallet writes them (SatoriKeysPlugin), the Satori section reads them (SatoriKeysModule).
 *
 * Only an address names an entry: anything else is refused, so nothing else on the phone can be reached through here.
 * A read that fails throws. Only "this account has no entry" answers null.
 */
class SatoriKeysStore(private val folder: File, crypto: VaultCrypto) {
    private val files = VaultFiles(folder, crypto)
    private val blobs = BlobFiles(folder)

    /** Satori is turned on for an account: its entry, in place of any it had. Only the fields named here are kept. */
    fun put(given: JSONObject) {
        val name = fileName(given.opt("address"))
        val link = requireNotNull(given.opt("link") as? JSONObject) { "no link" }
        val created = given.opt("created")
        require((created is Int || created is Long) && (created as Number).toLong() > 0) { "no time of the link" }
        val entry = JSONObject()
            .put("v", 1)
            .put("address", given.getString("address"))
            .put("name", requireNotNull(given.opt("name") as? String) { "no name" })
            .put("alias", key(given, "alias"))
            .put("nostr", key(given, "nostr"))
            .put("link", JSONObject().put("message", words(link, "message")).put("signature", words(link, "signature")))
            .put("created", created)
        files.set(name, entry.toString())
    }

    /** The account's entry as JSON text, or null: Satori is off for it. */
    fun read(address: String): String? {
        val name = fileName(address)
        return if (name in list()) files.get(name) else null
    }

    /** `[{address, name}]` as JSON text, the account turned on last first (each time signs a new link, at [put]'s `created`). */
    fun accounts(): String = JSONArray(
        list()
            .mapNotNull { files.get(it) }
            .map(::JSONObject)
            .sortedByDescending { it.getLong("created") }
            .map { JSONObject().put("address", it.getString("address")).put("name", it.getString("name")) },
    ).toString()

    /** The addresses that are on, in lower case. It opens nothing, so it answers with the key store silent too. */
    fun list(): List<String> = blobs.keysForCertain()

    fun remove(address: String) = files.remove(fileName(address))

    /**
     * The entries of accounts that are not among [addresses] (the wallet's) go, and what every cut write left: a sealed
     * copy of keys that nothing reads. An empty list removes nothing: a read of the wallets that failed must not wipe
     * them. A reset is [removeAll].
     */
    fun keep(addresses: List<Any?>) {
        val kept = addresses.map(::fileName).toSet()
        if (kept.isEmpty()) return
        list().filterNot(kept::contains).forEach(files::remove)
        // A cut write with no entry beside it is under no name that list() gives.
        for (cut in folder.listFiles { file -> file.name.endsWith(BlobFiles.TEMP) }.orEmpty()) {
            if (!cut.delete()) throw IOException("could not remove the Satori keys")
        }
    }

    fun removeAll() {
        if (!folder.deleteRecursively()) throw IOException("could not remove the Satori keys")
    }

    private fun fileName(address: Any?): String {
        require(address is String && ADDRESS.matches(address)) { "not an account's address" }
        return address.lowercase()
    }

    // The refusals name the field alone: what was given may be a key.
    private fun key(given: JSONObject, field: String) =
        requireNotNull((given.opt(field) as? String)?.takeIf(KEY::matches)) { "no $field key" }

    private fun words(link: JSONObject, field: String) =
        requireNotNull((link.opt(field) as? String)?.takeIf(String::isNotEmpty)) { "no $field in the link" }

    private companion object {
        val ADDRESS = Regex("0x[0-9a-fA-F]{40}")
        val KEY = Regex("[0-9a-f]{64}")
    }
}

internal fun Context.satoriKeys(): SatoriKeysStore {
    val folder = File(filesDir, "satori-keys")
    return SatoriKeysStore(folder, VaultCrypto(KeystoreKey.satoriKeys(folder)))
}
