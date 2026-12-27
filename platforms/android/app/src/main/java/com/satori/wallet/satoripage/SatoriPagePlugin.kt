package com.satori.wallet.satoripage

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
import com.satori.wallet.satorinative.SATORI_NATIVE
import com.satori.wallet.satorinative.Look
import com.satori.wallet.satorinative.SatoriNativeJob
import com.satori.wallet.satorinative.SatoriNativeView
import com.satori.wallet.satoripage.SatoriPageRules.Asked
import com.satori.wallet.satoripage.SatoriPageRules.Cover

/** `SatoriPage` in src/platform/native.ts: the app's page tells the Satori view where to be and what the wallet answers. */
@CapacitorPlugin(name = "SatoriPage")
class SatoriPagePlugin : Plugin(), SatoriPageView.Events {
    private var page: SatoriPageView? = null
    // React Native's screen, in the web view's place in a build with the satoriNative switch on.
    private var native: SatoriNativeView? = null
    // Asked of the tab (show, hide), and of what the app asks the person over it.
    private val tab = Asked(::atDraw, ::later)
    private val cover = Cover(::atDraw, ::later)

    // The daily run's job, set again where a force stop had taken it.
    override fun load() {
        DailyPhone.daily(context).appStarted()
    }

    /** `{top, bottom, edge, dark}`: onto the tab. The first time makes the view and loads the site, but not
     *  one whose process was lost: a phone too small for it would lose the process at every loading,
     *  so that one waits to be asked for. */
    @PluginMethod
    fun show(call: PluginCall) = onScreen(call) {
        tab.drop()
        if (stopped) return@onScreen stands(SatoriPageRules.Load.STOPPED)
        fun at(name: String) = call.getDouble(name) ?: 0.0
        val dark = call.getBoolean("dark") != false
        if (SATORI_NATIVE) {
            SatoriNativeJob.set(context)
            val look = Look(dark, at("top"), at("edge"))
            val shown = native ?: SatoriNativeView(activity as MainActivity, this, look, cover.on).also { native = it }
            DailyPhone.native(context).shown(true)
            return@onScreen shown.show(look)
        }
        val made = page ?: SatoriPageView(activity, this, DailyPhone.daily(context), cover::made).also {
            page = it
            (activity as MainActivity).addUnderCover(it.holder)
        }
        made.show(at("top"), at("bottom"), at("edge"), dark)
    }

    @PluginMethod
    fun hide(call: PluginCall) = onScreen(call) {
        tab.once {
            page?.hide()
            native?.hide()
        }
        if (SATORI_NATIVE) DailyPhone.native(context).shown(false)
    }

    /** `{on}`: whether this build's Satori section is React Native's (the satoriNative switch). */
    @PluginMethod
    fun nativeSection(call: PluginCall) = call.resolve(JSObject().put("on", SATORI_NATIVE))

    /** `{on}`. Answered only once done, the view's visibility set: what is asked over the tab waits for that. */
    @PluginMethod
    fun cover(call: PluginCall) {
        activity.runOnUiThread {
            val on = call.getBoolean("on") == true
            cover.ask(on, page?.sight?.visible == true || native?.seen == true) {
                page?.cover(on)
                native?.cover(on)
                call.resolve()
            }
        }
    }

    /** `{text}`: an answer or an event, to the page. */
    @PluginMethod
    fun send(call: PluginCall) = onScreen(call) { call.getString("text")?.let { page?.send(it) } }

    @PluginMethod
    fun reload(call: PluginCall) = onScreen(call) {
        stopped = false
        page?.reload()
        native?.reload()
    }

    override fun handleOnPause() {
        page?.front(false)
        native?.front(false)
        if (SATORI_NATIVE) DailyPhone.native(context).front(false)
    }

    override fun handleOnResume() {
        page?.front(true)
        native?.front(true)
        if (SATORI_NATIVE) DailyPhone.native(context).front(true)
    }

    override fun handleOnConfigurationChanged(newConfig: Configuration) {
        native?.configured()
    }

    override fun handleOnDestroy() {
        page?.destroy()
        page = null
        native?.destroy()
        native = null
        if (SATORI_NATIVE) DailyPhone.native(context).shown(false)
    }

    override fun closedForRun() {
        page?.destroy()
        page = null
        stands(SatoriPageRules.Load.CLOSED)
    }

    // Kept until the app's page listens: its side of the wallet loads after it does.
    override fun said(text: String, origin: String) =
        notifyListeners("message", JSObject().put("text", text).put("origin", origin), true)

    override fun secret(shown: Boolean) = (activity as MainActivity).secretOnPage(shown)

    // Under the view the app's page is not seen, its bar with it: nor is it there for a screen reader.
    override fun covers(whole: Boolean) {
        bridge.webView.importantForAccessibility =
            if (whole) View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS else View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
    }

    override fun stands(load: SatoriPageRules.Load) =
        notifyListeners("load", JSObject().put("state", load.name.lowercase()))

    // Not kept: a press is for the tab it was made on.
    override fun walletAsked() = notifyListeners("wallet", JSObject())

    // The app's own idle lock counts a touch of its page; this one is such a touch.
    override fun touched() {
        bridge.webView.evaluateJavascript("document.dispatchEvent(new Event('pointerdown'))", null)
    }

    // A web view's process: the app's page was drawn by it too, and the activity is made anew (MainActivity). React
    // Native's crash leaves the app as it is.
    override fun lost() {
        stopped = true
        page?.destroy()
        page = null
        native?.destroy()
        native = null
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
        // The app process's, not this plugin's: the activity, and the plugin with it, is made anew
        // when the web view's process is lost.
        var stopped = false
    }
}
