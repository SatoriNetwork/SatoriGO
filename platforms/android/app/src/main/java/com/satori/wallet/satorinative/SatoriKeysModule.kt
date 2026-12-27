package com.satori.wallet.satorinative

import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * What the Satori section may ask of its keys (satori-native/src/keys/vault.native.js): which accounts have Satori on, and
 * one account's entry. It only reads, and reaches nothing else.
 */
class SatoriKeysModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val store by lazy { reactApplicationContext.satoriKeys() }

    override fun getName() = NAME

    @ReactMethod
    fun accounts(promise: Promise) = promise.answer { store.accounts() }

    @ReactMethod
    fun read(address: String, promise: Promise) = promise.answer { store.read(address) }

    companion object {
        const val NAME = "SatoriKeys"
    }
}

/**
 * A read's answer: what it gave, null included ("off"), or a rejection, never null, where it failed. The failure itself is
 * not handed over, as what an exception says can quote what was read.
 */
internal fun Promise.answer(read: () -> String?) {
    val text = try {
        read()
    } catch (e: Exception) {
        return reject("satori-keys", "The Satori keys could not be read (${e.javaClass.simpleName}).")
    }
    resolve(text)
}
