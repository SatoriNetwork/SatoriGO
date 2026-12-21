package com.satori.wallet

import android.content.Intent
import androidx.core.content.FileProvider
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File

/**
 * Saving a file from the wallet, as `FileShare` in src/platform/native.ts. A web view cannot
 * download one, so the page hands the text here, it is written to the app's cache and offered to
 * the system's share sheet, where the user picks Drive, Files, mail or another app.
 *
 * Android does not say whether the user saved or only closed the sheet, so `completed` is true once
 * the sheet is shown.
 */
@CapacitorPlugin(name = "FileShare")
class FileSharePlugin : Plugin() {
    private val shared by lazy { SharedFiles(File(context.cacheDir, "shared")) }

    override fun load() {
        shared.prune()
    }

    @PluginMethod
    fun share(call: PluginCall) {
        val fileName = call.getString("fileName") ?: return call.reject("Must provide a plain file name")
        val text = call.getString("text") ?: return call.reject("Must provide text")
        val file = try {
            shared.write(fileName, text)
        } catch (e: IllegalArgumentException) {
            return call.reject(e.message ?: "Must provide a plain file name")
        } catch (e: java.io.IOException) {
            return call.reject("Could not write the file: ${e.message}")
        }
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        val send = Intent(Intent.ACTION_SEND)
            .setType(SharedFiles.mimeType(fileName))
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        activity.runOnUiThread {
            try {
                activity.startActivity(Intent.createChooser(send, null))
                call.resolve(JSObject().put("completed", true))
            } catch (e: Exception) {
                call.reject("Could not open the share sheet: ${e.message}")
            }
        }
    }
}
