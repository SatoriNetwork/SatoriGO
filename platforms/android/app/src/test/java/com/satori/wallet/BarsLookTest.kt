package com.satori.wallet

import org.junit.Assert.assertEquals
import org.junit.Test

class BarsLookTest {
    private val shell = 0xff0d0d0d.toInt()
    private val dark = BarsLook(shell, false)
    private val light = BarsLook(0xfff5f5f7.toInt(), true)

    private fun look(page: BarsLook?, covered: Boolean = false) = BarsLook.of(page, covered, shell)

    /** What the bars end up as: the status bar's icons dark or not, the navigation bar's, the colour behind both. */
    private fun painted(look: BarsLook): List<Any?> {
        val bars = arrayOfNulls<Any>(3)
        look.paint({ bars[0] = it }, { bars[1] = it }, { bars[2] = it })
        return bars.toList()
    }

    @Test
    fun `a light theme asks for dark icons over its canvas, a dark theme for light ones`() {
        assertEquals(light, BarsLook.ofTheme(false, light.behind))
        assertEquals(dark, BarsLook.ofTheme(true, shell))
    }

    @Test
    fun `painting a look sets the icons of both bars and the colour behind them`() {
        assertEquals(listOf<Any?>(true, true, light.behind), painted(light))
        assertEquals(listOf<Any?>(false, false, shell), painted(dark))
    }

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
