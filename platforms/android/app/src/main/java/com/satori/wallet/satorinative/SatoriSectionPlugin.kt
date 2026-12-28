package com.satori.wallet.satorinative

import android.content.res.Configuration
import android.view.View
import android.webkit.WebView
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.satori.wallet.MainActivity
import com.satori.wallet.daily.DailyPhone
import com.satori.wallet.satorinative.SatoriSectionRules.Asked
import com.satori.wallet.satorinative.SatoriSectionRules.Cover
import com.satori.wallet.satorinative.SatoriSectionRules.Load
import com.satori.wallet.satorinative.SatoriSectionRules.Requests

/** `SatoriSection` in src/platform/native.ts: the app's page tells the Satori section when to be on the screen. */
@CapacitorPlugin(name = "SatoriSection")
class SatoriSectionPlugin : Plugin(), SatoriNativeView.Events {
    private var view: SatoriNativeView? = null
    // Asked of the tab (show, hide), and of what the app asks the person over it.
    private val tab = Asked(::atDraw, ::later)
    private val cover = Cover(::atDraw, ::later)

    // The daily run's job, set again where a force stop had taken it.
    override fun load() {
        DailyPhone.daily(context).appStarted()
    }

    /** `{top, edge, dark}`: onto the tab. The first time makes the view, but not one that crashed:
     *  that one waits to be asked for. */
    @PluginMethod
    fun show(call: PluginCall) = onScreen(call) {
        tab.drop()
        if (stopped) return@onScreen stands(Load.STOPPED)
        fun at(name: String) = call.getDouble(name) ?: 0.0
        val look = Look(call.getBoolean("dark") != false, at("top"), at("edge"))
        val shown = view ?: SatoriNativeView(activity as MainActivity, this, look, cover.on).also { view = it }
        DailyPhone.native(context).shown(true)
        shown.show(look)
    }

    @PluginMethod
    fun hide(call: PluginCall) = onScreen(call) {
        tab.once { view?.hide() }
        DailyPhone.native(context).shown(false)
    }

    /** `{on}`. Answered only once done, the view's visibility set: what is asked over the tab waits for that. */
    @PluginMethod
    fun cover(call: PluginCall) {
        activity.runOnUiThread {
            val on = call.getBoolean("on") == true
            cover.ask(on, view?.seen == true) {
                view?.cover(on)
                call.resolve()
            }
        }
    }

    @PluginMethod
    fun reload(call: PluginCall) = onScreen(call) {
        stopped = false
        view?.reload()
    }

    /** `{id, result}`, or `{id, code, message}` for a no: the wallet's answer to the event `request`. */
    @PluginMethod
    fun answer(call: PluginCall) {
        val id = requireNotNull(call.getInt("id")) { "no id" }
        Requests.shared.answer(id, call.getString("result"), call.getInt("code") ?: -32603, call.getString("message").orEmpty())
        call.resolve()
    }

    // Capacitor's, as the wallet's page is loaded anew: the one that would have answered is gone.
    override fun removeAllListeners() {
        super.removeAllListeners()
        Requests.shared.drop()
    }

    override fun handleOnPause() {
        view?.front(false)
        DailyPhone.native(context).front(false)
    }

    override fun handleOnResume() {
        view?.front(true)
        DailyPhone.native(context).front(true)
    }

    override fun handleOnConfigurationChanged(newConfig: Configuration) {
        view?.configured()
    }

    override fun handleOnDestroy() {
        view?.destroy()
        view = null
        DailyPhone.native(context).shown(false)
    }

    // Under the view the app's page is not seen, its bar with it: nor is it there for a screen reader.
    override fun covers(whole: Boolean) {
        bridge.webView.importantForAccessibility =
            if (whole) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
    }

    override fun stands(load: Load) = notifyListeners("load", JSObject().put("state", load.name.lowercase()))

    // Not kept: a press is for the tab it was made on.
    override fun walletAsked() = notifyListeners("wallet", JSObject())

    override fun listening() = hasListeners("request")

    override fun request(id: Int, account: String, method: String, params: String) = notifyListeners(
        "request", JSObject().put("id", id).put("account", account).put("method", method).put("params", params),
    )

    override fun dropped(id: Int) = notifyListeners("requestDropped", JSObject().put("id", id))

    // The app's own idle lock counts a touch of its page; this one is such a touch.
    override fun touched() {
        bridge.webView.evaluateJavascript("document.dispatchEvent(new Event('pointerdown'))", null)
    }

    // React Native's crash leaves the app as it is.
    override fun lost() {
        stopped = true
        view?.destroy()
        view = null
    }

    // The view goes, or comes back, once the app's page has drawn what it changed: at once, it would uncover the
    // frame that page drew before (the tab's waiting words), or stand where no bar is drawn yet.
    private fun atDraw(then: Runnable) =
        bridge.webView.postVisualStateCallback(0, object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) = then.run()
        })

    private fun later(ms: Long, then: Runnable) {
        bridge.webView.postDelayed(then, ms)
    }

    private fun onScreen(call: PluginCall, then: () -> Unit) {
        activity.runOnUiThread {
            then()
            call.resolve()
        }
    }

    private companion object {
        // The app process's, not this plugin's: the activity, and the plugin with it, can be made anew.
        var stopped = false
    }
}
