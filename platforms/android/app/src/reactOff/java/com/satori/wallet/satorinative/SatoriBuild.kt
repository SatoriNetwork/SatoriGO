package com.satori.wallet.satorinative

import android.app.Application
import com.facebook.react.ReactPackage

/** The satoriNative switch: off in this build, where nothing starts React Native. */
const val SATORI_NATIVE = false

/** Nothing is linked. */
internal fun autolinked(@Suppress("UNUSED_PARAMETER") app: Application): List<ReactPackage> = emptyList()
