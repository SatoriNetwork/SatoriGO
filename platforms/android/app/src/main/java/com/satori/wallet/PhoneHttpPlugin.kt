package com.satori.wallet

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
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

    // The requests still out, each under the name the page gave it.
    private val out = ConcurrentHashMap<String, Cancel>()

    /** `{id, url, method, headers, body?, timeoutMs, maxBytes?}` to `{status, headers, body}`. */
    @PluginMethod
    fun request(call: PluginCall) {
        // Named here, on the one thread every call comes by, so that its `cancel` can only come after.
        val id = call.getString("id") ?: ""
        val cancel = Cancel()
        out[id] = cancel
        try {
            requests.execute {
                try {
                    answer(call, cancel)
                } finally {
                    out.remove(id, cancel)
                }
            }
        } catch (e: RejectedExecutionException) {
            out.remove(id, cancel)
            call.reject("The app is closing")
        }
    }

    /** `{id}`: ends that request if it is still out. Its own call is then rejected, as with no answer. */
    @PluginMethod
    fun cancel(call: PluginCall) {
        // Closing a line is the network's work too: not on this thread, which every plugin shares.
        try {
            out[call.getString("id") ?: ""]?.let { requests.execute(it::now) }
        } catch (e: RejectedExecutionException) {
            // The app is closing, and its requests with it.
        }
        call.resolve()
    }

    private fun answer(call: PluginCall, cancel: Cancel) {
        val answer = try {
            val sent = call.getObject("headers") ?: JSObject()
            val headers = sent.keys().asSequence().associateWith { sent.getString(it) ?: "" }
            PhoneHttp.request(
                call.getString("url") ?: "",
                call.getString("method") ?: "GET",
                headers,
                call.getString("body")?.let(Base64.getDecoder()::decode),
                call.getInt("timeoutMs") ?: 0,
                // More only where the page says so: a Monero node's block answer (src/platform/workerHttp.ts).
                call.getInt("maxBytes") ?: MAX_ANSWER_BYTES,
                cancel,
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
