package com.satori.wallet

import java.io.IOException
import java.io.OutputStream

/**
 * Saving a text file the wallet made (the encrypted backup, the transactions CSV) where the person
 * said in the system's save dialog: the rules of it, without Android.
 */
object FileSave {
    /** The document the dialog answered with, as the plugin reaches it (FileSavePlugin.kt). */
    interface Document {
        /** Its size, or null when the place does not say. */
        fun size(): Long?

        /** What the place calls it, or null when it does not say. */
        fun name(): String?

        /** A stream that replaces what it has in it. */
        fun open(): OutputStream

        fun delete()
    }

    /**
     * What the page is told as `completed`: true once every byte is written and the stream closed,
     * false when the dialog was closed with nothing chosen (`chosen` null). Anything else throws, and
     * takes away what would be left looking like the file, if the place lets us: the half written
     * one, or the empty one the dialog made. A file never opened goes only if it is known to be
     * empty: any other may be one the person chose to replace, an older backup perhaps.
     *
     * `text` is null when Android killed the app while the dialog was up.
     */
    fun finish(chosen: Document?, text: String?): Boolean {
        if (chosen == null) return false
        val empty = runCatching { chosen.size() == 0L }.getOrDefault(false)
        var opened = false
        try {
            val bytes = (text ?: throw IOException("The app was closed while the place was being chosen"))
                .toByteArray(Charsets.UTF_8)
            chosen.open().use {
                opened = true
                it.write(bytes)
            }
            return true
        } catch (e: Exception) {
            if (opened || empty) runCatching { chosen.delete() }
            throw e
        }
    }

    /**
     * The name to tell the person a saved file by, which need not be the one asked: the dialog makes
     * "backup (1).json" beside a "backup.json" already there, and they can type their own. Null when
     * the place does not say, or cannot be asked: the file is saved all the same.
     */
    fun nameOf(saved: Document): String? = runCatching { saved.name() }.getOrNull()?.takeIf { it.isNotBlank() }

    fun mimeType(fileName: String): String = when (fileName.substringAfterLast('.', "").lowercase()) {
        "json" -> "application/json"
        // Android's own name for it, not "text/csv": asked that, the save dialog greys out the .csv
        // files already there, and none can be picked to replace.
        "csv" -> "text/comma-separated-values"
        else -> "text/plain"
    }
}
