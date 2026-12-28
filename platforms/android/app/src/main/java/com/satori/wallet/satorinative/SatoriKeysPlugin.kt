package com.satori.wallet.satorinative

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.satori.wallet.KeyNotThere

/**
 * The wallet's side of the Satori keys ([SatoriKeysStore]): it writes and removes them, and is never given one back.
 */
@CapacitorPlugin(name = "SatoriKeys")
class SatoriKeysPlugin : Plugin() {
    internal var open = { context.satoriKeys() }
    private val store by lazy { open() }

    /** Takes {address, name, alias, nostr, link: {message, signature}, created}. */
    @PluginMethod
    fun put(call: PluginCall) = attempt(call, "Your phone could not save this. Satori was not turned on. Try again.") {
        store.put(call.data)
        JSObject()
    }

    /** Takes {address, name}. */
    @PluginMethod
    fun rename(call: PluginCall) = attempt(call, "Your phone could not save the new name in Satori.") {
        val address = requireNotNull(call.getString("address")) { "no address" }
        store.rename(address, requireNotNull(call.getString("name")) { "no name" })
        JSObject()
    }

    /** Takes {address}. */
    @PluginMethod
    fun remove(call: PluginCall) = attempt(call, "Your phone could not turn Satori off. Try again.") {
        store.remove(requireNotNull(call.getString("address")) { "no address" })
        JSObject()
    }

    /** Answers {addresses}: the accounts Satori is on for, in lower case. */
    @PluginMethod
    fun list(call: PluginCall) = attempt(call, "Your phone could not read which accounts have Satori on. Try again.") {
        JSObject().put("addresses", JSArray(store.list()))
    }

    /** For a reset of the app. */
    @PluginMethod
    fun removeAll(call: PluginCall) = attempt(call, "Your phone could not remove the Satori keys. Try again.") {
        store.removeAll()
        JSObject()
    }

    private fun attempt(call: PluginCall, said: String, work: () -> JSObject) {
        val answer = try {
            work()
        } catch (e: KeyNotThere) {
            // Only a put seals. No key is made while an entry is there, so turning every account off comes first.
            return call.reject(KEY_LOST, e)
        } catch (e: Exception) {
            return call.reject(said, e)
        }
        call.resolve(answer)
    }

    private companion object {
        const val KEY_LOST = "Your phone lost the lock on Satori's keys. " +
            "In Settings, then Satori, turn Satori off for every account, and only then on again."
    }
}
