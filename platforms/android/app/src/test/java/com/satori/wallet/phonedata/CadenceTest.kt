package com.satori.wallet.phonedata

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CadenceTest {
    /** A fix so many metres north of the start, so many seconds in. */
    private fun at(metres: Double, seconds: Long) =
        Fix(lat = 50.0 + metres / 111_195.08, lon = 8.0, time = seconds, accuracy = 10f, atMs = seconds * 1000)

    @Test
    fun distancesAreOnTheGlobe() {
        assertEquals(100.0, metresBetween(at(0.0, 0), at(100.0, 1)), 0.1)
        val london = Fix(51.5074, -0.1278, 0, 0f, 0)
        val paris = Fix(48.8566, 2.3522, 0, 0f, 0)
        assertEquals(343_500.0, metresBetween(london, paris), 1_000.0)
    }

    @Test
    fun theFirstFixIsAPoint() {
        assertTrue(Cadence().moved(at(0.0, 0)))
    }

    @Test
    fun aPointNeedsAHundredMetresAndAMinute() {
        val cadence = Cadence()
        cadence.moved(at(0.0, 0))
        assertFalse("near", cadence.moved(at(99.0, 600)))
        assertFalse("soon", cadence.moved(at(500.0, 53)))
        assertTrue(cadence.moved(at(101.0, 60)))
        assertFalse("measured from the last point", cadence.moved(at(150.0, 300)))
        assertTrue(cadence.moved(at(202.0, 300)))
    }

    /** Asked for one a minute, Android hands a fix over up to a tenth of it early (seen: 55, 56 and 58 s). */
    @Test
    fun aFixHandedOverALittleEarlyIsAPoint() {
        val cadence = Cadence()
        cadence.moved(at(0.0, 0))
        assertTrue(cadence.moved(at(101.0, 55)))
        assertTrue(cadence.moved(at(202.0, 109)))
    }

    @Test
    fun fiveMinutesWithNoPointGiveOneCarefulFixForTheStay() {
        val cadence = Cadence()
        assertNull(cadence.stillDueAt())
        assertFalse(cadence.takeStill(1_000_000))
        cadence.moved(at(0.0, 0))
        assertEquals(300_000L, cadence.stillDueAt())
        assertFalse(cadence.takeStill(299_999))
        assertTrue(cadence.takeStill(300_000))
        assertFalse("once", cadence.takeStill(900_000))
        assertNull(cadence.stillDueAt())
        assertTrue("however near the last one", cadence.careful(at(20.0, 301)))
        assertNull("the careful fix starts no new stay", cadence.stillDueAt())
    }

    @Test
    fun movingOnEndsTheStayAndTheNextOneGetsItsOwn() {
        val cadence = Cadence()
        cadence.moved(at(0.0, 0))
        cadence.takeStill(300_000)
        cadence.careful(at(30.0, 300))
        assertFalse("100 m is measured from the careful fix", cadence.moved(at(120.0, 1000)))
        assertTrue(cadence.moved(at(140.0, 1100)))
        assertEquals(1_400_000L, cadence.stillDueAt())
        assertTrue(cadence.takeStill(1_400_000))
    }

    @Test
    fun aNewPointPutsTheCarefulFixOff() {
        val cadence = Cadence()
        cadence.moved(at(0.0, 0))
        cadence.moved(at(200.0, 250))
        assertFalse(cadence.takeStill(300_000))
        assertTrue(cadence.takeStill(550_000))
    }

    @Test
    fun aFixTooSoonButFarLeavesACarefulFixDueWithItsAlarm() {
        val alarms = mutableListOf<Long>()
        val cadence = Cadence { alarms.add(it) }
        cadence.moved(at(0.0, 0))
        cadence.takeStill(300_000)
        cadence.careful(at(0.0, 300))
        assertEquals(listOf(300_000L), alarms)

        // Left at once. The location service now waits for 100 m from here, so a phone that has
        // arrived says no more: the careful fix is what sends the new place.
        assertFalse(cadence.moved(at(500.0, 330)))
        assertEquals(600_000L, cadence.stillDueAt())
        assertEquals(600_000L, alarms.last())
        assertTrue(cadence.takeStill(600_000))
        assertTrue(cadence.careful(at(520.0, 600)))
    }

    @Test
    fun aFixTooSoonAndNearLeavesTheStayAsItWas() {
        val alarms = mutableListOf<Long>()
        val cadence = Cadence { alarms.add(it) }
        cadence.moved(at(0.0, 0))
        cadence.takeStill(300_000)
        cadence.careful(at(0.0, 300))
        assertFalse(cadence.moved(at(50.0, 330)))
        assertNull(cadence.stillDueAt())
        assertEquals(listOf(300_000L), alarms)
    }

    /** Indoors or out of town a fix can be 1,500 m coarse and hop about while the phone lies still. */
    @Test
    fun aHopShorterThanTheFixsOwnAccuracyIsNotAMove() {
        val coarse = { metres: Double, seconds: Long -> at(metres, seconds).copy(accuracy = 1500f) }
        val cadence = Cadence()
        cadence.moved(at(0.0, 0))
        assertFalse(cadence.moved(coarse(800.0, 250)))
        assertEquals("the stay is not started again", 300_000L, cadence.stillDueAt())
        cadence.takeStill(300_000)
        cadence.careful(at(0.0, 300))
        assertFalse(cadence.moved(coarse(800.0, 330)))
        assertNull("too soon or not, no careful fix is due for it", cadence.stillDueAt())
        assertFalse(cadence.moved(coarse(800.0, 900)))
        assertNull(cadence.stillDueAt())
        assertTrue("past its accuracy it is a move, however coarse", cadence.moved(coarse(1600.0, 1000)))
    }

    @Test
    fun aCarefulFixIsNoCloserThanAMinuteEither() {
        val cadence = Cadence()
        cadence.moved(at(0.0, 0))
        cadence.takeStill(300_000)
        // The phone moved while the careful fix was being taken.
        assertTrue(cadence.moved(at(400.0, 310)))
        assertFalse(cadence.careful(at(400.0, 320)))
    }
}
