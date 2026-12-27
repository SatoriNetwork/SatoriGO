package com.satori.wallet.satorinative

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/** Shows that a module of ours reaches the JavaScript (src/shell/proof.js). Goes with that proof. */
class SatoriProofModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = NAME

    @ReactMethod
    fun line(promise: Promise) = promise.resolve("Kotlin answers from ${reactApplicationContext.packageName}")

    companion object {
        const val NAME = "SatoriProof"
    }
}
