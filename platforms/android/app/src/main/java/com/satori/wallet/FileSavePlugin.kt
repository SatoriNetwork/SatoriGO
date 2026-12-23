package com.satori.wallet

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.database.Cursor
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.IOException
import java.io.OutputStream

/**
 * Saving a file from the wallet, as `FileShare` in src/platform/native.ts (the iPhone's name for it,
 * where it is a share sheet). A web view cannot download one, so the page hands the text here and
 * the person says where it goes in the system's save dialog: the phone's folders, Drive. Unlike a
 * share sheet, the dialog answers whether and where, and [FileSave] has the rules of what follows.
 */
@CapacitorPlugin(name = "FileShare")
class FileSavePlugin : Plugin() {
    // What waits for the dialog, in memory only: never in the state Android keeps meanwhile.
    private var waiting: String? = null

    @PluginMethod
    fun share(call: PluginCall) {
        val fileName = call.getString("fileName") ?: return call.reject("Must provide a plain file name")
        waiting = call.getString("text") ?: return call.reject("Must provide text")
        // Capacitor writes a waiting call's arguments into that state.
        call.data.remove("text")
        val create = Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(FileSave.mimeType(fileName))
            .putExtra(Intent.EXTRA_TITLE, fileName)
        try {
            startActivityForResult(call, create, "chosen")
        } catch (e: ActivityNotFoundException) {
            waiting = null
            call.reject("This phone has nothing to choose a place for a file with")
        }
    }

    // `call` is null, or one the page no longer waits for, when Android killed the app meanwhile.
    @ActivityCallback
    private fun chosen(call: PluginCall?, result: ActivityResult) {
        val uri = result.data?.data?.takeIf { result.resultCode == Activity.RESULT_OK }
        val text = waiting
        waiting = null
        // Off the main thread: a place like Drive can take its time.
        bridge.execute {
            try {
                val chosen = uri?.let(::document)
                val completed = FileSave.finish(chosen, text)
                val answer = JSObject().put("completed", completed)
                // Left out of the answer when null.
                if (completed) answer.put("name", chosen?.let(FileSave::nameOf))
                call?.resolve(answer)
            } catch (e: Exception) {
                call?.reject("Could not write the file: ${e.message}")
            }
        }
    }

    private fun document(uri: Uri) = object : FileSave.Document {
        private val resolver = context.contentResolver

        override fun size(): Long? = said(OpenableColumns.SIZE) { it.getLong(0) }

        override fun name(): String? = said(OpenableColumns.DISPLAY_NAME) { it.getString(0) }

        /** One thing the place says of the document, or null when it does not say. */
        private fun <T> said(column: String, read: (Cursor) -> T): T? =
            resolver.query(uri, arrayOf(column), null, null, null)?.use {
                if (it.moveToFirst() && !it.isNull(0)) read(it) else null
            }

        // "wt": a plain "w" may leave the end of a longer file that is being replaced.
        override fun open(): OutputStream =
            resolver.openOutputStream(uri, "wt") ?: throw IOException("The place chosen cannot be written to")

        override fun delete() {
            DocumentsContract.deleteDocument(resolver, uri)
        }
    }
}
