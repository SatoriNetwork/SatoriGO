package com.satori.wallet.satoripage

import com.satori.wallet.satoripage.SatoriPageRules.Bar
import com.satori.wallet.satoripage.SatoriPageRules.Questions
import com.satori.wallet.satoripage.SatoriPageRules.Event
import com.satori.wallet.satoripage.SatoriPageRules.Load
import com.satori.wallet.satoripage.SatoriPageRules.Sight
import com.satori.wallet.satoripage.SatoriPageRules.Where
import org.junit.Assert.assertArrayEquals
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
    fun theWalletKnowsTheSiteByOneName() {
        assertEquals(SatoriPageRules.ORIGIN, SatoriPageRules.origin("https://app.satorinet.io/"))
        assertEquals(SatoriPageRules.ORIGIN, SatoriPageRules.origin("https://app.satorinet.io"))
    }

    @Test
    fun onlyTheSiteGetsTheCameraAndNothingElseOfThePhones() {
        val camera = "android.webkit.resource.VIDEO_CAPTURE"
        val microphone = "android.webkit.resource.AUDIO_CAPTURE"
        assertArrayEquals(arrayOf(camera), SatoriPageRules.grants("https://app.satorinet.io/", arrayOf(microphone, camera)))
        assertArrayEquals(emptyArray<String>(), SatoriPageRules.grants("https://app.satorinet.io/", arrayOf(microphone)))
        assertArrayEquals(emptyArray<String>(), SatoriPageRules.grants("https://evil.example/", arrayOf(camera)))
    }

    @Test
    fun whatIsPutIntoThePageRunsInItsMainFrameAloneInTheOrderGiven() {
        val script = SatoriPageRules.atStart(dark = true, scripts = listOf("relay();", "provider(); // last words", "setup();"))
        assertTrue(script.startsWith("if (window === window.top) {\nwindow.satoriAppTheme = 'dark';\n"))
        assertTrue(script.endsWith("\n}"))
        assertTrue(script.indexOf("relay();") < script.indexOf("provider();"))
        // On lines of their own: a script that ends in a comment does not take the next with it.
        assertTrue(script.contains("// last words\nsetup();"))
        // Said before anything of the site's runs: the site's bar may then stand for the app's.
        assertTrue(script.indexOf("window.satoriAppBar = true;") in 0 until script.indexOf("relay();"))
        assertTrue(SatoriPageRules.atStart(dark = false, scripts = emptyList()).contains("'light'"))
    }

    @Test
    fun aChangeOfLightOrDarkReachesThePageAsItIs() {
        val change = SatoriPageRules.themeChange(dark = false)
        assertTrue(change.contains("localStorage.setItem('satori-theme', 'light')"))
        assertTrue(change.contains("dataset.theme = 'light'"))
        assertTrue(change.contains("window.satoriAppTheme = 'light'"))
    }

    @Test
    fun thePageIsSeenOnlyOnItsTabLoadedAndWithNothingToAskOverIt() {
        val seen = Sight(tab = true, front = true, covered = false, load = Load.SHOWN)
        assertTrue(seen.visible)
        assertTrue(seen.running)
        assertFalse(seen.copy(tab = false).visible)
        assertFalse(seen.copy(covered = true).visible)
        assertFalse(seen.copy(load = Load.LOADING).visible)
        assertFalse(seen.copy(load = Load.FAILED).visible)
        assertFalse(Sight().visible)
    }

    @Test
    fun thePageRestsOffItsTabAndWithTheAppAway() {
        val seen = Sight(tab = true, front = true, covered = false, load = Load.SHOWN)
        assertFalse(seen.copy(tab = false).running)
        assertFalse(seen.copy(front = false).running)
        // Asked over it, or still on its way, it goes on: it waits for the answer, or loads.
        assertTrue(seen.copy(covered = true).running)
        assertTrue(seen.copy(load = Load.LOADING).running)
    }

    @Test
    fun thePageSaysOfASecretThatItIsThereOrGoneAndNothingElse() {
        assertEquals(true, SatoriPageRules.secretSaid("secret:on"))
        assertEquals(false, SatoriPageRules.secretSaid("secret:off"))
        for (other in listOf("secret", "secret:", "SECRET:ON", "secret:on ", "{\"id\":\"1\",\"method\":\"secret:on\"}", "")) {
            assertEquals(other, null, SatoriPageRules.secretSaid(other))
        }
    }

    @Test
    fun thePageSaysOfItsBarThatItIsDrawnOrNotOrThatItsWalletButtonWasPressedAndNothingElse() {
        assertEquals(Bar.ON, SatoriPageRules.barSaid("bar:on"))
        assertEquals(Bar.OFF, SatoriPageRules.barSaid("bar:off"))
        assertEquals(Bar.WALLET, SatoriPageRules.barSaid("bar:wallet"))
        for (other in listOf("bar", "bar:", "BAR:ON", "bar:on ", "secret:on", "{\"id\":\"1\",\"method\":\"bar:wallet\"}", "")) {
            assertEquals(other, null, SatoriPageRules.barSaid(other))
        }
    }

    @Test
    fun thePagesBarStandsOnlyWhileThePageItIsOfIsShown() {
        val shown = Sight(tab = true, load = Load.SHOWN)
        assertFalse(shown.ownBar)
        assertTrue(shown.hearsBar(true).ownBar)
        assertFalse(shown.hearsBar(true).hearsBar(false).ownBar)
        assertFalse(shown.hearsBar(true).copy(load = Load.FAILED).ownBar)
        // Left and come back to, or under an approval, the page says nothing again: its word stands.
        assertTrue(shown.hearsBar(true).copy(tab = false, covered = true).ownBar)

        // A new load: while it lasts there is none, and the new page has its own word to give.
        val anew = shown.hearsBar(true).after(Event.STARTED)
        assertFalse(anew.ownBar)
        assertFalse(anew.after(Event.COMMITTED).after(Event.ARRIVED).ownBar)
        // Said before the web view told of the page, it is the new page's and stays.
        assertTrue(anew.hearsBar(true).after(Event.COMMITTED).after(Event.ARRIVED).ownBar)
        // A load that ends with the old page still there shows it as it was.
        assertTrue(anew.after(Event.ARRIVED).ownBar)
        // A new page says first that it draws none (before its Home), and then that it does: both are heard.
        val none = anew.hearsBar(false).after(Event.COMMITTED).after(Event.ARRIVED)
        assertFalse(none.ownBar)
        assertTrue(none.hearsBar(true).ownBar)
    }

    @Test
    fun theWindowIsSecureForThePagesSecretOnlyWhileThePageIsSeenAndAgainWhenItIsSeenAgain() {
        val seen = Sight(tab = true, front = true, covered = false, load = Load.SHOWN, secret = true)
        assertTrue(seen.secure)
        assertFalse(seen.copy(secret = false).secure)
        assertFalse(seen.copy(tab = false).secure)
        assertFalse(seen.copy(covered = true).secure)
        assertFalse(seen.copy(load = Load.LOADING).secure)
        assertFalse(seen.copy(load = Load.FAILED).secure)
        // The app left, the page still on the screen: Recents and a screenshot take what is there.
        assertTrue(seen.copy(front = false).secure)
        // Left and come back to, the page says nothing again: its word stands.
        assertTrue(seen.copy(tab = false).copy(tab = true).secure)
    }

    // A load can end with the old page still there: an answer with no content, a file handed out.
    @Test
    fun aLoadThatLeavesTheOldPageThereIsSecureAgainAsItShows() {
        val seen = Sight(tab = true, front = true, covered = false, load = Load.SHOWN, secret = true)
        for (before in listOf(seen, seen.after(Event.ASKED))) {
            val loading = before.after(Event.STARTED)
            assertEquals(Load.LOADING, loading.load)
            assertFalse(loading.secure)
            assertTrue(loading.after(Event.ARRIVED).secure)
        }
    }

    @Test
    fun aNewPageOnTheScreenShowsNoSecretUntilItSaysSo() {
        val seen = Sight(tab = true, front = true, covered = false, load = Load.SHOWN).hears(true)
        for (before in listOf(seen, seen.after(Event.ASKED), seen.after(Event.FAILED).after(Event.ASKED))) {
            val there = before.after(Event.STARTED).after(Event.COMMITTED)
            // Gone before the page is on the view again.
            assertFalse(there.secret)
            assertFalse(there.after(Event.ARRIVED).secure)
            assertTrue(there.after(Event.ARRIVED).hears(true).secure)
        }
        // Asked for by the app, with no start told of it.
        assertFalse(seen.after(Event.ASKED).after(Event.COMMITTED).secret)
    }

    // The web view tells of the new page on the screen when it has drawn it: its script may have spoken by then.
    @Test
    fun whatTheNewPageSaidBeforeItWasToldToBeOnTheScreenStands() {
        val seen = Sight(tab = true, front = true, covered = false, load = Load.SHOWN)
        val spoke = seen.after(Event.STARTED).hears(true)
        assertTrue(spoke.after(Event.COMMITTED).secret)
        assertTrue(spoke.after(Event.ARRIVED).after(Event.COMMITTED).secure)
        // The next load is another page: its arrival forgets that word too.
        assertFalse(spoke.after(Event.COMMITTED).after(Event.STARTED).after(Event.COMMITTED).secret)
    }

    @Test
    fun aFrameInsideThePageLoadsWhereItIs() {
        assertEquals(Where.IN_VIEW, where("https://www.youtube.com/embed/x", mainFrame = false))
        assertEquals(Where.IN_VIEW, where("https://app.satorinet.io/frame", mainFrame = false))
    }

    private fun after(vararg events: Event, from: Load = Load.LOADING) = events.fold(from, SatoriPageRules::after)

    // The web view tells of an HTTP error before it tells of the page's start, and then draws the error.
    @Test
    fun anErrorFromTheSiteStandsThroughWhatTheWebViewDrawsAfterIt() {
        assertEquals(Load.FAILED, after(Event.FAILED, Event.STARTED, Event.ARRIVED))
        assertEquals(Load.FAILED, after(Event.FAILED, Event.STARTED, from = Load.SHOWN))
    }

    @Test
    fun aPageThatFailedOpensWhenAskedForAgain() {
        assertEquals(Load.LOADING, after(Event.ASKED, from = Load.FAILED))
        assertEquals(Load.SHOWN, after(Event.ASKED, Event.STARTED, Event.ARRIVED, from = Load.FAILED))
    }

    @Test
    fun aPageOpensAndOneGoneToFromItOpensOrFails() {
        assertEquals(Load.SHOWN, after(Event.STARTED, Event.ARRIVED))
        assertEquals(Load.LOADING, after(Event.STARTED, from = Load.SHOWN))
        assertEquals(Load.FAILED, after(Event.STARTED, Event.FAILED, Event.ARRIVED, from = Load.SHOWN))
    }

    @Test
    fun onlyTheSitesOwnPageFailingCounts() {
        assertTrue(SatoriPageRules.isSitesPage(SatoriPageRules.START, true))
        assertTrue(SatoriPageRules.isSitesPage("https://app.satorinet.io/streams", true))
        assertFalse(SatoriPageRules.isSitesPage("https://app.satorinet.io/assets/logo.png", false))
        assertFalse(SatoriPageRules.isSitesPage("https://elsewhere.example/", true))
    }

    /** What a page was asked, anew or not, as [Questions] have it done. */
    private val done = mutableListOf<String>()
    private val questions = Questions(
        ask = { run -> done.add(if (run) "run" else "status") },
        again = { done.add("again") },
        failed = { done.add("failed") },
    )

    @Test
    fun aPageThatIsThereIsAskedAtOnce() {
        questions.put(true, Load.SHOWN)
        questions.put(false, Load.SHOWN)
        assertEquals(listOf("run", "status"), done)
    }

    @Test
    fun aRunAskedOfAPageOnItsWayIsAskedOnceItIsThereAndOnce() {
        questions.put(true, Load.LOADING)
        questions.stands(Load.LOADING)
        assertEquals(emptyList<String>(), done)
        questions.stands(Load.SHOWN)
        questions.stands(Load.SHOWN)
        assertEquals(listOf("run"), done)
    }

    // "Satori could not be reached" would else stand, and nothing be predicted, for as long as the app lives.
    @Test
    fun aRunAskedOfAPageThatFailedAsksForThePageAnew() {
        questions.put(true, Load.FAILED)
        assertEquals(listOf("again"), done)
        questions.stands(Load.LOADING)
        questions.stands(Load.SHOWN)
        assertEquals(listOf("again", "run"), done)
    }

    @Test
    fun aRunWhosePageDoesNotComeHasFailed() {
        questions.put(true, Load.LOADING)
        questions.stands(Load.FAILED)
        questions.stands(Load.SHOWN)
        assertEquals(listOf("failed"), done)
    }

    @Test
    fun aPageNotThereIsNotAskedWhatStandsNorAskedForAnew() {
        questions.put(false, Load.LOADING)
        questions.put(false, Load.FAILED)
        questions.stands(Load.SHOWN)
        assertEquals(emptyList<String>(), done)
    }

    @Test
    fun aRunOwedIsNotLostToALaterQuestionOfWhatStands() {
        questions.put(true, Load.LOADING)
        questions.put(false, Load.LOADING)
        questions.stands(Load.SHOWN)
        assertEquals(listOf("run"), done)
    }
}
