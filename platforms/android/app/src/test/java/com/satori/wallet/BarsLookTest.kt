package com.satori.wallet

import org.junit.Assert.assertEquals
import org.junit.Test

class BarsLookTest {
    private val shell = 0xff0d0d0d.toInt()
    private val dark = BarsLook(shell, false)
    private val light = BarsLook(0xfff5f5f7.toInt(), true)

    private fun look(page: BarsLook?, covered: Boolean = false) = BarsLook.of(page, covered, shell)

    @Test
    fun `dark until the page has said its theme`() {
        assertEquals(dark, look(null))
    }

    @Test
    fun `the page's own canvas and icons once it has`() {
        assertEquals(light, look(light))
        assertEquals(dark, look(dark))
    }

    @Test
    fun `dark under the app's cover, whatever the page's theme`() {
        assertEquals(dark, look(light, covered = true))
        assertEquals(dark, look(null, covered = true))
    }
}
