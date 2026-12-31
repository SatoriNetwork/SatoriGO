package com.satori.wallet.satorinative

import android.app.Application
import android.content.Context
import android.util.Log
import com.facebook.react.BaseReactPackage
import com.facebook.react.PackageList
import com.facebook.react.ReactHost
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint
import com.facebook.react.defaults.DefaultReactHost
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.soloader.SoLoader
import com.satori.wallet.daily.DailyPhone

/** Our own native modules, one line each: the name the JavaScript asks for, and what makes it. */
private val OURS: Map<String, (ReactApplicationContext) -> NativeModule> = mapOf(
    SatoriFrameModule.NAME to ::SatoriFrameModule,
    SatoriKeysModule.NAME to ::SatoriKeysModule,
    SatoriDailyModule.NAME to ::SatoriDailyModule,
)

/** The app's React Native: one runtime a process. */
object SatoriReact {
    private var host: ReactHost? = null

    /** Made at the first asking: until then none of React Native is loaded. */
    @Synchronized
    fun host(context: Context): ReactHost = host ?: run {
        val app = context.applicationContext as Application
        SoLoader.init(app, OpenSourceMergedSoMapping)
        DefaultNewArchitectureEntryPoint.load()
        // React Native's own package and those autolinking found (satori-native/package.json), then ours.
        DefaultReactHost.getDefaultReactHost(app, PackageList(app).packages + Ours, useDevSupport = false, exceptionHandler = { crashed(app, it) })
    }.also { host = it }

    /**
     * A React Native that runs reads the phone's time zone again, and then [then]; with none running, [then] at once, as
     * the next one reads it as it comes up. Its engine, Hermes, keeps the one it first read, and React Native never has
     * it look again (src/main/jni/zone). Nothing of what runs is started anew. On the UI thread.
     */
    fun rezone(then: () -> Unit) {
        val running = host?.currentReactContext ?: return then()
        val asked = running.runOnJSQueueThread {
            val read = running.javaScriptContextHolder?.get()?.let(::resetTimezone)
            if (read != true) Log.w("Satori", "the new time zone was not read")
            UiThreadUtil.runOnUiThread { then() }
        }
        if (!asked) then()
    }

    // In React Native's own build of the app's library, which `host` has loaded.
    private external fun resetTimezone(runtime: Long): Boolean

    // Not thrown on, as React Native's own handler does: that closes the whole app, the wallet with it. React Native
    // ends its instance itself; its view comes down, and a run in it ends.
    private fun crashed(app: Application, e: Exception) {
        Log.e("Satori", "the section crashed", e)
        UiThreadUtil.runOnUiThread {
            DailyPhone.native(app).lost()
            SatoriNativeView.up?.lost()
        }
    }
}

private object Ours : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext) = OURS[name]?.invoke(reactContext)

    override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
        OURS.keys.associateWith { ReactModuleInfo(it, it, false, false, false, false) }
    }
}
