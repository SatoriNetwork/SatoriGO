package com.satori.wallet

import java.io.File
import java.io.FileOutputStream
import java.io.IOException

/**
 * Bytes under names, one file per name in a folder of the app's private storage. [VaultFiles] seals
 * what it keeps here, [BiometricVault] wraps it; this holds only what the disk needs: a name that
 * cannot reach outside the folder, and a write that leaves the old value or the new, never half.
 */
class BlobFiles(
    private val folder: File,
    private val toDisk: (FileOutputStream) -> Unit = { it.fd.sync() },
) {
    /** Null only when nothing is stored under [name]; a file that cannot be read throws. */
    fun read(name: String): ByteArray? {
        val file = fileOf(name)
        return if (file.exists()) file.readBytes() else null
    }

    fun has(name: String): Boolean = fileOf(name).exists()

    /** No entry that [counts], for certain: a folder that is there and cannot be listed may hold one. */
    fun holdsNothing(counts: (String) -> Boolean = { true }): Boolean =
        !(folder.exists() && folder.listFiles() == null) && keys().none(counts)

    /** Written beside the entry, forced to the disk ([toDisk]) and renamed over it. */
    fun write(name: String, bytes: ByteArray) {
        folder.mkdirs()
        val target = fileOf(name)
        val temp = File(folder, target.name + TEMP)
        FileOutputStream(temp).use {
            it.write(bytes)
            toDisk(it)
        }
        if (!temp.renameTo(target)) {
            temp.delete()
            throw IOException("could not store the entry")
        }
    }

    /** The entry, and the copy a cut [write] of it left beside it. */
    fun remove(name: String) {
        val file = fileOf(name)
        for (each in listOf(File(folder, file.name + TEMP), file)) {
            if (each.exists() && !each.delete()) throw IOException("could not remove the entry")
        }
    }

    fun keys(): List<String> = names(folder.listFiles() ?: emptyArray())

    /** [keys], for a reader to whom "could not list" must never look like "nothing there": that throws. */
    fun keysForCertain(): List<String> =
        names(folder.listFiles() ?: if (folder.exists()) throw IOException("could not list the entries") else emptyArray())

    private fun names(files: Array<File>) = files.filter { it.isFile }.mapNotNull { decodeName(it.name) }.sorted()

    // A name becomes hex, so no name can reach outside the folder.
    private fun fileOf(name: String) = File(folder, name.toByteArray(Charsets.UTF_8).joinToString("") { "%02x".format(it) })

    private fun decodeName(file: String): String? =
        if (file.isEmpty() || file.length % 2 != 0 || !file.all { it in "0123456789abcdef" }) null
        else String(ByteArray(file.length / 2) { file.substring(it * 2, it * 2 + 2).toInt(16).toByte() }, Charsets.UTF_8)

    internal companion object {
        /** What ends the name of an entry still being written. */
        const val TEMP = ".tmp"
    }
}
