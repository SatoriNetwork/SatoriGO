package com.satori.wallet

import android.content.Context
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File

/** The app's data folder, where Magic's files are. */
internal fun Context.magicDataDir(): File = filesDir.parentFile ?: filesDir

/**
 * `MagicKeys` in src/platform/native.ts: Magic's keys, for the page to move into the wallet once
 * ([MagicKeys]). Magic's own files and lock key are only ever read.
 */
@CapacitorPlugin(name = "MagicKeys")
class MagicKeysPlugin : Plugin() {
    private val keys by lazy {
        MagicKeys(
            context.magicDataDir(),
            BlobFiles(context.magicCopiesFolder()),
            context.vaultCrypto(),
            MagicKeystore.unwrapper(context.packageName),
            MagicKeystore.lockKeyAsker(context.packageName),
        )
    }

    /** `{again?}` in; `{status: none | done | found | lost | failed, values?, unreadable?, copied?}` out. */
    @PluginMethod
    fun read(call: PluginCall) {
        val answer = try {
            keys.read(call.getBoolean("again", false) == true)
        } catch (e: Exception) {
            return call.resolve(JSObject().put("status", "failed"))
        }
        val result = JSObject().put("status", answer.status)
        if (answer.status == "found") {
            val values = JSObject()
            answer.values.forEach { (name, value) -> values.put(name, value) }
            result.put("values", values).put("unreadable", JSArray(answer.unreadable)).put("copied", answer.copied)
        }
        call.resolve(result)
    }

    /** `{status: none | kept | lost | failed}` out: the status and never a value. */
    @PluginMethod
    fun kept(call: PluginCall) {
        val status = try {
            keys.kept().status
        } catch (e: Exception) {
            "failed"
        }
        call.resolve(JSObject().put("status", status))
    }

    @PluginMethod
    fun finish(call: PluginCall) {
        try {
            keys.finish()
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not write down that the keys were moved", e)
        }
    }
}
