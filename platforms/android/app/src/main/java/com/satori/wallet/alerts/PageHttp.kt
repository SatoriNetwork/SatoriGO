package com.satori.wallet.alerts

import com.satori.wallet.MAX_ANSWER_BYTES
import com.satori.wallet.PhoneHttp
import org.json.JSONObject
import java.io.IOException
import java.net.URL
import java.util.Base64
import kotlin.math.min

private const val MAX_TIMEOUT_MS = 30_000

/**
 * The page's way to the gateway and the relay, which list no web origin: one request by the
 * phone's own HTTP ([PhoneHttp]; src/platform/nativeFetch.ts says what [request] holds and what
 * comes back). Https only, the answer capped. Never throws: `{status, headers, body}` or `{error}`.
 */
fun pageHttp(request: String, scheme: String = "https", cap: Int = MAX_ANSWER_BYTES): String =
    try {
        val asked = JSONObject(request)
        val url = asked.getString("url")
        if (URL(url).protocol != scheme) throw IOException("not $scheme")
        val sent = asked.getJSONObject("headers")
        val answer = PhoneHttp.request(
            url,
            asked.getString("method"),
            sent.keys().asSequence().associateWith(sent::getString),
            if (asked.has("body")) Base64.getDecoder().decode(asked.getString("body")) else null,
            min(asked.getInt("timeoutMs"), MAX_TIMEOUT_MS),
            cap,
        )
        JSONObject()
            .put("status", answer.status)
            .put("headers", JSONObject(answer.headers))
            .put("body", Base64.getEncoder().encodeToString(answer.body))
            .toString()
    } catch (e: Exception) {
        JSONObject().put("error", e.toString()).toString()
    }
