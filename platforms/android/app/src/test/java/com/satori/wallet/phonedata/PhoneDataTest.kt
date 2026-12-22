package com.satori.wallet.phonedata

import com.satori.wallet.VaultCrypto
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.IOException
import javax.crypto.KeyGenerator

private val able = Abilities(locationService = true, preciseLocation = true, locationOn = true, allTheTime = true)

class PhoneDataTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val folder get() = File(tmp.root, "phone-data")
    private fun phone(crypto: VaultCrypto = VaultCrypto { key }) = PhoneData(folder, crypto, "Pixel 7")

    private fun fix(n: Int) = Fix(lat = n.toDouble(), lon = 0.0, time = n.toLong(), accuracy = 5f, atMs = n * 1000L)

    private fun paired(username: String = KEY_A) = phone().apply {
        pair(pairingText(username = username))
        on = true
    }

    private fun PhoneData.take(n: Int) = take(fix(n), PhoneNow(), n.toLong())

    private fun PhoneData.nextTime() = next()?.let { JSONObject(it.body).getInt("tst") }

    @Test
    fun aFreshInstallIsNotPairedAndSendsNothing() {
        val data = phone()
        data.take(1)
        val status = data.status(able)
        assertEquals(Status(false, null, false, null, 0, null, true), status)
        assertNull(data.next())
    }

    @Test
    fun pairingKeepsTheCodeSealedAndAcrossARestart() {
        paired()
        val again = phone()
        assertEquals("1800000000.c0de", again.neuron()!!.password)
        assertTrue(again.status(able).paired)
        assertEquals("ingest.example.org", again.status(able).host)
        assertTrue(again.on)
        for (file in folder.walk().filter { it.isFile }) {
            val bytes = file.readBytes().toString(Charsets.ISO_8859_1)
            assertFalse(file.name, "c0de" in bytes || "ingest.example.org" in bytes)
        }
    }

    @Test
    fun aBadCodeChangesNothing() {
        val data = paired()
        data.take(1)
        try {
            data.pair(pairingText(mode = 0, username = KEY_B))
        } catch (e: PairingException) {
            // the point of the test
        }
        assertEquals(KEY_A, data.neuron()!!.username)
        assertEquals(1, data.status(able).waiting)
    }

    @Test
    fun pointsAreTakenOnlyWithTheSwitchOn() {
        val data = phone().apply { pair(pairingText()) }
        data.take(1)
        assertEquals(0, data.status(able).waiting)
        data.on = true
        data.take(2)
        assertEquals(1, data.status(able).waiting)
        data.on = false
        assertNull("and go out only with it on", data.next())
        data.on = true
        assertEquals(2, data.nextTime())
    }

    @Test
    fun aNewerCodeOfTheSameNeuronKeepsThePoints() {
        val data = paired()
        data.take(1)
        data.take(2)
        data.pair(pairingText(password = "1800000500.newer"))
        assertEquals(2, data.status(able).waiting)
        assertEquals("1800000500.newer", data.next()!!.neuron.password)
    }

    @Test
    fun anotherNeuronNeverGetsTheFirstOnesPoints() {
        val data = paired()
        data.take(1)
        data.pair(pairingText(username = KEY_B))
        assertEquals(0, data.status(able).waiting)
        assertNull(data.next())
        data.take(2)
        val next = data.next()!!
        assertEquals(KEY_B, next.neuron.username)
        assertEquals(2, data.nextTime())
        // Nor back again.
        data.pair(pairingText())
        assertNull(data.next())
    }

    @Test
    fun aPointLeftForAnotherNeuronByACutShortPairingIsDroppedUnsent() {
        paired().take(1)
        // As if the process died between writing the new code and deleting the old points.
        PointQueue(File(folder, "waiting")).add(KEY_B, """{"tst":9}""")
        val data = phone()
        assertEquals(1, data.nextTime())
        data.answered(data.next()!!, 200, 1)
        assertNull(data.next())
        assertEquals(0, data.status(able).waiting)
    }

    @Test
    fun forgettingDeletesTheCodeAndThePointsAndTurnsItOff() {
        val data = paired()
        data.take(1)
        data.forget()
        assertEquals(Status(false, null, false, null, 0, null, true), data.status(able))
        assertNull(phone().neuron())
        assertFalse(folder.walk().any { it.isFile && it.parentFile!!.name == "waiting" })
    }

    @Test
    fun aPairingThatCannotBeKeptLeavesTheFirstNeuronAndItsPoints() {
        val data = paired()
        data.take(1)
        fullDisk(folder, "code")
        assertThrows(IOException::class.java) { data.pair(pairingText(username = KEY_B)) }
        assertEquals(KEY_A, data.neuron()!!.username)
        assertEquals(1, data.nextTime())
    }

    @Test
    fun aForgetThatStopsPartWayHasNotForgottenTheCode() {
        val data = paired()
        data.take(1)
        val waiting = File(folder, "waiting")
        assertTrue(waiting.setWritable(false))
        try {
            assertThrows(IOException::class.java) { data.forget() }
        } finally {
            waiting.setWritable(true)
        }
        assertTrue(data.status(able).paired)
        assertNotNull("nor on the disk", phone().neuron())
        data.forget()
        assertNull(phone().neuron())
    }

    @Test
    fun aFullDiskDoesNotThrowWhereTheServiceNotesWhetherItRan() {
        // The service's own starts, the app coming to the screen and a restart of the phone come
        // this way, with nobody to catch.
        val data = paired()
        fullDisk(folder, "not-started")
        data.started(false)
        assertFalse(data.mayRun(able.copy(allTheTime = false), outOfSight = true))
    }

    @Test
    fun theDeviceKeepsItsNameOverRestartsAndForgetting() {
        val name = paired().device
        assertTrue(name, Regex("pixel-7-[0-9a-f]{4}").matches(name))
        phone().forget()
        assertEquals(name, phone().device)
        val data = paired()
        data.take(1)
        assertEquals(name.takeLast(2), JSONObject(data.next()!!.body).getString("tid"))
        assertEquals(name, data.next()!!.device)
    }

    @Test
    fun aCodeThatWillNotOpenAsksForAScan() {
        paired()
        val other = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val data = phone(VaultCrypto { other })
        assertNull(data.neuron())
        assertEquals(PhoneData.SCAN_AGAIN, data.status(able).problem)
        assertFalse(data.status(able).paired)
        data.take(1)
        assertNull(data.next())
    }

    @Test
    fun statusSaysWhatIsWrong() {
        val data = paired()
        assertNull(data.status(able).problem)
        assertEquals(PhoneData.LOCATION_OFF, data.status(able.copy(locationOn = false)).problem)
        assertEquals(PhoneData.NO_PERMISSION, data.status(able.copy(preciseLocation = false, locationOn = false)).problem)
        val none = data.status(Abilities(false, false, false, false))
        assertEquals(PhoneData.NO_LOCATION_SERVICE, none.problem)
        assertFalse(none.locationService)
        data.started(false)
        assertEquals(PhoneData.NOT_STARTED_PROBLEM, data.status(able).problem)
        data.started(true)
        assertNull(data.status(able).problem)
        data.on = false
        assertNull("off is not wrong", data.status(Abilities(true, false, false, false)).problem)
    }

    @Test
    fun withoutPreciseLocationNothingRunsWhoeverAsks() {
        // Android starts the service again after killing it for the permission taken back, and it
        // would be given an approximate location while the screen says nothing is sent.
        val data = paired()
        val approximate = able.copy(preciseLocation = false)
        assertFalse(data.mayRun(approximate, outOfSight = true))
        assertFalse(data.mayRun(approximate, outOfSight = false))
        assertEquals(PhoneData.NO_PERMISSION, data.status(approximate).problem)
        assertTrue("the switch stays as the person set it", data.on)
        // Given back, the next ask runs it.
        assertTrue(data.mayRun(able, outOfSight = false))
    }

    @Test
    fun itRunsOnlySwitchedOnPairedAndWithGooglesLocationService() {
        val data = phone()
        data.on = true
        assertFalse("not paired", data.mayRun(able, outOfSight = false))
        data.pair(pairingText())
        assertTrue(data.mayRun(able, outOfSight = false))
        assertFalse(data.mayRun(able.copy(locationService = false), outOfSight = false))
        assertTrue("location off: it waits for it to come back", data.mayRun(able.copy(locationOn = false), outOfSight = false))
        data.on = false
        assertFalse(data.mayRun(able, outOfSight = false))
    }

    @Test
    fun outOfSightItNeedsLocationAllTheTime() {
        val data = paired()
        val whileInUse = able.copy(allTheTime = false)
        assertTrue("on screen it may", data.mayRun(whileInUse, outOfSight = false))
        assertNull(data.status(whileInUse).problem)
        assertFalse(data.mayRun(whileInUse, outOfSight = true))
        assertEquals(PhoneData.NOT_STARTED_PROBLEM, data.status(whileInUse).problem)
    }

    @Test
    fun theStandingNoticeSaysNoMoreThanTheScreen() {
        val data = paired()
        assertEquals(Notice.ON, data.notice(able))
        val off = able.copy(locationOn = false)
        assertEquals(Notice.LOCATION_OFF, data.notice(off))
        assertEquals(PhoneData.LOCATION_OFF, data.status(off).problem)
        // With a point waiting for a network it is still on, which is all the notice says.
        data.take(1)
        data.answered(data.next()!!, null, 2)
        assertEquals(Notice.ON, data.notice(able))
        // A refused code comes first, as on the screen.
        data.answered(data.next()!!, 401, 3)
        assertEquals(Notice.SCAN_AGAIN, data.notice(off))
    }
}
