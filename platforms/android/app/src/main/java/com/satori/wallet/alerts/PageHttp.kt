package com.satori.wallet.alerts

import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import kotlin.math.min

/** An answer longer than this is not any server's of ours. */
const val MAX_ANSWER_BYTES = 8 * 1024 * 1024
private const val MAX_TIMEOUT_MS = 30_000

/**
 * The page's way to the gateway and the relay, which list no web origin: one request by the
 * phone's own HTTP (src/platform/nativeFetch.ts says what [request] holds). Https only, no
 * redirect followed, the answer capped. Never throws: `{status, headers, data}` or `{error}`.
 */
fun pageHttp(request: String, scheme: String = "https", cap: Int = MAX_ANSWER_BYTES): String =
    try {
        val asked = JSONObject(request)
        val url = URL(asked.getString("url"))
        if (url.protocol != scheme) throw IOException("not $scheme")
        val connection = url.openConnection() as HttpURLConnection
        connection.requestMethod = asked.getString("method")
        connection.instanceFollowRedirects = false
        connection.connectTimeout = min(asked.getInt("connectTimeout"), MAX_TIMEOUT_MS)
        connection.readTimeout = min(asked.getInt("readTimeout"), MAX_TIMEOUT_MS)
        val headers = asked.getJSONObject("headers")
        for (name in headers.keys()) connection.setRequestProperty(name, headers.getString(name))
        if (asked.has("data")) {
            connection.doOutput = true
            connection.outputStream.use { it.write(asked.getString("data").toByteArray(Charsets.UTF_8)) }
        }
        val status = connection.responseCode
        val body = (if (status >= 400) connection.errorStream else connection.inputStream)?.use { capped(it, cap) }
        val answered = JSONObject()
        for ((name, values) in connection.headerFields) {
            if (name != null) answered.put(name, values.joinToString(", "))
        }
        JSONObject().put("status", status).put("headers", answered).put("data", body.orEmpty()).toString()
    } catch (e: Exception) {
        JSONObject().put("error", e.toString()).toString()
    }

private fun capped(stream: InputStream, cap: Int): String {
    val got = ByteArrayOutputStream()
    val buffer = ByteArray(8 * 1024)
    while (true) {
        val read = stream.read(buffer)
        if (read < 0) return got.toString("UTF-8")
        if (got.size() + read > cap) throw IOException("the answer is too long")
        got.write(buffer, 0, read)
    }
}
