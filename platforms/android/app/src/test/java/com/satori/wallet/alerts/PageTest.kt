package com.satori.wallet.alerts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.io.FileNotFoundException

/** The check's own page: what it may load. */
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
}
