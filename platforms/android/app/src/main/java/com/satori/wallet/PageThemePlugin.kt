package com.satori.wallet

import android.graphics.Color
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/** `PageTheme` in src/platform/native.ts: `{dark, canvas}`, the theme the page shows and its canvas colour, `#rrggbb`. */
@CapacitorPlugin(name = "PageTheme")
class PageThemePlugin : Plugin() {
    @PluginMethod
    fun set(call: PluginCall) {
        val canvas = runCatching { Color.parseColor(call.getString("canvas")) }.getOrNull()
            ?: return call.reject("canvas is no colour")
        val dark = call.getBoolean("dark", true) != false
        activity.runOnUiThread {
            (activity as MainActivity).pageSaid(BarsLook.ofTheme(dark, canvas))
            call.resolve()
        }
    }
}
