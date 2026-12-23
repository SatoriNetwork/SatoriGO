package com.satori.wallet.alerts

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AlertsTest {
    private val log = Log()
    private val box = FakeBox(log)
    private val notices = FakeNotices(log)
    private val jobs = FakeJobs()
    private var time = 1_000L
    private val alerts = Alerts(box, notices, jobs) { time }

    private val watch = """{"v":1,"accounts":[{"key":"w1:evrmore"}]}"""

    private fun two(prefix: String = "w1:evrmore") =
        """[{"id":"$prefix|a","walletId":"w1","title":"Received 1 EVR","text":"In One"},{"id":"$prefix|b","walletId":"w1","title":"Received 2 EVR","text":"In One"}]"""

    private fun on(vararg keys: String = arrayOf("w1:evrmore")) {
        alerts.set(true)
        alerts.watch(watch, keys.toList())
        log.events.clear()
        jobs.calls.clear()
    }

    private fun state(key: String) = box.kept["state:$key"]

    @Test
    fun everyNoticeIsPostedBeforeTheAccountsStateIsKept() {
        on()
        alerts.report("w1:evrmore", two(), """{"seen":["a","b"]}""")
        assertEquals(
            listOf("post w1:evrmore|a", "post w1:evrmore|b", "keep state:w1:evrmore"),
            log.events,
        )
        assertEquals("""{"seen":["a","b"]}""", state("w1:evrmore"))
        assertEquals(Alert("w1:evrmore|a", "w1", "Received 1 EVR", "In One"), notices.posted.first())
    }

    @Test
    fun aNoticeKeepsWhereItsTapGoes() {
        on()
        alerts.report("w1:evrmore", two().replace("\"In One\"}]", "\"In One\",\"to\":\"channels\"}]"), """{}""")
        assertEquals(listOf(null, "channels"), notices.posted.map { it.to })
    }

    @Test
    fun aNoticeThatCannotBePostedLeavesTheAccountAsItWas() {
        on()
        notices.broken = "w1:evrmore|b"
        assertThrows(Exception::class.java) { alerts.report("w1:evrmore", two(), "{}") }
        assertNull(state("w1:evrmore"))
    }

    @Test
    fun withNoticesTurnedOffNothingIsRunAndNothingKept() {
        on()
        notices.on = false
        assertNull(alerts.input())
        assertThrows(Exception::class.java) { alerts.report("w1:evrmore", two(), "{}") }
        // Not even a first look, which tells nothing: what it noted would never be told.
        assertThrows(Exception::class.java) { alerts.report("w1:evrmore", "[]", "{}") }
        assertNull(state("w1:evrmore"))
        assertTrue(notices.posted.isEmpty())
    }

    @Test
    fun aStateThePhoneDoesNotKeepIsAFailedReport() {
        on()
        box.full = true
        assertThrows(Exception::class.java) { alerts.report("w1:evrmore", "[]", "{}") }
    }

    @Test
    fun offCancelsTheJobsAndClearsEverythingKept() {
        on()
        alerts.report("w1:evrmore", two(), "{}")
        alerts.ran(true)
        alerts.set(false)
        assertEquals(listOf("cancel"), jobs.calls)
        assertEquals(emptyMap<String, String>(), box.kept)
        assertFalse(alerts.on)
    }

    @Test
    fun aRunStillGoingAfterOffTellsNothingAndKeepsNothing() {
        on()
        alerts.set(false)
        assertThrows(Exception::class.java) { alerts.report("w1:evrmore", two(), "{}") }
        alerts.ran(true)
        assertTrue(notices.posted.isEmpty())
        assertEquals(emptyMap<String, String>(), box.kept)
    }

    @Test
    fun switchingOnSetsTheQuarterHourRunAndLooksAtOnce() {
        alerts.set(true)
        assertEquals(listOf("every", "now"), jobs.calls)
    }

    @Test
    fun nothingGivenWhileOffIsKept() {
        alerts.watch(watch, listOf("w1:evrmore"))
        alerts.shown("w1:evrmore", "{}")
        assertEquals(emptyMap<String, String>(), box.kept)
        assertEquals(emptyList<String>(), jobs.calls)
    }

    @Test
    fun theOpenAppIsToldTheWatchListKept() {
        assertNull(alerts.watching())
        on()
        assertEquals(watch, alerts.watching())
        alerts.set(false)
        assertNull(alerts.watching())
    }

    @Test
    fun whatTheAppShowedIsHandedToTheCheckBesideTheState() {
        on()
        alerts.report("w1:evrmore", "[]", """{"tip":7}""")
        alerts.shown("w1:evrmore", """{"txids":["a"]}""")
        val input = JSONObject(alerts.input()!!)
        assertEquals("a", input.getJSONObject("shown").getJSONObject("w1:evrmore").getJSONArray("txids").getString(0))
        assertEquals(7, input.getJSONObject("state").getJSONObject("w1:evrmore").getInt("tip"))
        // One writer each: a run's report leaves what was shown, and showing leaves the state.
        alerts.report("w1:evrmore", "[]", """{"tip":8}""")
        assertEquals("""{"txids":["a"]}""", box.kept["shown:w1:evrmore"])
        alerts.shown("w1:evrmore", "{}")
        assertEquals("""{"tip":8}""", state("w1:evrmore"))
    }

    @Test
    fun whatWasShownGoesWithItsAccount() {
        on("w1:evrmore", "w2:evrmore")
        alerts.shown("w1:evrmore", "1")
        alerts.shown("w2:evrmore", "2")
        alerts.watch(watch, listOf("w2:evrmore"))
        assertNull(box.kept["shown:w1:evrmore"])
        assertEquals("2", box.kept["shown:w2:evrmore"])
    }

    @Test
    fun anAccountNotWatchedBeforeIsLookedAtAtOnce() {
        on("w1:evrmore")
        alerts.watch(watch, listOf("w1:evrmore"))
        assertEquals(emptyList<String>(), jobs.calls)
        alerts.watch(watch, listOf("w1:evrmore", "w2:evrmore"))
        assertEquals(listOf("now"), jobs.calls)
    }

    @Test
    fun theStateOfAnAccountNoLongerWatchedIsDropped() {
        on("w1:evrmore", "w2:evrmore")
        alerts.report("w1:evrmore", "[]", "1")
        alerts.report("w2:evrmore", "[]", "2")
        alerts.watch(watch, listOf("w2:evrmore"))
        assertNull(state("w1:evrmore"))
        assertEquals("2", state("w2:evrmore"))
    }

    @Test
    fun aWalletRemovedWhileARunIsOutIsNeitherToldNorKept() {
        on("w1:evrmore", "w2:evrmore")
        alerts.watch(watch, listOf("w2:evrmore"))
        assertThrows(Exception::class.java) { alerts.report("w1:evrmore", two(), "{}") }
        assertTrue(notices.posted.isEmpty())
        assertNull(state("w1:evrmore"))
    }

    @Test
    fun thePageIsGivenTheWatchListAndEachState() {
        on("w1:evrmore", "w\"2:base")
        alerts.report("w1:evrmore", "[]", """{"tip":7}""")
        alerts.report("w\"2:base", "[]", """{"block":9}""")
        val input = JSONObject(alerts.input()!!)
        assertEquals("w1:evrmore", input.getJSONObject("watch").getJSONArray("accounts").getJSONObject(0).getString("key"))
        assertEquals(7, input.getJSONObject("state").getJSONObject("w1:evrmore").getInt("tip"))
        assertEquals(9, input.getJSONObject("state").getJSONObject("w\"2:base").getInt("block"))
    }

    @Test
    fun thereIsNothingToRunWhenOffOrWithNothingToWatch() {
        assertNull(alerts.input())
        alerts.set(true)
        assertNull("no watch list yet", alerts.input())
        alerts.watch(watch, listOf("w1:evrmore"))
        assertTrue(alerts.input() != null)
        alerts.set(false)
        assertNull(alerts.input())
    }

    @Test
    fun withNoAccountToWatchThereIsNothingToRun() {
        alerts.set(true)
        alerts.watch("""{"v":1,"accounts":[]}""", emptyList())
        assertNull("a watch list of only wallets that cannot be watched", alerts.input())
        alerts.watch(watch, listOf("w1:evrmore"))
        assertTrue(alerts.input() != null)
        alerts.watch("""{"v":1,"accounts":[]}""", emptyList())
        assertNull("its one account gone", alerts.input())
    }

    @Test
    fun theStatusCountsTheAccountsKeptAndSaysNoneBeforeItIsToldWhatToWatch() {
        assertNull(alerts.status().watched)
        alerts.set(true)
        assertNull("on, and the open app has not said what to watch yet", alerts.status().watched)
        alerts.watch("""{"v":1,"accounts":[]}""", emptyList())
        assertEquals("told to watch nothing", 0, alerts.status().watched)
        alerts.watch(watch, listOf("w1:evrmore", "w2:evrmore"))
        assertEquals(2, alerts.status().watched)
        alerts.set(false)
        assertNull(alerts.status().watched)
    }

    @Test
    fun whenTheLastRunEndedAndWhetherAServerAnsweredAreKept() {
        on()
        assertNull(alerts.status().lastRun)
        time = 5_000
        alerts.ran(true)
        assertEquals(Status(on = true, allowed = true, lastRun = 5_000, answered = true, watched = 1), alerts.status())
        time = 9_000
        alerts.ran(false)
        assertEquals(Status(on = true, allowed = true, lastRun = 9_000, answered = false, watched = 1), alerts.status())
    }

    @Test
    fun aRunsEndThePhoneDoesNotKeepThrowsNothing() {
        on()
        time = 2_000
        alerts.ran(true)
        box.full = true
        time = 3_000
        alerts.ran(false)
        assertEquals("the run before", 2_000L, alerts.status().lastRun)
        assertTrue(alerts.status().answered)
    }

    @Test
    fun theAppOpenedSetsTheRunAgainOnlyWhileOn() {
        alerts.appStarted()
        assertEquals(emptyList<String>(), jobs.calls)
        on()
        alerts.appStarted()
        assertEquals(listOf("every"), jobs.calls)
    }

    @Test
    fun aTapNamesItsWalletOnceAndNotFromRecents() {
        assertEquals("w2", tappedWallet("satori-alert", "w2", fromHistory = false))
        assertNull(tappedWallet("satori-alert", "w2", fromHistory = true))
        assertNull(tappedWallet("https", "w2", fromHistory = false))
        assertNull(tappedWallet(null, null, fromHistory = false))
    }
}
