package com.satori.wallet

import org.junit.Assert.assertEquals
import org.junit.Test

class DialogLookTest {
    private val canvas = 0xfff5f5f7.toInt()

    @Test
    fun `light dialogs for a light page, dark ones for a dark page`() {
        assertEquals(R.style.DialogsLight, DialogLook.of(BarsLook.ofTheme(false, canvas)))
        assertEquals(R.style.DialogsDark, DialogLook.of(BarsLook.ofTheme(true, canvas)))
    }

    @Test
    fun `dark until the page has said its theme`() {
        assertEquals(R.style.DialogsDark, DialogLook.of(null))
    }
}
