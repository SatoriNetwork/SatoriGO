package com.satori.wallet.phonedata

import com.satori.wallet.VaultCrypto
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import java.util.Base64
import javax.crypto.KeyGenerator

private val able = Abilities(locationService = true, preciseLocation = true, locationOn = true, allTheTime = true)

class UploaderTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val data by lazy {
        PhoneData(File(tmp.root, "phone-data"), VaultCrypto { key }, "Pixel 7").apply {
            pair(pairingText())
            on = true
        }
    }

    /** A clock that only the pauses and the test move. */
    private var clock = 0L
    private class Sent(val at: Long, val url: String, val headers: Map<String, String>, val body: String)
    private val sent = mutableListOf<Sent>()
    /** The server's answers in turn, null for no network; 200 when the list runs out. */
    private val answers = ArrayDeque<Int?>()
    private var during: () -> Unit = {}

    private val uploader by lazy {
        Uploader(
            data,
            { url, headers, body ->
                sent.add(Sent(clock, url, headers, String(body)))
                during().also { during = {} }
                val status = if (answers.isEmpty()) 200 else answers.removeFirst()
                status ?: throw IOException("no network")
            },
            now = { clock },
            wall = { 1_800_000_000_000 + clock },
            pause = { clock += it },
        )
    }

    private fun take(vararg times: Int) = times.forEach {
        data.take(Fix(lat = 1.0, lon = 2.0, time = it.toLong(), accuracy = 5f, atMs = it * 1000L), PhoneNow(), 0)
    }

    private fun times() = sent.map { JSONObject(it.body).getInt("tst") }
    private val waiting get() = data.status(able).waiting

    @Test
    fun theOldestGoesFirstOneASecondWithTheNeuronsCode() {
        take(1, 2, 3)
        assertNull(uploader.send())
        assertEquals(listOf(1, 2, 3), times())
        assertEquals(listOf(0L, 1000L, 2000L), sent.map { it.at })
        assertEquals(0, waiting)
        assertEquals(1_800_000_002_000, data.status(able).lastSent)
        val first = sent[0]
        assertEquals("https://ingest.example.org/owntracks", first.url)
        assertEquals("application/json", first.headers["Content-Type"])
        assertEquals("Basic " + Base64.getEncoder().encodeToString("$KEY_A:1800000000.c0de".toByteArray()), first.headers["Authorization"])
        assertEquals(KEY_A, first.headers["X-Limit-U"])
        assertEquals(data.device, first.headers["X-Limit-D"])
    }

    @Test
    fun theSecondBetweenPostsHoldsOverTwoRuns() {
        take(1)
        uploader.send()
        clock += 300
        take(2)
        uploader.send()
        assertEquals(listOf(0L, 1000L), sent.map { it.at })
    }

    @Test
    fun aPointTheServerWillNeverTakeIsDropped() {
        for (status in listOf(400, 413)) {
            sent.clear()
            take(1, 2)
            answers.add(status)
            assertNull(uploader.send())
            assertEquals("$status", listOf(1, 2), times())
            assertEquals(0, waiting)
        }
    }

    /** Ingest's 33rd stream, and also what a proxy or a block in front of it answers. */
    @Test
    fun aForbiddenPostKeepsThePointWaitsAndSaysSo() {
        take(1)
        answers.addAll(listOf(403, 403))
        assertEquals(30_000L, uploader.send())
        assertEquals(1, waiting)
        assertEquals(PhoneData.SERVER_REFUSED, data.status(able).problem)
        uploader.networkBack()
        assertEquals("a network coming back changes nothing", 30_000L, uploader.send())
        clock += 30_000
        assertEquals(60_000L, uploader.send())
        clock += 60_000
        assertNull(uploader.send())
        assertEquals(listOf(1, 1, 1), times())
        assertEquals(0, waiting)
        assertNull(data.status(able).problem)
    }

    @Test
    fun aRefusedCodeStopsTheSendingUntilItIsScannedAgain() {
        take(1, 2)
        answers.add(401)
        assertNull(uploader.send())
        assertEquals(listOf(1), times())
        assertEquals(2, waiting)
        assertEquals(PhoneData.SCAN_AGAIN, data.status(able).problem)
        take(3)
        assertNull(uploader.send())
        assertEquals("nothing more goes out", 1, sent.size)

        data.pair(pairingText(password = "1800000500.newer"))
        assertNull(data.status(able).problem)
        assertNull(uploader.send())
        assertEquals(listOf(1, 1, 2, 3), times())
        assertEquals(0, waiting)
    }

    @Test
    fun aRefusalOfACodeAlreadyReplacedSaysNothingAboutTheNewOne() {
        take(1)
        answers.add(401)
        during = { data.pair(pairingText(password = "1800000500.newer")) }
        assertNull(uploader.send())
        assertEquals(listOf(1, 1), times())
        assertNull(data.status(able).problem)
        assertEquals(0, waiting)
    }

    @Test
    fun anAnswerThatArrivesAfterAnotherNeuronWasPairedLeavesNoTrace() {
        take(1)
        during = { data.pair(pairingText(username = KEY_B)) }
        assertNull(uploader.send())
        assertEquals(1, sent.size)
        assertNull(data.status(able).lastSent)
    }

    @Test
    fun noAnswerForANeuronSinceReplacedIsNotSaidOfTheNewOne() {
        take(1)
        answers.add(null)
        during = { data.pair(pairingText(username = KEY_B)) }
        assertNull(uploader.send())
        assertNull(data.status(able).problem)
    }

    @Test
    fun aBusyServerAndNoNetworkKeepThePointAndWaitLonger() {
        for ((status, problem) in listOf(429 to PhoneData.SERVER_BUSY, 503 to PhoneData.SERVER_BUSY, 500 to PhoneData.SERVER_BUSY, null to PhoneData.NO_NETWORK)) {
            uploader.retryNow()
            sent.clear()
            take(1)
            answers.addAll(listOf(status, status, status))
            assertEquals("$status", 30_000L, uploader.send())
            assertEquals(problem, data.status(able).problem)
            assertEquals(1, waiting)

            clock += 10_000
            assertEquals("not before it is due", 20_000L, uploader.send())
            assertEquals(1, sent.size)

            clock += 20_000
            assertEquals(60_000L, uploader.send())
            clock += 60_000
            assertEquals(120_000L, uploader.send())
            clock += 120_000
            assertNull(uploader.send())
            assertEquals(4, sent.size)
            assertEquals(0, waiting)
            assertNull(data.status(able).problem)
        }
    }

    @Test
    fun theWaitStopsGrowingAtAQuarterHour() {
        take(1)
        repeat(20) { answers.add(503) }
        var wait = 0L
        repeat(20) {
            wait = uploader.send()!!
            clock += wait
        }
        assertEquals(900_000L, wait)
    }

    @Test
    fun aNetworkComingBackEndsTheWaitForOneButNotForABusyServer() {
        take(1)
        answers.add(503)
        uploader.send()
        uploader.networkBack()
        assertEquals(30_000L, uploader.send())
        assertEquals(1, sent.size)

        clock += 30_000
        answers.add(null)
        uploader.send()
        uploader.networkBack()
        assertNull(uploader.send())
        assertEquals(0, waiting)
    }

    @Test
    fun forgettingTheNeuronWhileSendingStopsIt() {
        take(1, 2)
        during = { data.forget() }
        assertNull(uploader.send())
        assertEquals(1, sent.size)
        assertEquals(0, waiting)
    }

    @Test
    fun theSwitchTurnedOffStopsIt() {
        take(1, 2)
        during = { data.on = false }
        assertNull(uploader.send())
        assertEquals(1, sent.size)
        assertEquals(1, waiting)
    }
}
