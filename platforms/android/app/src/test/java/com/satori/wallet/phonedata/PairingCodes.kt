package com.satori.wallet.phonedata

import org.json.JSONObject
import java.net.URLEncoder
import java.util.Base64

/** The text of a neuron's code, built as the neuron builds it (`ingest.py` `owntracks_link`). */
fun pairingText(
    url: String = "https://ingest.example.org/owntracks",
    username: String? = KEY_A,
    password: String? = "1800000000.c0de",
    mode: Any? = 3,
): String {
    val config = JSONObject().put("_type", "configuration").put("auth", true)
    mode?.let { config.put("mode", it) }
    config.put("url", url)
    username?.let { config.put("username", it) }
    password?.let { config.put("password", it) }
    return inline(config.toString())
}

fun inline(json: String): String =
    "owntracks:///config?inline=" + URLEncoder.encode(Base64.getEncoder().encodeToString(json.toByteArray()), "UTF-8")

val KEY_A = "a1".repeat(32)
val KEY_B = "b2".repeat(32)
