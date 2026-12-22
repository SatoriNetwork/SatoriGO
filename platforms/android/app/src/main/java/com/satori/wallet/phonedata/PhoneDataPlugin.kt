package com.satori.wallet.phonedata

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.satori.wallet.MainActivity
import org.json.JSONObject

/**
 * `PhoneData` in src/platform/native.ts: the person's location, sent to their own neuron. The
 * screen pairs, asks for the three permissions in turn and turns it on and off; the sending is
 * [LocationService]'s, and no point ever reaches the page.
 */
@CapacitorPlugin(
    name = "PhoneData",
    permissions = [
        Permission(
            alias = "location",
            strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION],
        ),
        Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
        // "All the time": asked after "location". From Android 11 the request opens the Settings page.
        Permission(alias = "background", strings = [Manifest.permission.ACCESS_BACKGROUND_LOCATION]),
    ],
)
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

    /** `{permissions: [alias]}`, one at a time. The app's cover stays off under its prompt. */
    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        val alias = call.getArray("permissions")?.optString(0)
        if (alias.isNullOrEmpty()) return call.reject("No permission was named")
        (activity as MainActivity).expectPrompt(true)
        requestPermissionForAlias(alias, call, "answered")
    }

    @PermissionCallback
    private fun answered(call: PluginCall) {
        (activity as MainActivity).expectPrompt(false)
        checkPermissions(call)
    }

    /** `requestPermissions` answers with this too. What a phone does not ask for counts as given. */
    @PluginMethod
    override fun checkPermissions(call: PluginCall) {
        val states = permissionStates
        val location = states["location"].toString()
        val notifications =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) states["notifications"].toString() else "granted"
        val background =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) states["background"].toString() else location
        call.resolve(
            JSObject().put("location", location).put("notifications", notifications).put("background", background),
        )
    }

    /** The app's page in Android's Settings, for a permission that Android no longer asks about. */
    @PluginMethod
    fun openSettings(call: PluginCall) {
        val page = Uri.fromParts("package", context.packageName, null)
        activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, page))
        call.resolve()
    }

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
