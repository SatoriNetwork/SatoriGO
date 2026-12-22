package com.satori.wallet

import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * Copying from the wallet, as `WalletClipboard` in src/platform/native.ts. A copy that has a time to
 * live (a recovery phrase, a private key) is marked sensitive, so Android 13 and later keep it out
 * of the clipboard preview, and is taken back by [ClipboardTimer].
 */
@CapacitorPlugin(name = "WalletClipboard")
class WalletClipboardPlugin : Plugin() {
    private val handler = Handler(Looper.getMainLooper())
    private val manager by lazy { context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager }
    private val timer by lazy {
        ClipboardTimer(
            object : ClipboardTimer.Clipboard {
                override fun text() = manager.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()

                override fun clear() {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) manager.clearPrimaryClip()
                    else manager.setPrimaryClip(ClipData.newPlainText("", ""))
                }
            },
            { delayMs, run -> handler.postDelayed(run, delayMs) },
        )
    }

    override fun load() {
        // A timer Android held back is made up for on the way back, once the window has focus: at
        // resume it has none yet, and the clipboard reads as nothing.
        activity.window.decorView.viewTreeObserver.addOnWindowFocusChangeListener { focused -> if (focused) timer.runIfDue() }
    }

    @PluginMethod
    fun copy(call: PluginCall) {
        val text = call.getString("text") ?: return call.reject("Must provide text")
        val seconds = call.getDouble("clearAfterSeconds") ?: 0.0
        val clip = ClipData.newPlainText("", text)
        if (seconds > 0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            clip.description.extras = PersistableBundle().apply { putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true) }
        }
        handler.post {
            try {
                manager.setPrimaryClip(clip)
                timer.copied(text, seconds)
                call.resolve()
            } catch (e: Exception) {
                call.reject("Could not copy: ${e.message}")
            }
        }
    }

    @PluginMethod
    fun clear(call: PluginCall) {
        handler.post {
            try {
                timer.clearNow()
                call.resolve()
            } catch (e: Exception) {
                call.reject("Could not clear the clipboard: ${e.message}")
            }
        }
    }
}
