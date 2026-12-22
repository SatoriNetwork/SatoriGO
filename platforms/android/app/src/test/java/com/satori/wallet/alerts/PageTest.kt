package com.satori.wallet.alerts

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.FileNotFoundException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Base64
import kotlin.concurrent.thread

/** The check's own page: what it may load, and its one way out by the phone's own HTTP. */
class PageTest {
    private val files = mapOf("public/alerts.html" to "<page>", "public/assets/a.js" to "js")
    private fun open(path: String) = files[path]?.byteInputStream() ?: throw FileNotFoundException(path)

    private fun load(url: String, mainFrame: Boolean = false): Served? {
        val (scheme, rest) = url.split("://", limit = 2)
        return served(scheme, rest.substringBefore('/'), "/" + rest.substringAfter('/', ""), mainFrame, ::open)
    }

    @Test
    fun itsOwnFilesAreServedAsWhatTheyAre() {
        val page = load("https://localhost/alerts.html", mainFrame = true)!!
        assertEquals(200, page.status)
        assertEquals("text/html", page.type)
        assertEquals("<page>", page.body.reader().readText())
        assertEquals("text/javascript", load("https://localhost/assets/a.js")!!.type)
    }

    @Test
    fun aFileThatIsNotThereIsA404AndNoCrash() {
        assertEquals(404, load("https://localhost/favicon.ico")!!.status)
    }

    @Test
    fun noPageFromElsewhereIsLoaded() {
        assertEquals(403, load("https://example.com/alerts.html", mainFrame = true)!!.status)
        assertEquals(403, load("http://localhost/alerts.html", mainFrame = true)!!.status)
    }

    /** What the check asks of the chains' servers is the page's own to send. */
    @Test
    fun theChecksOwnRequestsGoOut() {
        assertNull(load("https://mainnet.base.org/"))
    }

    private val server = ServerSocket(0, 10, InetAddress.getLoopbackAddress())
    private val url = "http://${server.inetAddress.hostAddress}:${server.localPort}/prices"
    private val requests = mutableListOf<String>()

    @After
    fun close() = server.close()

    private fun answer(status: String, body: String = "[]", vararg headers: String) {
        thread(isDaemon = true) {
            server.accept().use { socket ->
                val input = socket.getInputStream()
                val head = StringBuilder()
                while (!head.endsWith("\r\n\r\n")) head.append(input.read().toChar())
                val length = Regex("(?i)content-length: (\\d+)").find(head)?.groupValues?.get(1)?.toInt() ?: 0
                requests.add(head.toString() + String(input.readNBytes(length)))
                val extra = headers.joinToString("") { "$it\r\n" }
                val out = socket.getOutputStream()
                out.write("HTTP/1.1 $status\r\n${extra}Content-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray())
                out.flush()
            }
        }
    }

    private fun ask(url: String = this.url, method: String = "GET", data: String? = null, scheme: String = "http", cap: Int = 100) =
        JSONObject(
            pageHttp(
                JSONObject().put("url", url).put("method", method).put("body", data?.let { Base64.getEncoder().encodeToString(it.toByteArray()) })
                    .put("headers", JSONObject().put("x-satori-client", "token"))
                    .put("timeoutMs", 5_000).toString(),
                scheme, cap,
            ),
        )

    private fun JSONObject.data() = String(Base64.getDecoder().decode(getString("body")))

    @Test
    fun theAnswerComesBackWithItsStatusAndHeaders() {
        answer("200 OK", """{"evr":1}""", "Content-Type: application/json")
        val got = ask()
        assertEquals(200, got.getInt("status"))
        assertEquals("""{"evr":1}""", got.data())
        assertEquals("application/json", got.getJSONObject("headers").getString("content-type"))
        assertTrue("x-satori-client: token" in requests[0])
    }

    @Test
    fun aBodyIsSentAndARefusalReadToo() {
        answer("429 Too Many", "slow")
        val got = ask(method = "POST", data = """{"id":1}""")
        assertEquals(429, got.getInt("status"))
        assertEquals("slow", got.data())
        assertTrue(requests[0].startsWith("POST /prices"))
        assertTrue(requests[0].endsWith("""{"id":1}"""))
    }

    @Test
    fun onlyHttpsIsAsked() {
        // The server would answer: only the rule keeps the request from it.
        answer("200 OK")
        val got = ask(scheme = "https")
        assertTrue(got.has("error"))
        assertTrue(requests.isEmpty())
    }

    @Test
    fun aRedirectIsNotFollowed() {
        answer("307 Temporary Redirect", "", "Location: ${url.replace("prices", "elsewhere")}")
        assertEquals(307, ask().getInt("status"))
        assertEquals(1, requests.size)
    }

    @Test
    fun anAnswerLongerThanTheCapIsRefused() {
        answer("200 OK", "x".repeat(101))
        assertTrue(ask().has("error"))
        answer("200 OK", "x".repeat(100))
        assertEquals(100, ask().data().length)
    }
}
