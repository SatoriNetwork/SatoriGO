package com.satori.wallet.phonedata

import org.json.JSONObject
import java.net.URI
import java.net.URLDecoder
import java.util.Base64

/**
 * A neuron to send to, as its code gives it. [username] is the neuron's key and stays the same over
 * new codes; [password] changes with each. The two are a bearer credential: nothing prints them.
 */
class Neuron(val url: String, val username: String, val password: String) {
    /** The host the person is shown. */
    val host: String get() = URI(url).rawAuthority

    override fun toString() = "Neuron($host)"
}

/** The text is not a neuron's code. It says nothing of the text, which holds a credential. */
class PairingException : Exception("This is not the code your neuron shows")

private const val PREFIX = "owntracks:///config?inline="

/** OwnTracks' `mode` for posting over HTTP. */
private const val HTTP_MODE = 3

/**
 * The text of the neuron's QR code: `owntracks:///config?inline=` and a percent-encoded base64
 * JSON configuration. Only HTTP mode, to an https address ending `/owntracks`, with a username and
 * a password, is taken.
 */
fun readPairing(text: String): Neuron =
    try {
        parse(text.trim())
    } catch (e: Exception) {
        // Without the cause: a parser's message quotes what it could not read.
        throw PairingException()
    }

private fun parse(text: String): Neuron {
    require(text.startsWith(PREFIX))
    val inline = text.removePrefix(PREFIX).substringBefore('&')
    // A raw + is base64's own here, not a space.
    val base64 = URLDecoder.decode(inline.replace("+", "%2B"), "UTF-8")
    val config = JSONObject(String(Base64.getDecoder().decode(base64), Charsets.UTF_8))
    require((config.get("mode") as? Number)?.toInt() == HTTP_MODE)

    val url = config.get("url") as String
    val uri = URI(url)
    require(uri.scheme.equals("https", ignoreCase = true) && !uri.host.isNullOrEmpty())
    require(uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null)
    require(uri.path.endsWith("/owntracks"))

    val username = config.get("username") as String
    val password = config.get("password") as String
    // They go into request headers, and Basic splits the two at the first colon.
    require(isToken(username) && ':' !in username && isToken(password))
    return Neuron(url, username, password)
}

private fun isToken(value: String) = value.isNotEmpty() && value.all { it in '!'..'~' }
