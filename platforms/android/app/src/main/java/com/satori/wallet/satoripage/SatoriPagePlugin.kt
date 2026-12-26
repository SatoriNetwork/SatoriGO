package com.satori.wallet.satoripage

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.satori.wallet.MainActivity
import com.satori.wallet.daily.DailyPhone

/** `SatoriPage` in src/platform/native.ts: the app's page tells the Satori view where to be and what the wallet answers. */
@CapacitorPlugin(name = "SatoriPage")
class SatoriPagePlugin : Plugin(), SatoriPageView.Events {
    private var page: SatoriPageView? = null

    // The daily run's job, set again where a force stop had taken it.
    override fun load() {
        DailyPhone.daily(context).appStarted()
    }

    /** `{top, bottom, dark}`: onto the tab. The first time makes the view and loads the site, but not
     *  one whose process was lost: a phone too small for it would lose the process at every loading,
     *  so that one waits to be asked for. */
    @PluginMethod
    fun show(call: PluginCall) = onScreen(call) {
        if (stopped) return@onScreen stands(SatoriPageRules.Load.STOPPED, false)
        val made = page ?: SatoriPageView(activity, this, DailyPhone.daily(context)).also {
            page = it
            (activity as MainActivity).addUnderCover(it.view)
        }
        made.show(call.getDouble("top") ?: 0.0, call.getDouble("bottom") ?: 0.0, call.getBoolean("dark") != false)
    }

    @PluginMethod
    fun hide(call: PluginCall) = onScreen(call) { page?.hide() }

    /** `{on}`. */
    @PluginMethod
    fun cover(call: PluginCall) = onScreen(call) { page?.cover(call.getBoolean("on") == true) }

    /** `{text}`: an answer or an event, to the page. */
    @PluginMethod
    fun send(call: PluginCall) = onScreen(call) { call.getString("text")?.let { page?.send(it) } }

    @PluginMethod
    fun reload(call: PluginCall) = onScreen(call) {
        stopped = false
        page?.reload()
    }

    override fun handleOnPause() {
        page?.front(false)
    }

    override fun handleOnResume() {
        page?.front(true)
    }

    override fun handleOnDestroy() {
        page?.destroy()
        page = null
    }

    // Kept until the app's page listens: its side of the wallet loads after it does.
    override fun said(text: String, origin: String) =
        notifyListeners("message", JSObject().put("text", text).put("origin", origin), true)

    override fun secret(shown: Boolean) = (activity as MainActivity).secretOnPage(shown)

    override fun stands(load: SatoriPageRules.Load, ownBar: Boolean) =
        notifyListeners("load", JSObject().put("state", load.name.lowercase()).put("bar", ownBar))

    // Not kept: a press is for the tab it was made on.
    override fun walletAsked() = notifyListeners("wallet", JSObject())

    // The app's own idle lock counts a touch of its page; this one is such a touch.
    override fun touched() {
        bridge.webView.evaluateJavascript("document.dispatchEvent(new Event('pointerdown'))", null)
    }

    // The app's page was drawn by the same process: the activity is made anew (MainActivity).
    override fun lost() {
        stopped = true
        page?.destroy()
        page = null
    }

    private fun onScreen(call: PluginCall, then: () -> Unit) {
        activity.runOnUiThread {
            then()
            call.resolve()
        }
    }

    private companion object {
        // The app process's, not this plugin's: the activity, and the plugin with it, is made anew
        // when the web view's process is lost.
        var stopped = false
    }
}
