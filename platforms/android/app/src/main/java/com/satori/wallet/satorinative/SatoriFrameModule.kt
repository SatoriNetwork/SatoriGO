package com.satori.wallet.satorinative

import android.content.ClipData
import android.content.ClipboardManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.satori.wallet.satorinative.SatoriSectionRules.Requests

/** What the section asks of the app it stands in: `NativeModules.SatoriFrame`. */
class SatoriFrameModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = NAME

    @ReactMethod
    fun copy(text: String, promise: Promise) {
        reactApplicationContext.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("", text))
        promise.resolve(null)
    }

    @ReactMethod
    fun wallet() = onScreen { it.walletAsked() }

    /**
     * The wallet is asked to sign (src/shell/walletProvider.js): answered once the person has on its own Sign screen,
     * or refused. With no view there is nothing to show it over: the day's run asks nothing.
     */
    @ReactMethod
    fun ask(account: String, method: String, params: String, promise: Promise) {
        val asker = object : Requests.Asker {
            override fun yes(result: String) = promise.resolve(result)
            override fun no(code: Int, message: String) = promise.reject(code.toString(), message)
        }
        UiThreadUtil.runOnUiThread {
            SatoriNativeView.up?.ask(account, method, params, asker) ?: asker.no(4900, "Open Satori to sign.")
        }
    }

    @ReactMethod
    fun touched() = onScreen { it.touched() }

    @ReactMethod
    fun reload() = onScreen { it.reload() }

    // A block body: the methods above return what this does, and must return nothing (SatoriModulesTest).
    private fun onScreen(then: (SatoriNativeView) -> Unit) {
        UiThreadUtil.runOnUiThread { SatoriNativeView.up?.let(then) }
    }

    companion object {
        const val NAME = "SatoriFrame"
    }
}
