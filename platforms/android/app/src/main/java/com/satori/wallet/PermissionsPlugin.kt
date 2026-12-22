package com.satori.wallet

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import androidx.core.app.NotificationManagerCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

/**
 * `Permissions` in src/platform/native.ts: what the app asks Android to allow, one at a time, the
 * camera for every scan and the rest for Phone data. `denied` means Android will not ask ([Refusals]).
 */
@CapacitorPlugin(
    name = "Permissions",
    permissions = [
        Permission(
            alias = "location",
            strings = [Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION],
        ),
        Permission(alias = "notifications", strings = [Manifest.permission.POST_NOTIFICATIONS]),
        // The scanner's library declares it too and asks by itself where it is not allowed yet, which
        // the app does not leave to it.
        Permission(alias = "camera", strings = [Manifest.permission.CAMERA]),
        // "All the time": asked after "location". From Android 11 the request opens the Settings page.
        Permission(alias = "background", strings = [Manifest.permission.ACCESS_BACKGROUND_LOCATION]),
    ],
)
class PermissionsPlugin : Plugin() {
    private val refusals by lazy { Refusals(KeptNames(context)) }
    private var askedAt = 0L

    /** `{permissions: [alias], readBehind}`: with `readBehind` the app's cover stays off under the prompt. */
    @PluginMethod
    override fun requestPermissions(call: PluginCall) {
        val alias = call.getArray("permissions")?.optString(0)
        if (alias.isNullOrEmpty()) return call.reject("Must provide permissions")
        (activity as MainActivity).expectPrompt(call.getBoolean("readBehind", false) == true)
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
        val notifications = refusals.notifications(
            Build.VERSION.SDK_INT,
            NotificationManagerCompat.from(context).areNotificationsEnabled(),
            states["notifications"].toString(),
        )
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
}

private class KeptNames(context: Context) : Refusals.Kept {
    private val prefs = context.getSharedPreferences("PermissionsRefused", Context.MODE_PRIVATE)

    override fun has(name: String) = prefs.getBoolean(name, false)

    override fun set(name: String, refused: Boolean) {
        prefs.edit().apply { if (refused) putBoolean(name, true) else remove(name) }.apply()
    }
}
