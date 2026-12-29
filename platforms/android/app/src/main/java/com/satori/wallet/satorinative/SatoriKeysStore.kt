package com.satori.wallet.satorinative

import android.content.Context
import com.satori.wallet.BlobFiles
import com.satori.wallet.KeystoreKey
import com.satori.wallet.VaultCrypto
import com.satori.wallet.VaultFiles
import java.io.File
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
class SatoriKeysStore(folder: File, crypto: VaultCrypto) {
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
            .put("link", signed(link))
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

    /** The wallet's name for the account, in the entry it has, written only where it differs. */
    fun rename(address: String, name: String) {
        val entry = JSONObject(read(address) ?: return)
        if (entry.getString("name") != name) files.set(fileName(address), entry.put("name", name).toString())
    }

    fun remove(address: String) = files.remove(fileName(address))

    /** The text of the link in the account's entry, which names its alias: all the wallet is given back of an entry. */
    fun link(address: String): String = entry(address).getJSONObject("link").getString("message")

    /** A fresh link the account signed, in place of the one in its entry. */
    fun relink(address: String, link: JSONObject) {
        files.set(fileName(address), entry(address).put("link", signed(link)).toString())
    }

    private fun entry(address: String) = JSONObject(requireNotNull(read(address)) { "Satori is off for the account" })

    private fun fileName(address: Any?): String {
        require(address is String && ADDRESS.matches(address)) { "not an account's address" }
        return address.lowercase()
    }

    // The refusals name the field alone: what was given may be a key.
    private fun key(given: JSONObject, field: String) =
        requireNotNull((given.opt(field) as? String)?.takeIf(KEY::matches)) { "no $field key" }

    private fun words(link: JSONObject, field: String) =
        requireNotNull((link.opt(field) as? String)?.takeIf(String::isNotEmpty)) { "no $field in the link" }

    /** A link as an entry holds it: these two, and nothing else that came with them. */
    private fun signed(link: JSONObject) =
        JSONObject().put("message", words(link, "message")).put("signature", words(link, "signature"))

    private companion object {
        val ADDRESS = Regex("0x[0-9a-fA-F]{40}")
        val KEY = Regex("[0-9a-f]{64}")
    }
}

internal fun Context.satoriKeys(): SatoriKeysStore {
    val folder = File(filesDir, "satori-keys")
    return SatoriKeysStore(folder, VaultCrypto(KeystoreKey.satoriKeys(folder)))
}
