package com.satori.wallet

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File

/**
 * The vault, as `SecureVault` in src/platform/native.ts: the wallet's ENCRYPTED vault and the app's
 * secure settings, sealed with a key in the Android Keystore ([VaultFiles]), in the app's private
 * folder. That folder is off cloud backup and device transfer (res/xml/data_extraction_rules.xml),
 * and the Keystore key would not travel with it anyway.
 *
 * A read that fails rejects; only a missing entry answers null.
 *
 * Unlock by fingerprint or face is not on Android yet: `biometry` says there is none, and the web
 * side then offers nothing.
 */
@CapacitorPlugin(name = "SecureVault")
class SecureVaultPlugin : Plugin() {
    private val files by lazy { VaultFiles(File(context.filesDir, "vault"), VaultCrypto(KeystoreKey::get)) }

    @PluginMethod
    fun get(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Must provide a key")
        try {
            call.resolve(JSObject().put("value", files.get(key) ?: JSObject.NULL))
        } catch (e: Exception) {
            call.reject("Could not read the vault entry", e)
        }
    }

    @PluginMethod
    fun set(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Must provide a key")
        val value = call.getString("value") ?: return call.reject("Must provide a value")
        try {
            files.set(key, value)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not store the vault entry", e)
        }
    }

    @PluginMethod
    fun remove(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Must provide a key")
        try {
            files.remove(key)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not remove the vault entry", e)
        }
    }

    @PluginMethod
    fun keys(call: PluginCall) {
        try {
            call.resolve(JSObject().put("keys", JSArray(files.keys())))
        } catch (e: Exception) {
            call.reject("Could not list the vault", e)
        }
    }

    @PluginMethod
    fun biometry(call: PluginCall) = call.resolve(JSObject().put("type", "none"))

    @PluginMethod
    fun setBiometric(call: PluginCall) = call.reject("This phone build has no biometric unlock")

    @PluginMethod
    fun hasBiometric(call: PluginCall) = call.resolve(JSObject().put("exists", false))

    @PluginMethod
    fun getBiometric(call: PluginCall) = call.resolve(JSObject().put("value", JSObject.NULL).put("outcome", "gone"))

    @PluginMethod
    fun removeAllBiometric(call: PluginCall) = call.resolve()
}
