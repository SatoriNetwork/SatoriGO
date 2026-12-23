package com.satori.wallet

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** The real HTTP, against a server that reads each request whole and answers it with the bytes it was told. */
class PhoneHttpTest {
    private class Asked(val head: String, val body: ByteArray)

    private val server = ServerSocket(0, 10, InetAddress.getLoopbackAddress())
    private val url = "http://${server.inetAddress.hostAddress}:${server.localPort}/rpc/base?a=1"
    private val asked = mutableListOf<Asked>()
    private val held = LinkedBlockingQueue<Socket>()

    @After
    fun close() = server.close()

    /**
     * Answers the next requests, one connection each, with [answers] as they are; `null` says nothing and holds the
     * line, and with [thenHolds] every line is held once its answer is written.
     */
    private fun answer(vararg answers: ByteArray?, thenHolds: Boolean = false) {
        thread(isDaemon = true) {
            for (bytes in answers) {
                val socket = server.accept()
                val input = socket.getInputStream()
                val head = StringBuilder()
                while (!head.endsWith("\r\n\r\n")) head.append(input.read().toChar())
                val length = Regex("(?i)content-length: (\\d+)").find(head)?.groupValues?.get(1)?.toInt() ?: 0
                asked.add(Asked(head.toString(), input.readNBytes(length)))
                if (bytes != null) socket.getOutputStream().apply { write(bytes); flush() }
                if (bytes == null || thenHolds) held.add(socket) else socket.close()
            }
        }
    }

    /** A request on a thread of its own, as the plugin makes it: what it came to, an answer or what was thrown. */
    private fun asking(cancel: Cancel): LinkedBlockingQueue<Result<HttpAnswer>> {
        val ended = LinkedBlockingQueue<Result<HttpAnswer>>()
        thread(isDaemon = true) {
            ended.add(runCatching { PhoneHttp.request(url, "GET", emptyMap(), null, 60_000, MAX_ANSWER_BYTES, cancel) })
        }
        return ended
    }

    /** The line the server holds, once the request on it has been read whole (and what there is of an answer written). */
    private fun heldLine() = held.poll(10, TimeUnit.SECONDS) ?: throw AssertionError("no request came")

    /** Whether the far end of [line] is closed: nothing more to read from it, or the line reset. */
    private fun closedByThePhone(line: Socket): Boolean {
        line.soTimeout = 10_000
        return try {
            line.getInputStream().read() < 0
        } catch (e: SocketTimeoutException) {
            false
        } catch (e: IOException) {
            true
        }
    }

    private fun http(status: String, body: ByteArray, vararg headers: String) =
        ("HTTP/1.1 $status\r\n" + headers.joinToString("") { "$it\r\n" } + "Content-Length: ${body.size}\r\nConnection: close\r\n\r\n").toByteArray() + body

    private fun get(timeoutMs: Int = 5_000, most: Int = MAX_ANSWER_BYTES) =
        PhoneHttp.request(url, "GET", mapOf("x-satori-client" to "sgw_token"), null, timeoutMs, most)

    private fun post(body: ByteArray) = PhoneHttp.request(url, "POST", mapOf("content-type" to "application/json"), body, 5_000, MAX_ANSWER_BYTES)

    /** Every value a byte can have, in an order no text encoding would leave alone. */
    private val everyByte = ByteArray(4096) { (it * 31 + it / 256).toByte() }

    @Test
    fun theBodySentAndTheAnswerAreTheBytesTheyWere() {
        assertEquals(256, everyByte.toSet().size)
        answer(http("200 OK", everyByte.reversedArray(), "Content-Type: application/octet-stream"))
        val answer = post(everyByte)
        assertEquals(200, answer.status)
        assertArrayEquals(everyByte.reversedArray(), answer.body)
        assertArrayEquals(everyByte, asked.single().body)
        assertEquals("POST /rpc/base?a=1 HTTP/1.1", asked.single().head.lineSequence().first())
        assertTrue(asked.single().head.contains("\r\ncontent-type: application/json\r\n", ignoreCase = true))
    }

