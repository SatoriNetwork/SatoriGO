package com.satori.wallet.satorinative

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactPackage

/** The satoriNative switch: on in this build. */
const val SATORI_NATIVE = true

/** React Native's own package and those autolinking found (satori-native/package.json). */
internal fun autolinked(app: Application): List<ReactPackage> = PackageList(app).packages
