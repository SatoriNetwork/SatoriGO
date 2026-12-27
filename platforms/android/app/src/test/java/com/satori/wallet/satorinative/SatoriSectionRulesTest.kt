package com.satori.wallet.satorinative

import android.view.MotionEvent
import com.satori.wallet.satorinative.SatoriSectionRules.Back
import com.satori.wallet.satorinative.SatoriSectionRules.Sight
import com.satori.wallet.satoripage.SatoriPageRules.Event
import com.satori.wallet.satoripage.SatoriPageRules.Load
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SatoriSectionRulesTest {
    private val up = Sight(tab = true, load = Load.SHOWN)

    @Test
    fun `the section is seen on its tab once its first screen is drawn, and not off it`() {
        assertFalse(Sight().visible)
        // Still starting: the app's own "Opening Satori" shows meanwhile.
        assertFalse(Sight(tab = true).visible)
        assertTrue(Sight(tab = true).after(Event.ARRIVED).visible)
        // Another tab, or the lock screen: the app takes the section off.
        assertFalse(up.copy(tab = false).visible)
    }

    @Test
    fun `what the wallet asks over the tab takes the section off it, its secret and its Back with it`() {
        val covered = up.copy(secret = true, covered = true)
        assertFalse(covered.visible)
        assertFalse(covered.secure)
        assertTrue(covered.copy(covered = false).secure)
        val phone = Phone()
        phone.back.stands(covered)
        assertFalse(phone.sections)
    }

    @Test
    fun `it is told each time it comes into sight, and at no other change`() {
        for (was in listOf(Sight(tab = true), up.copy(tab = false), up.copy(covered = true))) {
            assertTrue("$was", SatoriSectionRules.comesIntoSight(was, up))
        }
        for ((was, now) in listOf(up to up, up to up.copy(secret = true), up to up.copy(covered = true), up.copy(tab = false) to up.copy(covered = true))) {
            assertFalse("$was to $now", SatoriSectionRules.comesIntoSight(was, now))
        }
    }

    @Test
    fun `a section that could not start stays failed until it is asked for again`() {
        val failed = Sight(tab = true).after(Event.FAILED)
        assertEquals(Load.FAILED, failed.load)
        assertFalse(failed.after(Event.ARRIVED).visible)
        assertEquals(Load.LOADING, failed.after(Event.ASKED).load)
        // It can fail with its screen up, too.
        assertFalse(up.after(Event.FAILED).visible)
    }

    @Test
    fun `the window is secure for a secret only while the section is seen`() {
        assertFalse(up.secure)
        assertTrue(up.copy(secret = true).secure)
        assertFalse(up.copy(secret = true, tab = false).secure)
        // Its word is kept for the way back.
        assertTrue(up.copy(secret = true, tab = false).copy(tab = true).secure)
        // A section started anew shows none yet.
        assertFalse(up.copy(secret = true).after(Event.ASKED).after(Event.ARRIVED).secure)
    }

    @Test
    fun `a finger put down is a touch for the lock, and nothing that follows it`() {
        assertTrue(SatoriSectionRules.isTouch(MotionEvent.ACTION_DOWN))
        for (other in listOf(MotionEvent.ACTION_MOVE, MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_HOVER_MOVE)) {
            assertFalse(SatoriSectionRules.isTouch(other))
        }
    }

    /** The section's Back and the app's own behind it, as Android's dispatcher asks the last one on that is enabled. */
    private class Phone {
        var sections = false
        val went = mutableListOf<String>()
        val back = Back(enable = { sections = it }, app = { went += if (sections) "section" else "app" })
    }

    @Test
    fun `Back is the section's while it is seen, and the app's otherwise`() {
        val phone = Phone()
        phone.back.stands(Sight(tab = true))
        assertFalse(phone.sections)
        phone.back.stands(up)
        assertTrue(phone.sections)
        phone.back.stands(up.copy(tab = false))
        assertFalse(phone.sections)
    }

    @Test
    fun `a Back with nothing to close in the section goes on to the app's own, once`() {
        val phone = Phone()
        phone.back.stands(up)
        phone.back.unwanted()
        assertEquals(listOf("app"), phone.went)
        // The section's again for the next one.
        assertTrue(phone.sections)
    }

    @Test
    fun `the section's word on a Back counts for nothing once it is gone`() {
        val phone = Phone()
        phone.back.stands(up)
        phone.back.stands(up.copy(tab = false))
        phone.back.unwanted()
        assertEquals(emptyList<String>(), phone.went)
        assertFalse(phone.sections)
    }
}
