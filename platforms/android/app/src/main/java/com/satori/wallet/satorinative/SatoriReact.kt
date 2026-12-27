package com.satori.wallet.satorinative

import android.app.Application
import android.content.Context
import com.facebook.react.BaseReactPackage
import com.facebook.react.ReactHost
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint
import com.facebook.react.defaults.DefaultReactHost
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.soloader.OpenSourceMergedSoMapping
import com.facebook.soloader.SoLoader

/** Our own native modules, one line each: the name the JavaScript asks for, and what makes it. */
private val OURS: Map<String, (ReactApplicationContext) -> NativeModule> = mapOf(
    SatoriProofModule.NAME to ::SatoriProofModule,
    SatoriKeysModule.NAME to ::SatoriKeysModule,
    SatoriDailyModule.NAME to ::SatoriDailyModule,
)

/** The app's React Native: one runtime a process. To be asked for only where [SATORI_NATIVE]. */
object SatoriReact {
    private var host: ReactHost? = null

    /** Made at the first asking: until then none of React Native is loaded. */
    @Synchronized
    fun host(context: Context): ReactHost = host ?: run {
        val app = context.applicationContext as Application
        SoLoader.init(app, OpenSourceMergedSoMapping)
        DefaultNewArchitectureEntryPoint.load()
        DefaultReactHost.getDefaultReactHost(app, autolinked(app) + Ours, useDevSupport = false)
    }.also { host = it }
}

private object Ours : BaseReactPackage() {
    override fun getModule(name: String, reactContext: ReactApplicationContext) = OURS[name]?.invoke(reactContext)

    override fun getReactModuleInfoProvider() = ReactModuleInfoProvider {
        OURS.keys.associateWith { ReactModuleInfo(it, it, false, false, false, false) }
    }
}
