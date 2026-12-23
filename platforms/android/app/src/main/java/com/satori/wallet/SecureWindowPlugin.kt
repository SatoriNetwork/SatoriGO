package com.satori.wallet

import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * `SecureWindow` in src/platform/native.ts: `{on}`, true while a secret is on the screen. It answers
 * once [MainActivity] has set the window, so that the page draws a secret only after.
 */
@CapacitorPlugin(name = "SecureWindow")
class SecureWindowPlugin : Plugin() {
    @PluginMethod
    fun set(call: PluginCall) {
        val on = call.getBoolean("on", false) == true
        activity.runOnUiThread {
            (activity as MainActivity).secretOnScreen(on)
            call.resolve()
        }
    }
}