    // Capacitor's own HTTP parses an answer the server calls JSON and writes it again: a number over 2^53 came back rounded.
    @Test
    fun jsonIsNeitherReadNorWrittenAgain() {
        val json = """{ "height":18446744073709551615, "n": 9007199254740993,"e":1.0e2, "s":"\u00e9 \ud83d\ude00 é ₿ 😀" }"""
        answer(http("200 OK", json.toByteArray(), "Content-Type: application/json; charset=utf-8"))
        val answer = post(json.toByteArray())
        assertEquals(json, String(answer.body, Charsets.UTF_8))
        assertEquals(json, String(asked.single().body, Charsets.UTF_8))
        assertEquals("application/json; charset=utf-8", answer.headers["content-type"])
    }

    @Test
    fun aGetSendsItsHeadersAndNoBody() {
        answer(http("200 OK", "[]".toByteArray()))
        assertEquals("[]", String(get().body))
        val head = asked.single().head
        assertEquals("GET /rpc/base?a=1 HTTP/1.1", head.lineSequence().first())
        assertTrue(head.contains("\r\nx-satori-client: sgw_token\r\n", ignoreCase = true))
        assertNull(Regex("(?i)content-length").find(head))
    }

    // A refusal is an answer: the page reads why (a 429's wait, a node's error) from it.
    @Test
    fun aRefusalComesBackWithItsStatusBodyAndHeaders() {
        for (status in listOf(400, 401, 403, 404, 429, 500, 503)) {
            answer(http("$status X", """{"error":"no $status"}""".toByteArray(), "Retry-After: 7", "Content-Type: application/json"))
            val answer = get()
            assertEquals(status, answer.status)
            assertEquals("""{"error":"no $status"}""", String(answer.body))
            assertEquals("7", answer.headers["retry-after"])
        }
    }

    @Test
    fun anAnswerWithNothingInItIsEmpty() {
        answer(http("200 OK", ByteArray(0)), "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n".toByteArray(), http("404 Not Found", ByteArray(0)))
        assertEquals(0, get().body.size)
        val none = post("{}".toByteArray())
        assertEquals(204, none.status)
        assertEquals(0, none.body.size)
        assertEquals(0, get().body.size)
    }

    @Test
    fun aHeaderSentTwiceIsOneWithBoth() {
        answer(http("200 OK", ByteArray(0), "Vary: Origin", "Vary: Accept"))
        assertEquals(setOf("Origin", "Accept"), get().headers["vary"]!!.split(", ").toSet())
    }

    // What goes with a request (the gateway's token, a signed transaction) goes to the address asked, nowhere it points on to.
    @Test
    fun aRedirectIsAnAnswerAndIsNotFollowed() {
        for (status in listOf(301, 302, 307, 308)) {
            answer(http("$status Moved", "there".toByteArray(), "Location: http://elsewhere.invalid/rpc"))
            val answer = post("{}".toByteArray())
            assertEquals(status, answer.status)
            assertEquals("http://elsewhere.invalid/rpc", answer.headers["location"])
        }
        assertEquals(4, asked.size)
    }

    @Test
    fun noServerIsAnIOException() {
        server.close()
        try {
            get()
            fail("answered")
        } catch (e: IOException) {
            assertNull("the token is not in the error", e.message?.takeIf { "sgw_token" in it })
        }
    }

    @Test(timeout = 10_000)
    fun aServerThatSaysNothingIsGivenUpOnAtTheTimeLimit() {
        answer(null)
        val started = System.nanoTime()
        try {
            get(timeoutMs = 300)
            fail("answered")
        } catch (e: SocketTimeoutException) {
            assertTrue((System.nanoTime() - started) / 1_000_000 in 250..5_000)
        }
        assertEquals("asked once, not again", 1, asked.size)
    }

