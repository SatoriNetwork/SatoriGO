package com.satori.wallet

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL

/** What a server answered: its headers by name in lower case (one sent twice joined by ", "), its body as it came. */
class HttpAnswer(val status: Int, val headers: Map<String, String>, val body: ByteArray)

/** An answer longer than this is not any server's of ours. */
const val MAX_ANSWER_BYTES = 8 * 1024 * 1024

/**
 * One request over the phone's own HTTP. The body goes out and the answer's comes back as the bytes
 * they are: nothing is read as text or as JSON, and nothing is kept or written down.
 *
 * Any status is an answer, a refusal and a redirect too. An [IOException] is none: no network, a
 * connection refused or broken, a server silent for [request]'s time limit, an answer longer than
 * the most it may be.
 */
object PhoneHttp {
    fun request(url: String, method: String, headers: Map<String, String>, body: ByteArray?, timeoutMs: Int, maxAnswerBytes: Int): HttpAnswer {
        val connection = URL(url).openConnection() as? HttpURLConnection ?: throw IOException("Not an http address")
        try {
            connection.requestMethod = method
            // What goes with the request (the gateway's token) goes to the address asked, nowhere it points on to.
            connection.instanceFollowRedirects = false
            connection.connectTimeout = timeoutMs
            connection.readTimeout = timeoutMs
            headers.forEach(connection::setRequestProperty)
            if (body != null) {
                connection.doOutput = true
                // Sent as it is written, not gathered first; and a body once sent is never sent again unasked.
                connection.setFixedLengthStreamingMode(body.size)
                connection.outputStream.use { it.write(body) }
            }
            val status = connection.responseCode
            if (status < 0) throw IOException("No answer")
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            val answer = stream?.use { capped(it, maxAnswerBytes) } ?: ByteArray(0)
            val named = connection.headerFields.entries
                .filter { it.key != null }
                .associate { it.key.lowercase() to it.value.joinToString(", ") }
            return HttpAnswer(status, named, answer)
        } finally {
            connection.disconnect()
        }
    }
    private fun capped(stream: InputStream, cap: Int): ByteArray {
        val got = ByteArrayOutputStream()
        val buffer = ByteArray(8 * 1024)
        while (true) {
            val read = stream.read(buffer)
            if (read < 0) return got.toByteArray()
            if (got.size() + read > cap) throw IOException("the answer is too long")
            got.write(buffer, 0, read)
        }
    }
}
