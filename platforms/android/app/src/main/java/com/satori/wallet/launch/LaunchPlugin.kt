package com.satori.wallet.launch

import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.satori.wallet.MainActivity

/**
 * `Launch` in src/platform/native.ts, as the iPhone's LaunchPlugin: `ready` says the first screen is drawn,
 * so the launch animation may leave; `settled` answers once it is gone.
 */
@CapacitorPlugin(name = "Launch")
class LaunchPlugin : Plugin() {
    @PluginMethod
    fun ready(call: PluginCall) {
        activity.runOnUiThread {
            (activity as MainActivity).launch()?.pageReady()
            call.resolve()
        }
    }

    @PluginMethod
    fun settled(call: PluginCall) {
        activity.runOnUiThread {
            val launch = (activity as MainActivity).launch()
            if (launch == null) call.resolve() else launch.onGone { call.resolve() }
        }
    }
}
