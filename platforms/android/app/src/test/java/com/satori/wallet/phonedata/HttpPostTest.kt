package com.satori.wallet.phonedata

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread

/** The real HTTP, against a server that reads one request and answers it as told. */
class HttpPostTest {
    private val server = ServerSocket(0, 10, InetAddress.getLoopbackAddress())
    private val url = "http://${server.inetAddress.hostAddress}:${server.localPort}/owntracks"
    private val requests = mutableListOf<String>()

    @After
    fun close() = server.close()

    private fun answer(status: String, vararg headers: String) {
        thread(isDaemon = true) {
            server.accept().use { socket ->
                val input = socket.getInputStream()
                val head = StringBuilder()
                while (!head.endsWith("\r\n\r\n")) head.append(input.read().toChar())
                val length = Regex("(?i)content-length: (\\d+)").find(head)!!.groupValues[1].toInt()
                val body = input.readNBytes(length)
                requests.add(head.toString() + String(body))
                val extra = headers.joinToString("") { "$it\r\n" }
                socket.getOutputStream().write("HTTP/1.1 $status\r\n${extra}Content-Length: 2\r\nConnection: close\r\n\r\n[]".toByteArray())
            }
        }
    }

    private fun post() = HttpPost().post(url, mapOf("Authorization" to "Basic abc", "X-Limit-D" to "pixel-7-9f3a"), "{}".toByteArray())

    @Test
    fun theStatusOfEveryAnswerComesBack() {
        for (status in listOf(200, 400, 401, 403, 429, 503)) {
            answer("$status X", "WWW-Authenticate: Basic realm=\"satori-ingest\"")
            assertEquals(status, post())
        }
        val request = requests.first()
        assertEquals("POST /owntracks HTTP/1.1", request.lineSequence().first())
        assert("Authorization: Basic abc" in request)
        assert("X-Limit-D: pixel-7-9f3a" in request)
        assert(request.endsWith("{}"))
    }

    @Test
    fun theCodeIsNotCarriedToWhereTheServerPoints() {
        answer("307 Temporary Redirect", "Location: http://elsewhere.invalid/owntracks")
        assertEquals(307, post())
        assertEquals(1, requests.size)
    }

    // A server that never stops answering would otherwise fill the app's memory.
    @Test(timeout = 30_000)
    fun anAnswerFarLongerThanAServersIsNotReadToItsEnd() {
        val offered = 64 * 1024 * 1024
        var written = 0
        val answering = thread(isDaemon = true) {
            server.accept().use { socket ->
                val input = socket.getInputStream()
                val head = StringBuilder()
                while (!head.endsWith("\r\n\r\n")) head.append(input.read().toChar())
                input.readNBytes(2) // the body: closing with it unread would reset the connection
                val out = socket.getOutputStream()
                val chunk = ByteArray(64 * 1024)
                runCatching {
                    out.write("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".toByteArray())
                    while (written < offered) {
                        out.write(chunk)
                        written += chunk.size
                    }
                }
            }
        }
        assertEquals(200, post())
        answering.join()
        assertTrue("read all $written bytes", written < offered)
    }

    @Test
    fun noServerIsAnIOException() {
        server.close()
        try {
            post()
            fail("answered")
        } catch (e: IOException) {
            assertNull("the code is not in the error", e.message?.takeIf { "abc" in it })
        }
    }
}
