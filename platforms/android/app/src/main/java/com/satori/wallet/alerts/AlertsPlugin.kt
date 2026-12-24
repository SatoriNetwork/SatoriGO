package com.satori.wallet.alerts

import android.content.Intent
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.satori.wallet.MainActivity
import org.json.JSONObject

/** `WalletAlerts` in src/platform/native.ts: the open app's side of the alerts. */
@CapacitorPlugin(name = "WalletAlerts")
class AlertsPlugin : Plugin() {
    /** The wallet of the notice tapped, until the page asks. */
    private var tapped: String? = null
    private var tappedTo: String? = null

    private val alerts by lazy { AlertsPhone.alerts(context) }

    override fun load() {
        take(activity.intent)
        alerts.appStarted()
    }

    // With the app in front (the shade pulled over it) no return to the front follows a tap, so the page
    // is told now. Behind, it asks as it comes back, after its lock.
    override fun handleOnNewIntent(intent: Intent) {
        if (take(intent) && (activity as MainActivity).isInFront) notifyListeners("tap", JSObject())
    }

    /** `{on}`. */
    @PluginMethod
    fun set(call: PluginCall) = answer(call) {
        alerts.set(call.getBoolean("on") == true)
        status(call)
    }

    @PluginMethod
    fun status(call: PluginCall) {
        val status = alerts.status()
        call.resolve(
            JSObject()
                .put("on", status.on)
                .put("allowed", status.allowed)
                .put("lastRun", status.lastRun ?: JSONObject.NULL)
                .put("answered", status.answered)
                .put("watched", status.watched ?: JSONObject.NULL),
        )
    }

    /** `{json, keys}`: the watch list and its accounts. */
    @PluginMethod
    fun watch(call: PluginCall) = answer(call) {
        val json = requireNotNull(call.getString("json")) { "no watch list" }
        val keys = requireNotNull(call.getArray("keys")) { "no keys" }
        alerts.watch(json, List(keys.length()) { keys.getString(it) })
        call.resolve()
    }

    /** `{json}`: the watch list as last kept, null when there is none. */
    @PluginMethod
    fun watching(call: PluginCall) {
        call.resolve(JSObject().put("json", alerts.watching() ?: JSONObject.NULL))
    }

    /** `{key, json}`: what the app has shown the person of one account. */
    @PluginMethod
    fun shown(call: PluginCall) = answer(call) {
        alerts.shown(
            requireNotNull(call.getString("key")) { "no account" },
            requireNotNull(call.getString("json")) { "nothing shown" },
        )
        call.resolve()
    }

    /** `{walletId, to}`: the wallet of a notice just tapped and where in it the tap goes, told once. */
    @PluginMethod
    fun opened(call: PluginCall) {
        call.resolve(JSObject().put("walletId", tapped ?: JSONObject.NULL).put("to", tappedTo ?: JSONObject.NULL))
        tapped = null
        tappedTo = null
    }

    /** What a call asks for is done, or the call is refused with what went wrong. */
    private fun answer(call: PluginCall, what: () -> Unit) = try {
        what()
    } catch (e: Exception) {
        call.reject(e.message)
    }

    /** True when the intent was a notice's tap, now kept. */
    private fun take(intent: Intent?): Boolean {
        val data = intent?.data ?: return false
        val fromHistory = intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0
        val wallet = tappedWallet(data.scheme, data.schemeSpecificPart, fromHistory) ?: return false
        tapped = wallet
        tappedTo = data.fragment
        return true
    }
}
