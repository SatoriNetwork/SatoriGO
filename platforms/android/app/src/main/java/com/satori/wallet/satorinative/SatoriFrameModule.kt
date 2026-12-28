package com.satori.wallet.satorinative

import android.content.ClipData
import android.content.ClipboardManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil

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

    @ReactMethod
    fun secret(on: Boolean) = onScreen { it.secret(on) }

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
