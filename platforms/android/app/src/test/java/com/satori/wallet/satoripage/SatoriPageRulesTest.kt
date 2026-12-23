package com.satori.wallet.satoripage

import com.satori.wallet.satoripage.SatoriPageRules.Where
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Who reaches the wallet from the Satori view, and where an address it is sent to opens. */
class SatoriPageRulesTest {
    private fun where(url: String, mainFrame: Boolean = true) = SatoriPageRules.opens(url, mainFrame)

    @Test
    fun theSitesOwnPageReachesTheWallet() {
        assertTrue(SatoriPageRules.reachesWallet("https://app.satorinet.io", true))
        // The same origin written with its root: no other origin is written so.
        assertTrue(SatoriPageRules.reachesWallet("https://app.satorinet.io/", true))
    }

    @Test
    fun aFrameInsideThePageDoesNotEvenTheSitesOwn() {
        assertFalse(SatoriPageRules.reachesWallet("https://app.satorinet.io", false))
    }

    @Test
    fun noOtherOriginReachesTheWallet() {
        val others = listOf(
            "http://app.satorinet.io",
            "https://app.satorinet.io:8443",
            "https://satorinet.io",
            "https://www.app.satorinet.io",
            "https://app.satorinet.io.evil.example",
            "https://evil.example",
            "https://app.satorinet.io//",
            "https://app.satorinet.io/x",
            "https://APP.SATORINET.IO",
            "file://",
            "null",
            "",
        )
        for (origin in others) assertFalse(origin, SatoriPageRules.reachesWallet(origin, true))
    }

    @Test
    fun anAddressOfTheSiteStaysInTheView() {
        assertEquals(Where.IN_VIEW, where(SatoriPageRules.START))
        assertEquals(Where.IN_VIEW, where("https://app.satorinet.io/"))
        assertEquals(Where.IN_VIEW, where("https://app.satorinet.io/streams?of=mine#top"))
    }

    @Test
    fun anyOtherWebAddressOpensInThePhonesBrowser() {
        val others = listOf(
            "https://satorinet.io/",
            "https://github.com/SatoriNetwork",
            "http://app.satorinet.io/",
            "https://app.satorinet.io:8443/",
            "https://app.satorinet.io.evil.example/",
            "https://app.satorinet.io@evil.example/",
            "https://evil.example/https://app.satorinet.io/",
            "https://app.satorinet.io",
        )
        for (url in others) assertEquals(url, Where.IN_BROWSER, where(url))
    }

    @Test
    fun whatIsNoWebAddressOpensNowhere() {
        val others = listOf(
            "intent://app.satorinet.io/#Intent;scheme=https;package=evil.example;end",
            "file:///data/data/com.satori.wallet/files/vault",
            "content://com.satori.wallet.files/vault",
            "javascript:alert(1)",
            "data:text/html,<script>1</script>",
            "blob:https://app.satorinet.io/0b1e",
            "market://details?id=evil.example",
            "about:blank",
            "HTTPS://evil.example/",
            "",
        )
        for (url in others) assertEquals(url, Where.NOWHERE, where(url))
    }

    @Test
    fun aFrameInsideThePageLoadsWhereItIs() {
        assertEquals(Where.IN_VIEW, where("https://www.youtube.com/embed/x", mainFrame = false))
        assertEquals(Where.IN_VIEW, where("https://app.satorinet.io/frame", mainFrame = false))
    }
}
