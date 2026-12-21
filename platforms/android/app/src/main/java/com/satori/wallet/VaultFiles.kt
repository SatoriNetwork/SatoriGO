package com.satori.wallet

import java.io.File
import java.io.IOException

/**
 * The vault's entries as sealed files in the app's private folder, one file per name.
 *
 * The rule the web side depends on (StringStore in src/platform/types.ts): a read that FAILS
 * throws. Only "nothing is stored under this name" answers null. Mistaking one for the other would
 * offer onboarding over a wallet that is still there.
 */
class VaultFiles(private val folder: File, private val crypto: VaultCrypto) {
    fun get(name: String): String? {
        val file = fileOf(name)
        if (!file.exists()) return null
        return String(crypto.open(name, file.readBytes()), Charsets.UTF_8)
    }

    /** Written beside the entry and renamed over it, so a crash leaves the old value or the new, never half. */
    fun set(name: String, value: String) {
        folder.mkdirs()
        val target = fileOf(name)
        val temp = File(folder, target.name + TEMP)
        temp.writeBytes(crypto.seal(name, value.toByteArray(Charsets.UTF_8)))
        if (!temp.renameTo(target)) {
            temp.delete()
            throw IOException("could not store the vault entry")
        }
    }

    fun remove(name: String) {
        val file = fileOf(name)
        if (file.exists() && !file.delete()) throw IOException("could not remove the vault entry")
    }

    fun keys(): List<String> =
        (folder.listFiles() ?: emptyArray())
            .filter { it.isFile && !it.name.endsWith(TEMP) }
            .mapNotNull { decodeName(it.name) }
            .sorted()

    // A name becomes hex, so no name can reach outside the folder.
    private fun fileOf(name: String) = File(folder, name.toByteArray(Charsets.UTF_8).joinToString("") { "%02x".format(it) })

    private fun decodeName(file: String): String? =
        if (file.isEmpty() || file.length % 2 != 0 || !file.all { it in "0123456789abcdef" }) null
        else String(ByteArray(file.length / 2) { file.substring(it * 2, it * 2 + 2).toInt(16).toByte() }, Charsets.UTF_8)

    private companion object {
        const val TEMP = ".tmp"
    }
}
