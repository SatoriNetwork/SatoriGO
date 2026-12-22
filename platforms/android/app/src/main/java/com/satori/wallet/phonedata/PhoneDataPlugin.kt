package com.satori.wallet.phonedata

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

/**
 * `PhoneData` in src/platform/native.ts: the person's location, sent to their own neuron. The
 * screen pairs, asks for its permissions in turn (PermissionsPlugin.kt) and turns it on and off; the
 * sending is [LocationService]'s, and no point ever reaches the page.
 */
@CapacitorPlugin(name = "PhoneData")
class PhoneDataPlugin : Plugin() {
    private val data by lazy { Phone.data(context) }

    /** With the app on screen the service may always be started: after a stop by Android, this is where. */
    override fun handleOnResume() = LocationService.start(context)

    /** `{code}`, the text of the neuron's QR. */
    @PluginMethod
    fun pair(call: PluginCall) {
        try {
            data.pair(call.getString("code") ?: "")
        } catch (e: PairingException) {
            return call.reject(e.message)
        } catch (e: Exception) {
            return call.reject("Could not keep the code on this phone")
        }
        LocationService.start(context)
        call.resolve(status())
    }

    @PluginMethod
    fun start(call: PluginCall) {
        if (data.neuron() == null) return call.reject("Scan your neuron's code first")
        data.on = true
        LocationService.start(context)
        call.resolve(status())
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        LocationService.stop(context)
        call.resolve(status())
    }

    @PluginMethod
    fun forget(call: PluginCall) {
        data.forget()
        LocationService.stop(context)
        call.resolve(status())
    }

    @PluginMethod
    fun status(call: PluginCall) = call.resolve(status())

    private fun status(): JSObject {
        val status = data.status(Phone.abilities(context))
        return JSObject()
            .put("paired", status.paired)
            .put("host", status.host ?: JSONObject.NULL)
            .put("on", status.on)
            .put("lastSent", status.lastSent ?: JSONObject.NULL)
            .put("waiting", status.waiting)
            .put("problem", status.problem ?: JSONObject.NULL)
            .put("locationService", status.locationService)
    }
}
