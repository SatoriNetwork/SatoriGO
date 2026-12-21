package com.satori.wallet

import java.io.File
import java.util.UUID

/**
 * The text files the wallet hands to the share sheet (the encrypted backup, the transactions CSV),
 * kept in the app's cache for as long as another app may still read them. Each file sits in its own
 * folder under [root]; a folder is removed with the next share or the next start once it is older
 * than [maxAgeMs], the nearest Android has to iOS deleting the copy when its sheet closes.
 */
class SharedFiles(private val root: File, private val now: () -> Long = System::currentTimeMillis) {
    /** Writes `text` as `fileName` and answers the file, or throws for a name that is not a plain file name. */
    fun write(fileName: String, text: String): File {
        require(fileName.isNotEmpty() && fileName != "." && fileName != ".." && fileName.none { it == '/' || it == '\\' || it == '\u0000' }) {
            "Must provide a plain file name"
        }
        prune()
        val folder = File(root, UUID.randomUUID().toString()).also { it.mkdirs() }
        return File(folder, fileName).also { it.writeText(text, Charsets.UTF_8) }
    }

    fun prune() {
        val limit = now() - maxAgeMs
        (root.listFiles() ?: emptyArray()).filter { it.lastModified() < limit }.forEach { it.deleteRecursively() }
    }

    companion object {
        const val maxAgeMs = 60 * 60 * 1000L

        fun mimeType(fileName: String): String = when (fileName.substringAfterLast('.', "").lowercase()) {
            "json" -> "application/json"
            "csv" -> "text/csv"
            else -> "text/plain"
        }
    }
}
