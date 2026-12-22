package com.satori.wallet.phonedata

import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.Base64
import kotlin.math.min

/** One POST: the server's status, or an [IOException] when there was no answer. */
fun interface Post {
    fun post(url: String, headers: Map<String, String>, body: ByteArray): Int
}

/** [Post] over the phone's own HTTP. */
class HttpPost : Post {
    override fun post(url: String, headers: Map<String, String>, body: ByteArray): Int {
        val connection = URL(url).openConnection() as HttpURLConnection
        connection.requestMethod = "POST"
        connection.doOutput = true
        // The code goes to the address the neuron gave, nowhere it points on to.
        connection.instanceFollowRedirects = false
        connection.connectTimeout = Tuning.HTTP_TIMEOUT_MS
        connection.readTimeout = Tuning.HTTP_TIMEOUT_MS
        headers.forEach(connection::setRequestProperty)
        connection.outputStream.use { it.write(body) }
        val status = connection.responseCode
        // Read to the end, so the connection serves the next point. An answer longer than any
        // neuron's server gives is dropped with its connection.
        (if (status >= 400) connection.errorStream else connection.inputStream)?.use {
            if (!drained(it)) connection.disconnect()
        }
        return status
    }

    /** Reads [stream] to its end, keeping nothing; false if it is longer than a server's answer. */
    private fun drained(stream: InputStream): Boolean {
        val buffer = ByteArray(8 * 1024)
        var total = 0
        while (total <= Tuning.MAX_ANSWER_BYTES) total += stream.read(buffer).also { if (it < 0) return true }
        return false
    }
}

/**
 * Sends what waits, oldest first, at most one a second. Used by one thread.
 *
 * @param now milliseconds on a clock that only goes forward
 * @param wall unix milliseconds
 * @param awake called before each post, to keep the CPU awake through it
 */
class Uploader(
    private val data: PhoneData,
    private val post: Post,
    private val now: () -> Long,
    private val wall: () -> Long = System::currentTimeMillis,
    private val pause: (Long) -> Unit = Thread::sleep,
    private val awake: () -> Unit = {},
) {
    private var lastPost: Long? = null
    private var failures = 0
    private var notBefore = 0L
    private var offline = false

    /** Returns how long until it is worth trying again, or null when no wait will change anything. */
    fun send(): Long? {
        while (true) {
            if (data.next() == null) return null
            val wait = notBefore - now()
            if (wait > 0) return wait
            val gap = lastPost?.let { it + Tuning.SEND_GAP_MS - now() } ?: 0
            if (gap > 0) pause(gap)
            // Read again after the pause: the neuron may have been forgotten in it.
            val point = data.next() ?: return null
            awake()
            lastPost = now()
            val status = try {
                post.post(point.neuron.url, headers(point), point.body.toByteArray(Charsets.UTF_8))
            } catch (e: Exception) {
                null
            }
            when (data.answered(point, status, wall())) {
                Next.GO_ON -> failures = 0
                Next.STOP -> return null
                Next.WAIT -> {
                    offline = status == null
                    val delay = min(Tuning.RETRY_FIRST_MS shl min(failures++, 16), Tuning.RETRY_LONGEST_MS)
                    notBefore = now() + delay
                    return delay
                }
            }
        }
    }

    /** The phone has a network again: a wait for the want of one is over. A busy server's is not. */
    fun networkBack() {
        if (offline) retryNow()
    }

    /** Forgets the wait, as after a new code. */
    fun retryNow() {
        offline = false
        failures = 0
        notBefore = 0
    }

    private fun headers(point: Outgoing) = mapOf(
        "Content-Type" to "application/json",
        "Authorization" to "Basic " + Base64.getEncoder()
            .encodeToString("${point.neuron.username}:${point.neuron.password}".toByteArray(Charsets.UTF_8)),
        "X-Limit-U" to point.neuron.username,
        "X-Limit-D" to point.device,
    )
}
