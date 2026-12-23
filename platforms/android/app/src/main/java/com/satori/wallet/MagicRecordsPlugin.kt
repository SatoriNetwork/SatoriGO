package com.satori.wallet

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File

/** `MagicRecords` in src/platform/native.ts: what Magic kept of channels and multisigs ([MagicRecords]). */
@CapacitorPlugin(name = "MagicRecords")
class MagicRecordsPlugin : Plugin() {
    /** `{values: {name: json}, unreadable: [name]}`. */
    @PluginMethod
    fun read(call: PluginCall) {
        val answer = try {
            MagicRecords(context.magicDataDir(), BlobFiles(File(context.filesDir, MagicKeys.COPIES_FOLDER)), VaultCrypto(KeystoreKey::get)).read()
        } catch (e: Exception) {
            return call.reject("Could not read what Magic kept", e)
        }
        val values = JSObject()
        answer.values.forEach { (name, value) -> values.put(name, value) }
        call.resolve(JSObject().put("values", values).put("unreadable", JSArray(answer.unreadable)))
    }
}
