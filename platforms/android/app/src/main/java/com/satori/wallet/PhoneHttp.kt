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
 * Ends a request from another thread ([now]): whoever waits on it gets an [IOException] and never an
 * answer, and its line is closed. For one request; ended before it began, it is never sent. Closing
 * the line is the HTTP's own work and may take it time: [now] is not for a thread others wait on.
 */
class Cancel {
    @Volatile private var asked = false
    @Volatile private var connection: HttpURLConnection? = null

    fun now() {
        asked = true
        connection?.disconnect()
    }

    /** The request's own thread, with its connection: from here on [now] closes it. */
    internal fun watch(made: HttpURLConnection) {
        connection = made
        check()
    }

    internal fun check() {
        if (asked) throw IOException("cancelled")
    }
}

/**
 * One request over the phone's own HTTP. The body goes out and the answer's comes back as the bytes
 * they are: nothing is read as text or as JSON, and nothing is kept or written down.
 *
 * Any status is an answer, a refusal and a redirect too. An [IOException] is none: no network, a
 * connection refused or broken, a server silent for [request]'s time limit, an answer longer than
 * the most it may be, a request ended by its [Cancel].
 */
object PhoneHttp {
    fun request(
        url: String,
        method: String,
        headers: Map<String, String>,
        body: ByteArray?,
        timeoutMs: Int,
        maxAnswerBytes: Int,
        cancel: Cancel? = null,
    ): HttpAnswer {
        val connection = URL(url).openConnection() as? HttpURLConnection ?: throw IOException("Not an http address")
        try {
            cancel?.watch(connection)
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
            }
            connection.connect()
            // Until it is connected there is nothing for [Cancel.now] to close: one that came meanwhile is seen here.
            cancel?.check()
            if (body != null) connection.outputStream.use { it.write(body) }
            val status = connection.responseCode
            if (status < 0) throw IOException("No answer")
            val stream = if (status >= 400) connection.errorStream else connection.inputStream
            val answer = stream?.use { capped(it, maxAnswerBytes) } ?: ByteArray(0)
            val named = connection.headerFields.entries
                .filter { it.key != null }
                .associate { it.key.lowercase() to it.value.joinToString(", ") }
            // Ended while its answer came in: what was read of it, all of it even, is not handed on.
            cancel?.check()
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