    // A lock ends the wallet's worker: megabytes of blocks still on their way are neither waited for nor kept.
    @Test(timeout = 30_000)
    fun aRequestEndedFromAnotherThreadStopsAtOnceAndItsLineIsClosed() {
        answer(null)
        val cancel = Cancel()
        val ended = asking(cancel)
        val line = heldLine()
        val started = System.nanoTime()
        cancel.now()
        val result = ended.poll(10, TimeUnit.SECONDS) ?: throw AssertionError("still waiting, long after it was ended")
        assertTrue("no answer, and no other failure than none", result.exceptionOrNull() is IOException)
        assertTrue("well under its 60 s", (System.nanoTime() - started) / 1_000_000 < 5_000)
        assertTrue(closedByThePhone(line))
    }

    // The JVM's HTTP, unlike Android's, lets go of a line only between two reads of its answer: so the rest of the
    // answer may still come in after the end, and must not make an answer of it.
    @Test(timeout = 30_000)
    fun aRequestEndedWhileItsAnswerComesGivesNoneThoughTheRestArrives() {
        answer("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhalf".toByteArray(), thenHolds = true)
        val cancel = Cancel()
        val ended = asking(cancel)
        val line = heldLine()
        Thread.sleep(300) // the phone is now reading the answer
        thread(isDaemon = true) { cancel.now() } // as the plugin does: on a thread it can hold up
        Thread.sleep(300)
        line.getOutputStream().apply { write(ByteArray(96)); flush() }
        line.close()
        val result = ended.poll(10, TimeUnit.SECONDS) ?: throw AssertionError("still waiting, long after it was ended")
        assertTrue("no answer: ${result.getOrNull()?.body?.size} bytes", result.exceptionOrNull() is IOException)
    }

    @Test(timeout = 30_000)
    fun aRequestEndedBeforeItBeginsIsNeverSent() {
        answer(http("200 OK", "[]".toByteArray()))
        val cancel = Cancel()
        cancel.now()
        cancel.now() // twice is once
        val result = asking(cancel).poll(10, TimeUnit.SECONDS) ?: throw AssertionError("still waiting")
        assertTrue(result.exceptionOrNull() is IOException)
        assertEquals(0, asked.size)
    }

    // Ended after its answer came, nothing is undone and nothing fails.
    @Test
    fun endingARequestThatIsOverDoesNothing() {
        answer(http("200 OK", "[]".toByteArray()))
        val cancel = Cancel()
        val answer = PhoneHttp.request(url, "GET", emptyMap(), null, 5_000, MAX_ANSWER_BYTES, cancel)
        cancel.now()
        assertEquals("[]", String(answer.body))
    }

    // Half an answer is none: a block list cut short must not be taken for the whole of it.
    @Test
    fun anAnswerCutShortIsAnIOException() {
        answer("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n64\r\nhalf".toByteArray())
        try {
            get()
            fail("answered")
        } catch (e: IOException) {
            // as it should
        }
    }

    @Test
    fun anAnswerLongerThanTheMostItMayBeIsAnIOException() {
        answer(http("200 OK", ByteArray(100)), http("200 OK", ByteArray(101)), http("500 X", ByteArray(101)))
        assertEquals(100, get(most = 100).body.size)
        for (tooLong in 1..2) {
            try {
                get(most = 100)
                fail("answered")
            } catch (e: IOException) {
                // as it should
            }
        }
    }

    @Test
    fun anAddressThatIsNotHttpIsRefused() {
        for (other in listOf("file:///etc/hosts", "content://x/y", "ftp://x/y", "nonsense")) {
            try {
                PhoneHttp.request(other, "GET", emptyMap(), null, 1_000, MAX_ANSWER_BYTES)
                fail("answered $other")
            } catch (e: IOException) {
                // as it should
            }
        }
    }
}
