package com.satori.wallet.satoripage

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.satori.wallet.MainActivity

/** `SatoriPage` in src/platform/native.ts: the app's page tells the Satori view where to be and what the wallet answers. */
@CapacitorPlugin(name = "SatoriPage")
class SatoriPagePlugin : Plugin(), SatoriPageView.Events {
    private var page: SatoriPageView? = null

    /** Where the tab last put it, `(top, bottom, dark)`, until the tab is left: a view whose process
     *  was lost is made there again. */
    private var placed: Triple<Double, Double, Boolean>? = null

    /** `{top, bottom, dark}`: onto the tab. The first time makes the view and loads the site. */
    @PluginMethod
    fun show(call: PluginCall) = onScreen(call) {
        val at = Triple(call.getDouble("top") ?: 0.0, call.getDouble("bottom") ?: 0.0, call.getBoolean("dark") != false)
        placed = at
        place(at)
    }

    private fun place(at: Triple<Double, Double, Boolean>) {
        val made = page ?: SatoriPageView(activity, this).also {
            page = it
            (activity as MainActivity).addUnderCover(it.view)
        }
        made.show(at.first, at.second, at.third)
    }

    @PluginMethod
    fun hide(call: PluginCall) = onScreen(call) {
        placed = null
        page?.hide()
    }

    /** `{on}`. */
    @PluginMethod
    fun cover(call: PluginCall) = onScreen(call) { page?.cover(call.getBoolean("on") == true) }

    /** `{text}`: an answer or an event, to the page. */
    @PluginMethod
    fun send(call: PluginCall) = onScreen(call) { call.getString("text")?.let { page?.send(it) } }

    @PluginMethod
    fun reload(call: PluginCall) = onScreen(call) {
        val live = page
        if (live != null) live.reload() else placed?.let { place(it) }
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

    override fun stands(load: SatoriPageRules.Load) =
        notifyListeners("load", JSObject().put("state", load.name.lowercase()))

    // The app's own idle lock counts a touch of its page; this one is such a touch.
    override fun touched() {
        bridge.webView.evaluateJavascript("document.dispatchEvent(new Event('pointerdown'))", null)
    }

    override fun lost() {
        page?.destroy()
        page = null
        stands(SatoriPageRules.Load.FAILED)
    }

    private fun onScreen(call: PluginCall, then: () -> Unit) {
        activity.runOnUiThread {
            then()
            call.resolve()
        }
    }
}
