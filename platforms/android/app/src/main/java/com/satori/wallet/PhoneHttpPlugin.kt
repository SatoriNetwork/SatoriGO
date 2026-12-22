package com.satori.wallet

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.Base64
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * `PhoneHttp` in src/platform/native.ts: every request the app makes itself ([PhoneHttp]). A body
 * crosses to the page and back as base64, so it arrives as the bytes it was.
 */
@CapacitorPlugin(name = "PhoneHttp")
class PhoneHttpPlugin : Plugin() {
    // Capacitor runs every plugin's calls on one thread: there, a slow server would hold up the vault's.
    private val requests = Executors.newCachedThreadPool()

    /** `{url, method, headers, body?, timeoutMs}` to `{status, headers, body}`. */
    @PluginMethod
    fun request(call: PluginCall) {
        try {
            requests.execute { answer(call) }
        } catch (e: RejectedExecutionException) {
            call.reject("The app is closing")
        }
    }

    private fun answer(call: PluginCall) {
        val answer = try {
            val sent = call.getObject("headers") ?: JSObject()
            val headers = sent.keys().asSequence().associateWith { sent.getString(it) ?: "" }
            PhoneHttp.request(
                call.getString("url") ?: "",
                call.getString("method") ?: "GET",
                headers,
                call.getString("body")?.let(Base64.getDecoder()::decode),
                call.getInt("timeoutMs") ?: 0,
                MAX_ANSWER_BYTES,
            )
        } catch (e: Exception) {
            // Its words only (which host, what failed), never the request: the page reads them as no answer.
            return call.reject(e.message ?: e.javaClass.simpleName)
        }
        val headers = JSObject()
        answer.headers.forEach { (name, value) -> headers.put(name, value) }
        call.resolve(
            JSObject()
                .put("status", answer.status)
                .put("headers", headers)
                .put("body", Base64.getEncoder().encodeToString(answer.body)),
        )
    }

    override fun handleOnDestroy() {
        requests.shutdownNow()
    }
}
