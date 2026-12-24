package com.satori.wallet.phonedata

import com.satori.wallet.BlobFiles
import com.satori.wallet.VaultCrypto
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import javax.crypto.KeyGenerator

/** The screen's asks on a disk that will not do what it is told. */
class PhoneDataAnswersTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val folder get() = File(tmp.root, "phone-data")
    private val data by lazy { PhoneData(folder, VaultCrypto { key }, "Pixel 7") }
    private var runs = 0
    private var ends = 0
    private val answers by lazy {
        PhoneDataAnswers(data, { Abilities(true, true, true, true) }, run = { runs++ }, end = { ends++ })
    }

    private fun words(answer: Result<Status>) = answer.exceptionOrNull()?.message

    private fun paired() = data.apply {
        pair(pairingText())
        on = true
        take(Fix(1.0, 0.0, 1L, 5f, 1000L), PhoneNow(), 1L)
    }

    private fun waiting() = File(folder, "waiting")

    @After
    fun writable() {
        waiting().setWritable(true)
    }

    @Test
    fun asksThatWorkAnswerWithTheStatus() {
        assertEquals("Scan your neuron's code first", words(answers.start()))
        assertTrue(answers.pair(pairingText()).getOrThrow().paired)
        assertTrue(answers.start().getOrThrow().on)
        assertFalse(answers.stop().getOrThrow().on)
        assertFalse(answers.forget().getOrThrow().paired)
        assertEquals(2, runs)
        assertEquals(2, ends)
    }

    @Test
    fun aWrongCodeIsSaidInTheScannersWords() {
        assertEquals("This is not the code your neuron shows", words(answers.pair("hello")))
    }

    @Test
    fun aCodeSaysWhereItSendsAndNothingIsKept() {
        val host = "ingest.satorinet.io." + "a".repeat(60) + ".example:8443"
        assertEquals(host, answers.hostOf(pairingText(url = "https://$host/owntracks")).getOrThrow())
        assertNull(data.neuron())
        assertEquals(emptyList<String>(), BlobFiles(folder).keys())
        assertEquals(0, runs)
        assertEquals("This is not the code your neuron shows", answers.hostOf("hello").exceptionOrNull()?.message)
    }

    @Test
    fun askingWhereACodeSendsLeavesAnEarlierPairingAsItWas() {
        paired()
        val code = BlobFiles(folder).read("code")
        answers.hostOf(pairingText(url = "https://other.example/owntracks", username = KEY_B)).getOrThrow()
        assertEquals(KEY_A, data.neuron()!!.username)
        assertEquals("ingest.example.org", data.neuron()!!.host)
        assertArrayEquals(code, BlobFiles(folder).read("code"))
        assertEquals(1, answers.status().getOrThrow().waiting)
    }

    @Test
    fun aFullDiskIsSaidAndTurnsNothingOn() {
        data.pair(pairingText())
        fullDisk(folder, "on")
        assertEquals("Could not turn it on. Check the phone's free space, then try again.", words(answers.start()))
        assertFalse(data.on)
        assertEquals(0, runs)
        fullDisk(folder, "code")
        assertEquals("Could not keep the code on this phone", words(answers.pair(pairingText(username = KEY_B))))
    }

    @Test
    fun aStopThatFailsLeavesTheSwitchOnAndTheServiceRunning() {
        paired()
        undeletable(folder, "on")
        assertEquals("Could not turn it off. It is still on. Try again.", words(answers.stop()))
        assertTrue(data.on)
        assertEquals(0, ends)
    }

    @Test
    fun aForgetThatCannotEvenTurnItOffKeepsEverything() {
        paired()
        undeletable(folder, "on")
        assertEquals(FORGET_FAILED, words(answers.forget()))
        assertTrue(data.on)
        assertEquals(0, ends)
        assertNotNull(data.neuron())
    }

    @Test
    fun aForgetThatStopsPartWayEndsTheServiceAndKeepsTheCode() {
        paired()
        assertTrue(waiting().setWritable(false))
        assertEquals(FORGET_FAILED, words(answers.forget()))
        assertFalse(data.on)
        assertEquals(1, ends)
        assertNotNull(data.neuron())
        // And it can be asked again.
        writable()
        assertFalse(answers.forget().getOrThrow().paired)
        assertNull(data.neuron())
    }

    @Test
    fun aStatusThatCannotBeReadIsSaid() {
        paired()
        undeletable(folder, "last-sent")
        assertEquals("Could not read the phone data on this phone.", words(answers.status()))
    }

    private companion object {
        const val FORGET_FAILED = "Could not forget this neuron: its code is still on this phone. Try again."
    }
}
