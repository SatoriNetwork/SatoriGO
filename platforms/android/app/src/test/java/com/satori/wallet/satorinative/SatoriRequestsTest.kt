package com.satori.wallet.satorinative

import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import com.satori.wallet.KeystoreKey
import com.satori.wallet.PhoneKeystore
import com.satori.wallet.VaultCrypto
import com.satori.wallet.satorinative.SatoriSectionRules.Requests
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** The one request the section has with the wallet: held, answered once, and let go at every ending. */
class SatoriRequestsTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val requests = Requests.shared
    private val account = "0x" + "aB".repeat(20)
    private val another = "0x" + "Cd".repeat(20)

    /** The wallet's page as heard: what it was asked and told, by number. */
    private class Page(var hears: Boolean = true) : Requests.Page {
        val asked = mutableListOf<Int>()
        val told = mutableListOf<Int>()
        override fun listening() = hears
        override fun request(id: Int, account: String, method: String, params: String) {
            asked += id
        }
        override fun dropped(id: Int) {
            told += id
        }
    }

    /** What the section heard back, once each. */
    private class Asker : Requests.Asker {
        val heard = mutableListOf<String>()
        override fun yes(result: String) {
            heard += "yes $result"
        }
        override fun no(code: Int, message: String) {
            heard += "no $code"
        }
    }

    private val page = Page()

    private fun ask(to: Page = page) = Asker().also { requests.ask(to, account, "personal_sign", "[]", it) }

    private class Call(data: JSObject) : PluginCall(null, "SatoriSection", "1", "test", data) {
        override fun resolve() {}
        override fun resolve(data: JSObject?) {}
        override fun reject(msg: String?, ex: Exception?) = throw AssertionError(msg, ex)
    }

    private fun keys() = SatoriKeysPlugin().apply {
        val folder = File(tmp.root, "satori-keys")
        val phone = PhoneKeystore()
        open = { SatoriKeysStore(folder, VaultCrypto(KeystoreKey.satoriKeys(folder, phone.store, phone.make))) }
    }

    @Test
    fun `after every ending the next request goes through`() {
        val section = SatoriSectionPlugin()
        fun answer(more: JSObject.() -> Unit) =
            section.answer(Call(JSObject().put("id", page.asked.last()).apply(more)))
        /** A request held, ended by [ending]: what its asker heard. The next then reaches the page under a new number. */
        fun ends(name: String, heard: String, ending: () -> Unit) {
            val asker = ask()
            val number = page.asked.last()
            assertEquals("$name: one at a time", listOf("no -32002"), ask().heard)
            ending()
            assertEquals(name, listOf(heard), asker.heard)
            val next = ask()
            assertEquals("$name: the next", number + 1, page.asked.last())
            assertEquals("$name: the next waits", emptyList<String>(), next.heard)
            // An answer to the one that ended goes nowhere.
            requests.answer(number, "late", 0, "")
            assertEquals("$name: late", emptyList<String>(), next.heard)
            requests.drop()
        }
        ends("answered", "yes 0xfeed") { answer { put("result", "0xfeed") } }
        ends("refused", "no 4001") { answer { put("code", 4001).put("message", "No.") } }
        ends("Satori off, or the wallet removed", "no 4900") {
            keys().remove(Call(JSObject().put("address", account.lowercase())))
        }
        ends("the section started anew, or crashed", "no 4900") { requests.drop() }
        ends("the wallet's page loaded anew", "no 4900") { section.removeAllListeners() }
        assertEquals("each one let go was said to the page", page.asked.size - 2, page.told.size)
    }

    @Test
    fun `what another account is removed for still waits`() {
        val asker = ask()
        keys().remove(Call(JSObject().put("address", another)))
        assertEquals(emptyList<String>(), asker.heard)
        requests.drop()
    }

    @Test
    fun `a request nobody hears is refused at once, and is not held`() {
        page.hears = false
        assertEquals(listOf("no 4900"), ask().heard)
        assertEquals(emptyList<Int>(), page.asked)
        page.hears = true
        assertEquals(emptyList<String>(), ask().heard)
        requests.drop()
    }

    @Test
    fun `the section's plugin hears only while the wallet's page listens`() {
        val section = SatoriSectionPlugin()
        assertFalse(section.listening())
        section.addListener(Call(JSObject().put("eventName", "request")))
        assertTrue(section.listening())
        section.removeAllListeners()
        assertFalse(section.listening())
    }

    @Test
    fun `the wallet's page hears what the section asks, and which request is let go`() {
        val section = SatoriSectionPlugin()
        fun heard(event: String): MutableList<JSObject> {
            val got = mutableListOf<JSObject>()
            section.addListener(object : PluginCall(null, "SatoriSection", "1", "addListener", JSObject().put("eventName", event)) {
                override fun resolve(data: JSObject?) {
                    got += data!!
                }
            })
            return got
        }
        val asked = heard("request")
        val gone = heard("requestDropped")
        section.request(7, account, "personal_sign", "[1]")
        section.dropped(7)
        val request = asked.single()
        assertEquals(7, request.getInt("id"))
        assertEquals(
            listOf(account, "personal_sign", "[1]"),
            listOf("account", "method", "params").map(request::getString),
        )
        assertEquals(7, gone.single().getInt("id"))
    }

    // A send that went unanswered is not a no: the section must not be told it was one.
    @Test
    fun `the section hears the wallet's own code and words`() {
        var heard = ""
        requests.ask(page, account, "eth_sendTransaction", "[]", object : Requests.Asker {
            override fun yes(result: String) {
                heard = result
            }
            override fun no(code: Int, message: String) {
                heard = "$code $message"
            }
        })
        val no = JSObject().put("id", page.asked.last()).put("code", -32603).put("message", "It may have been sent.")
        SatoriSectionPlugin().answer(Call(no))
        assertEquals("-32603 It may have been sent.", heard)
    }

    // The view is Android's, which these tests cannot make: what it calls is read from its source.
    @Test
    fun `the view lets the waiting request go as it starts anew and as it comes down, as after a crash`() {
        fun body(file: String, head: String) =
            File("src/main/java/com/satori/wallet/satorinative/$file").readText().substringAfter(head, "").substringBefore("\n    }")
        for (head in listOf("fun reload() {", "fun destroy() {")) {
            assertTrue(head, "Requests.shared.drop()" in body("SatoriNativeView.kt", head))
        }
        assertTrue("a crash", "view?.destroy()" in body("SatoriSectionPlugin.kt", "override fun lost() {"))
    }
}
