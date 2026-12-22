package com.satori.wallet.phonedata

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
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
 * screen pairs, asks for its permissions in turn and turns it on and off; the sending is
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
        // To scan the neuron's code. The scanner's library declares it too and asks by itself where
        // it is not allowed yet, which Phone data does not leave to it.
        Permission(alias = "camera", strings = [Manifest.permission.CAMERA]),
        // "All the time": asked after "location". From Android 11 the request opens the Settings page.
        Permission(alias = "background", strings = [Manifest.permission.ACCESS_BACKGROUND_LOCATION]),
    ],
)
class PhoneDataPlugin : Plugin() {
    private val data by lazy { Phone.data(context) }
    private val refusals by lazy { Refusals(KeptNames(context)) }
    private var askedAt = 0L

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
        askedAt = SystemClock.elapsedRealtime()
        requestPermissionForAlias(alias, call, "answered")
    }

    @PermissionCallback
    private fun answered(call: PluginCall) {
        (activity as MainActivity).expectPrompt(false)
        val alias = call.getArray("permissions").optString(0)
        refusals.answered(alias, permissionStates[alias].toString(), SystemClock.elapsedRealtime() - askedAt)
        checkPermissions(call)
    }

    /** `requestPermissions` answers with this too. What a phone does not ask for counts as given. */
    @PluginMethod
    override fun checkPermissions(call: PluginCall) {
        val states = permissionStates
        fun told(alias: String) = refusals.told(alias, states[alias].toString())
        val location = told("location")
        val notifications =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) told("notifications") else "granted"
        // "All the time" is asked in Android's Settings itself: Capacitor's word stands.
        val background =
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) states["background"].toString() else location
        call.resolve(
            JSObject().put("location", location).put("notifications", notifications)
                .put("camera", told("camera")).put("background", background),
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

private class KeptNames(context: Context) : Refusals.Kept {
    private val prefs = context.getSharedPreferences("PermissionsRefused", Context.MODE_PRIVATE)

    override fun has(name: String) = prefs.getBoolean(name, false)

    override fun set(name: String, refused: Boolean) {
        prefs.edit().apply { if (refused) putBoolean(name, true) else remove(name) }.apply()
    }
}
