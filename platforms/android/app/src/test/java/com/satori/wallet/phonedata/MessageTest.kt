package com.satori.wallet.phonedata

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class MessageTest {
    private val fix = Fix(
        lat = 51.5007,
        lon = -0.1246,
        time = 1_800_000_000,
        accuracy = 12.2f,
        atMs = 5_000,
        altitude = 35.6,
        speed = 10f,
    )

    @Test
    fun itIsTheMessageOwnTracksSends() {
        val json = JSONObject(message(fix, PhoneNow(battery = 81, charging = 1, connection = "w"), "3f", 1_800_000_900))
        assertEquals("location", json.getString("_type"))
        assertEquals(51.5007, json.getDouble("lat"), 0.0)
        assertEquals(-0.1246, json.getDouble("lon"), 0.0)
        assertEquals("tst is the fix's own time", 1_800_000_000, json.getLong("tst"))
        assertEquals(1_800_000_900, json.getLong("created_at"))
        assertEquals(13, json.getInt("acc"))
        assertEquals("3f", json.getString("tid"))
        assertEquals(36, json.getInt("alt"))
        assertEquals(36, json.getInt("vel"))
        assertEquals(81, json.getInt("batt"))
        assertEquals(1, json.getInt("bs"))
        assertEquals("w", json.getString("conn"))
    }

    @Test
    fun whatCannotBeToldIsLeftOutButNeverTheAccuracy() {
        val json = JSONObject(message(fix.copy(accuracy = 0f, altitude = null, speed = null), PhoneNow(), "3f", 1))
        assertEquals("0 would read as a perfect fix", 1, json.getInt("acc"))
        for (field in listOf("alt", "vel", "batt", "bs", "conn")) assertFalse(field, json.has(field))
    }

    @Test
    fun theDeviceIsTheModelAndFourHexOfTheInstall() {
        assertEquals("pixel-7-pro-9f3a", deviceName("Pixel 7 Pro", "9f3ab01c"))
        assertEquals("sm-g991b-ds-9f3a", deviceName(" SM-G991B/DS ", "9f3ab01c"))
        assertEquals("android-9f3a", deviceName("(***)", "9f3ab01c"))
    }

    @Test
    fun aLongModelKeepsItsHexWithinWhatIngestKeeps() {
        val name = deviceName("The Very Long Model Name Of A Phone 5G", "9f3ab01c")
        assertEquals("the-very-long-model-name-of-9f3a", name)
        assertEquals(32, name.length)
        assertEquals("abcdefghijklmnopqrstuvwxyz-9f3a", deviceName("abcdefghijklmnopqrstuvwxyz 123", "9f3ab01c"))
    }
}
