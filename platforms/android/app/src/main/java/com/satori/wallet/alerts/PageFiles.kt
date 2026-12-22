package com.satori.wallet.alerts

import java.io.IOException
import java.io.InputStream

/** What a web view is answered in place of the network. */
class Served(val status: Int, val type: String, val body: InputStream)

/** Where the app's own files are served from, as in the app itself. */
const val PAGE_HOST = "localhost"

/**
 * What the check's page is given for [path]: its own files from the app, a 404 for one that
 * is not there (Chromium asks for a favicon by itself; an exception here ends the app), and
 * nothing that is a page from anywhere else. Null lets the request go out: the check's own
 * questions to the chains' servers.
 */
fun served(scheme: String?, host: String?, path: String?, mainFrame: Boolean, open: (String) -> InputStream): Served? {
    if (scheme != "https" || host != PAGE_HOST) {
        return if (mainFrame) nothing(403) else null
    }
    val file = path.orEmpty().trimStart('/')
    val type = when (file.substringAfterLast('.')) {
        "html" -> "text/html"
        "js", "mjs" -> "text/javascript"
        "css" -> "text/css"
        "json" -> "application/json"
        "wasm" -> "application/wasm"
        else -> "application/octet-stream"
    }
    return try {
        Served(200, type, open("public/$file"))
    } catch (e: IOException) {
        nothing(404)
    }
}

private fun nothing(status: Int) = Served(status, "text/plain", "".byteInputStream())
