package com.satori.wallet.satorinative

import android.app.Application
import android.content.Context
import android.util.Log
import com.facebook.react.BaseReactPackage
import com.facebook.react.PackageList
import com.facebook.react.ReactHost
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContext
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
     * A React Native that runs, started anew, and [then] once it is up again; with none running, [then] at once, as the
     * next one reads the phone as it then is. Its run goes with it, to be asked again. On the UI thread.
     */
    fun anew(context: Context, then: () -> Unit) {
        val running = host?.takeIf { it.currentReactContext != null } ?: return then()
        running.addReactInstanceEventListener(object : ReactInstanceEventListener {
            override fun onReactContextInitialized(context: ReactContext) {
                running.removeReactInstanceEventListener(this)
                UiThreadUtil.runOnUiThread { then() }
            }
        })
        val view = SatoriNativeView.up
        if (view != null) return view.reload()
        DailyPhone.native(context).lost()
        running.reload("the phone's time zone changed")
    }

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
