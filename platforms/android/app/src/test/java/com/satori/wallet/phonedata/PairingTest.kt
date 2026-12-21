package com.satori.wallet.phonedata

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test

class PairingTest {
    /** The neuron's own `owntracks_link`, run on a made-up username and password. */
    private val fromTheNeuron =
        "owntracks:///config?inline=eyJfdHlwZSI6ImNvbmZpZ3VyYXRpb24iLCJtb2RlIjozLCJ1cmwiOiJodHRwczovL2luZ2VzdC5leGFtcGxlLm9yZy9vd250cmFja3MiLCJhdXRoIjp0cnVlLCJ1c2VybmFtZSI6ImFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWJhYmFiYWIiLCJwYXNzd29yZCI6IjE4MDAwMDAwMDAuY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2RjZGNkY2QifQ%3D%3D"

    @Test
    fun theNeuronsCodeIsRead() {
        val neuron = readPairing(fromTheNeuron)
        assertEquals("https://ingest.example.org/owntracks", neuron.url)
        assertEquals("ingest.example.org", neuron.host)
        assertEquals("ab".repeat(32), neuron.username)
        assertEquals("1800000000." + "cd".repeat(64), neuron.password)
    }

    @Test
    fun aPlusOrAPaddingLeftAsItIsStillReads() {
        val raw = fromTheNeuron.replace("%3D", "=")
        assertEquals("ab".repeat(32), readPairing("  $raw\n").username)
    }

    @Test
    fun aPortIsPartOfTheHostShown() {
        assertEquals("box.local:8443", readPairing(pairingText(url = "https://box.local:8443/in/owntracks")).host)
    }

    @Test
    fun aNeuronNeverPrintsItsCode() {
        val neuron = readPairing(pairingText(password = "1800000000.secretpart"))
        assertFalse(neuron.toString().contains("secretpart"))
        assertFalse(neuron.toString().contains(KEY_A))
    }

    @Test
    fun anythingElseIsRefusedWithoutQuotingIt() {
        val bad = listOf(
            "",
            "hello",
            "owntracks:///config?inline=",
            "owntracks:///config?inline=%%%",
            "owntracks:///config?inline=not*base64",
            inline("not json SECRET"),
            inline("[1]"),
            "https://example.org/config?inline=e30=",
            pairingText(mode = 0),
            pairingText(mode = "3"),
            pairingText(mode = null),
            pairingText(url = "http://ingest.example.org/owntracks"),
            pairingText(url = "https://ingest.example.org/"),
            pairingText(url = "https://ingest.example.org/owntracks/x"),
            pairingText(url = "https://ingest.example.org/x?to=/owntracks"),
            pairingText(url = "https://SECRET@ingest.example.org/owntracks"),
            pairingText(url = "https:///owntracks"),
            pairingText(url = "not a url SECRET"),
            pairingText(username = null),
            pairingText(username = ""),
            pairingText(username = "a:b"),
            pairingText(username = "a\r\nX: SECRET"),
            pairingText(password = null),
            pairingText(password = ""),
            pairingText(password = "two words SECRET"),
        )
        for (text in bad) {
            try {
                readPairing(text)
                fail("took $text")
            } catch (e: PairingException) {
                assertEquals("This is not the code your neuron shows", e.message)
                assertNull(e.cause)
            }
        }
    }
}
