package com.satori.wallet.satorinative

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.satori.wallet.daily.Daily
import com.satori.wallet.daily.DailyPhone

/**
 * How the day's task answers (satori-native/src/dailytask.js): `SatoriDaily.said(text)`. And what the section tells the
 * Satori Service of this phone (satori-native/src/ring.js): `phone(answered)`, `told(text)` (daily/Daily.kt). And
 * `askNotices()`: the leave to notify, asked only with the section on screen.
 */
class SatoriDailyModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = NAME

    @ReactMethod
    fun said(text: String, promise: Promise) =
        promise.said(text, { UiThreadUtil.runOnUiThread(it) }) { DailyPhone.daily(reactApplicationContext) }

    // Each a block, never `= runOnUiThread { }`, which returns a Boolean: React Native refuses the whole module where one
    // of its methods returns anything (SatoriModulesTest).
    @ReactMethod
    fun phone(answered: Boolean, promise: Promise) {
        UiThreadUtil.runOnUiThread {
            DailyPhone.daily(reactApplicationContext).phone(answered) { promise.resolve(it) }
        }
    }

    @ReactMethod
    fun told(text: String, promise: Promise) {
        UiThreadUtil.runOnUiThread {
            DailyPhone.daily(reactApplicationContext).told(text)
            promise.resolve(null)
        }
    }

    @ReactMethod
    fun askNotices(promise: Promise) {
        UiThreadUtil.runOnUiThread {
            SatoriNativeView.up?.askNotices()
            promise.resolve(null)
        }
    }

    companion object {
        const val NAME = "SatoriDaily"
    }
}

/** [Daily] takes a word on the main thread, and only then is it answered: the answer is the task's end. */
internal fun Promise.said(text: String, main: (() -> Unit) -> Unit, daily: () -> Daily) = main {
    daily().said(text)
    resolve(null)
}
