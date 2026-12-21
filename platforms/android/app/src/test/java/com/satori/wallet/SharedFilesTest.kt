package com.satori.wallet

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class SharedFilesTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private val root get() = File(tmp.root, "shared")

    @Test
    fun theTextIsWrittenUnderTheNameGiven() {
        val file = SharedFiles(root).write("satori-backup.json", "{\"a\":1} \u20ac")
        assertEquals("satori-backup.json", file.name)
        assertEquals("{\"a\":1} \u20ac", file.readText())
        assertEquals(root.canonicalPath, file.parentFile!!.parentFile!!.canonicalPath)
    }

    @Test
    fun twoSharesOfOneNameDoNotMeet() {
        val s = SharedFiles(root)
        assertFalse(s.write("a.csv", "1").parent == s.write("a.csv", "2").parent)
    }

    @Test
    fun onlyAPlainFileNameIsTaken() {
        for (bad in listOf("", ".", "..", "../x", "a/b", "a\\b", "a\u0000b")) {
            try {
                SharedFiles(root).write(bad, "x")
                fail("'$bad' is not a plain file name")
            } catch (_: IllegalArgumentException) {
            }
        }
        assertFalse(root.exists() && root.list()!!.isNotEmpty())
    }

    @Test
    fun aFolderOlderThanAnHourGoesWithTheNextShare() {
        val old = SharedFiles(root).write("old.csv", "1").parentFile!!
        old.setLastModified(1_000_000L)
        val s = SharedFiles(root, now = { 1_000_000L + SharedFiles.maxAgeMs + 1 })
        val fresh = File(root, "fresh").also { it.mkdirs() }
        fresh.setLastModified(1_000_000L + SharedFiles.maxAgeMs)
        s.write("new.csv", "2")
        assertFalse(old.exists())
        assertTrue(fresh.exists())
    }

    @Test
    fun theTypeFollowsTheExtension() {
        assertEquals("application/json", SharedFiles.mimeType("satori-backup.JSON"))
        assertEquals("text/csv", SharedFiles.mimeType("transactions.csv"))
        assertEquals("text/plain", SharedFiles.mimeType("notes"))
    }
}
