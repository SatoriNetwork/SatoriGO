package com.satori.wallet

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class FileSaveTest {
    /** The document the save dialog answered with: empty when the dialog has just made it. */
    private class Chosen(var held: ByteArray = ByteArray(0)) : FileSave.Document {
        var room = Int.MAX_VALUE
        var refusesToOpen = false
        var refusesToClose = false
        var refusesToDelete = false
        var closed = false
        var deleted = false
        var saysNoSize = false
        var failsToSaySize = false
        var called: String? = null
        var failsToSayName = false

        override fun size(): Long? {
            if (failsToSaySize) throw IOException("no answer")
            return if (saysNoSize) null else held.size.toLong()
        }

        override fun name(): String? {
            if (failsToSayName) throw IOException("no answer")
            return called
        }

        override fun open(): OutputStream {
            if (refusesToOpen) throw IOException("refused")
            held = ByteArray(0)
            return object : OutputStream() {
                private val written = ByteArrayOutputStream()

                override fun write(b: Int) {
                    if (written.size() >= room) throw IOException("No space left on device")
                    written.write(b)
                    held = written.toByteArray()
                }

                override fun close() {
                    closed = true
                    if (refusesToClose) throw IOException("refused")
                }
            }
        }

        override fun delete() {
            if (refusesToDelete) throw UnsupportedOperationException("no delete here")
            deleted = true
        }
    }

    private val text = "{\"a\":1} \u20ac"
    private val older = "an older backup".toByteArray()

    private fun notSaved(chosen: Chosen, text: String? = this.text) =
        assertThrows(IOException::class.java) { FileSave.finish(chosen, text) }

    @Test
    fun savedIsAnsweredWithEveryByteInAndTheStreamClosed() {
        val chosen = Chosen()
        assertTrue(FileSave.finish(chosen, text))
        assertArrayEquals(text.toByteArray(Charsets.UTF_8), chosen.held)
        assertTrue(chosen.closed)
        assertFalse(chosen.deleted)
    }

    @Test
    fun aDialogClosedWithNothingChosenIsNotSaved() {
        assertFalse(FileSave.finish(null, text))
    }

    @Test
    fun aWriteThatFailsHalfWayTakesTheHalfFileAway() {
        val chosen = Chosen().apply { room = 3 }
        notSaved(chosen)
        assertTrue(chosen.deleted)
    }

    @Test
    fun aCloseThatFailsIsAWriteThatFailed() {
        val chosen = Chosen().apply { refusesToClose = true }
        notSaved(chosen)
        assertTrue(chosen.deleted)
    }

    @Test
    fun aPlaceThatWillNotOpenTheNewFileLosesTheEmptyOne() {
        val chosen = Chosen().apply { refusesToOpen = true }
        notSaved(chosen)
        assertTrue(chosen.deleted)
    }

    @Test
    fun aFileChosenToBeReplacedStaysIfItWasNeverOpened() {
        val chosen = Chosen(older).apply { refusesToOpen = true }
        notSaved(chosen)
        assertFalse(chosen.deleted)
        assertArrayEquals(older, chosen.held)
    }

    @Test
    fun aReplacedFileLeftHalfWrittenGoes() {
        val chosen = Chosen(older).apply { room = 1 }
        notSaved(chosen)
        assertTrue(chosen.deleted)
    }

    @Test
    fun aPlaceThatWillNotDeleteStillSaysTheWriteFailed() {
        val chosen = Chosen().apply {
            room = 3
            refusesToDelete = true
        }
        assertEquals("No space left on device", notSaved(chosen).message)
    }

    // Android killed the app while the dialog was up: the dialog's answer comes back, the text does not.
    @Test
    fun withTheTextGoneNothingIsSavedAndTheEmptyFileGoes() {
        val chosen = Chosen()
        notSaved(chosen, text = null)
        assertTrue(chosen.deleted)
    }

    @Test
    fun withTheTextGoneAFileChosenToBeReplacedStays() {
        val chosen = Chosen(older)
        notSaved(chosen, text = null)
        assertFalse(chosen.deleted)
        assertArrayEquals(older, chosen.held)
    }

    private fun ofUnknownSize() = listOf(
        Chosen(older).apply { saysNoSize = true },
        Chosen(older).apply { failsToSaySize = true },
    )

    @Test
    fun aFileOfUnknownSizeThatWillNotOpenIsTakenForThePersonsAndStays() {
        for (chosen in ofUnknownSize()) {
            chosen.refusesToOpen = true
            notSaved(chosen)
            assertFalse(chosen.deleted)
        }
    }

    @Test
    fun withTheTextGoneAFileOfUnknownSizeStays() {
        for (chosen in ofUnknownSize()) {
            notSaved(chosen, text = null)
            assertFalse(chosen.deleted)
        }
    }

    // Android's dialog makes "backup (1).json" beside a "backup.json" already there, without asking.
    @Test
    fun aSavedFileIsCalledWhatThePlaceCallsIt() {
        val chosen = Chosen().apply { called = "satori-go-backup-2026-12-23 (1).json" }
        assertEquals("satori-go-backup-2026-12-23 (1).json", FileSave.nameOf(chosen))
    }

    @Test
    fun aPlaceThatDoesNotSayTheNameLeavesItUnsaid() {
        val places = listOf(
            Chosen(),
            Chosen().apply { called = " " },
            Chosen().apply { failsToSayName = true },
        )
        for (chosen in places) assertNull(FileSave.nameOf(chosen))
    }

    @Test
    fun theTypeFollowsTheName() {
        assertEquals("application/json", FileSave.mimeType("satori-backup.JSON"))
        assertEquals("text/comma-separated-values", FileSave.mimeType("transactions.csv"))
        assertEquals("text/plain", FileSave.mimeType("notes"))
    }
}
