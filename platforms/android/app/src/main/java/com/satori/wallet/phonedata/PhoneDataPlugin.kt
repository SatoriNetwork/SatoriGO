package com.satori.wallet.phonedata

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * `PhoneData` in src/platform/native.ts: the person's location, sent to their own neuron. The
 * screen pairs, asks for its permissions in turn (PermissionsPlugin.kt) and turns it on and off; the
 * sending is [LocationService]'s, and no point ever reaches the page.
 */
@CapacitorPlugin(name = "PhoneData")
class PhoneDataPlugin : Plugin() {
    private val answers by lazy {
        PhoneDataAnswers(
            Phone.data(context),
            abilities = { Phone.abilities(context) },
            run = { LocationService.start(context) },
            end = { LocationService.stop(context) },
        )
    }

    /** With the app on screen the service may always be started: after a stop by Android, this is where. */
    override fun handleOnResume() = LocationService.start(context)

    /** `{code}` to `{host}`: where the code would send to. Nothing is kept. */
    @PluginMethod
    fun hostOf(call: PluginCall) = answers.hostOf(call.getString("code") ?: "")
        .fold({ call.resolve(JSObject().put("host", it)) }, { call.reject(it.message) })

    /** `{code}`, the text of the neuron's QR. */
    @PluginMethod
    fun pair(call: PluginCall) = tell(call, answers.pair(call.getString("code") ?: ""))

    @PluginMethod
    fun start(call: PluginCall) = tell(call, answers.start())

    @PluginMethod
    fun stop(call: PluginCall) = tell(call, answers.stop())

    @PluginMethod
    fun forget(call: PluginCall) = tell(call, answers.forget())

    @PluginMethod
    fun status(call: PluginCall) = tell(call, answers.status())

    private fun tell(call: PluginCall, answer: Result<Status>) =
        answer.fold({ call.resolve(json(it)) }, { call.reject(it.message) })

    private fun json(status: Status) = JSObject()
        .put("paired", status.paired)
        .put("host", status.host ?: JSObject.NULL)
        .put("on", status.on)
        .put("lastSent", status.lastSent ?: JSObject.NULL)
        .put("waiting", status.waiting)
        .put("problem", status.problem ?: JSObject.NULL)
        .put("locationService", status.locationService)
}
