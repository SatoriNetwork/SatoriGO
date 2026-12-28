package com.satori.wallet.satorinative

import android.view.MotionEvent
import com.satori.wallet.satorinative.SatoriSectionRules.Asked
import com.satori.wallet.satorinative.SatoriSectionRules.Back
import com.satori.wallet.satorinative.SatoriSectionRules.Cover
import com.satori.wallet.satorinative.SatoriSectionRules.Event
import com.satori.wallet.satorinative.SatoriSectionRules.Load
import com.satori.wallet.satorinative.SatoriSectionRules.One
import com.satori.wallet.satorinative.SatoriSectionRules.Sight
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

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
    fun `what the wallet asks over the tab takes the section off it, its Back with it`() {
        val covered = up.copy(covered = true)
        assertFalse(covered.visible)
        assertTrue(covered.copy(covered = false).visible)
        val phone = Phone()
        phone.back.stands(covered)
        assertFalse(phone.sections)
    }

    @Test
    fun `it is told each time it comes into sight, and at no other change`() {
        for (was in listOf(Sight(tab = true), up.copy(tab = false), up.copy(covered = true))) {
            assertTrue("$was", SatoriSectionRules.comesIntoSight(was, up))
        }
        for ((was, now) in listOf(up to up, up to up.copy(covered = true), up.copy(tab = false) to up.copy(covered = true))) {
            assertFalse("$was to $now", SatoriSectionRules.comesIntoSight(was, now))
        }
    }

    @Test
    fun `its keyboard goes down by every way it goes out of sight, and at no other change`() {
        // The tab left; the lock or a question over it; started anew; stopped on a crash.
        for (now in listOf(up.copy(tab = false), up.copy(covered = true), up.after(Event.ASKED), up.copy(load = Load.STOPPED))) {
            assertTrue("$now", SatoriSectionRules.goesOutOfSight(up, now))
        }
        // In sight still, coming into it, or out of it already: a keyboard up then is not to be taken down.
        val off = up.copy(tab = false)
        for ((was, now) in listOf(up to up, off to up, Sight(tab = true) to up, off to off.copy(covered = true), up.copy(covered = true) to off)) {
            assertFalse("$was to $now", SatoriSectionRules.goesOutOfSight(was, now))
        }
    }

    @Test
    fun `started anew it is not seen until its first screen is drawn again`() {
        val anew = up.after(Event.ASKED)
        assertEquals(Load.LOADING, anew.load)
        assertFalse(anew.visible)
        assertTrue(anew.after(Event.ARRIVED).visible)
        // One that stopped is not brought up by a late word of a screen drawn.
        assertEquals(Load.STOPPED, up.copy(load = Load.STOPPED).after(Event.ARRIVED).load)
    }

    @Test
    fun `what is asked over the tab waits for no view that is not on the screen`() {
        fun atOnce(on: Boolean, view: Sight?) = SatoriSectionRules.coversAtOnce(on, seen = view?.visible == true)
        assertFalse(atOnce(true, up))
        // None made, or stopped and so gone; then the tab not shown, the screen on its way, and one
        // covered already, its uncovering still to be done.
        val unseen = listOf(null, up.copy(tab = false), up.copy(load = Load.LOADING), up.copy(load = Load.STOPPED), up.copy(covered = true))
        for (view in unseen) {
            assertTrue("$view", atOnce(true, view))
            assertFalse("$view", atOnce(false, view))
        }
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

    // The plugin's two ways of waiting, held by hand: each draw it would be told of, and each bound.
    private val draws = mutableListOf<Runnable>()
    private val bounds = mutableListOf<Pair<Long, Runnable>>()
    private fun asked() = Asked({ draws.add(it) }, { ms, then -> bounds.add(ms to then) })

    @Test
    fun ofAShowingAndALeavingTheLaterOneIsWhatStands() {
        val tab = asked()
        var view = "gone"
        // Shown, at once, and left before the app's page has drawn: gone once it has.
        tab.drop()
        view = "shown"
        tab.once { view = "gone" }
        assertEquals("shown", view)
        draws.last().run()
        assertEquals("gone", view)
        // Left, and back before the draw: the showing is done at once and the leaving is dropped.
        tab.once { view = "gone" }
        tab.drop()
        view = "shown"
        draws.last().run()
        bounds.last().second.run()
        assertEquals("shown", view)
    }

    @Test
    fun ofACoverPutOnAndTakenOffBeforeADrawOnlyTheSecondIsDoneAndTheTabsAskingIsApart() {
        val done = mutableListOf<String>()
        val cover = asked()
        val tab = asked()
        cover.once { done.add("covered") }
        tab.once { done.add("gone") } // the tab left with a sheet up asks both at once
        cover.once { done.add("uncovered") }
        // The draws told in the other order.
        for (draw in draws.asReversed()) draw.run()
        assertEquals(listOf("uncovered", "gone"), done)
    }

    @Test
    fun whatWaitsForNoDrawIsDoneAtOnceAndWhatWaitedIsDropped() {
        val done = mutableListOf<String>()
        val cover = asked()
        cover.once { done.add("uncovered") }
        cover.once(true) { done.add("covered") }
        assertEquals(listOf("covered"), done)
        assertEquals(1, draws.size) // the uncovering's alone
        for (draw in draws) draw.run()
        for ((_, then) in bounds) then.run()
        assertEquals(listOf("covered"), done)
    }

    @Test
    fun aDrawNeverToldIsNotWaitedForPastTheBoundAndWhatIsAskedIsDoneOnce() {
        var times = 0
        asked().once { times++ }
        assertEquals(Asked.LATEST_MS, bounds.single().first)
        bounds.single().second.run() // the app left, or the screen off: no draw
        assertEquals(1, times)
        draws.single().run()
        assertEquals(1, times)
    }

    private fun cover() = Cover({ draws.add(it) }, { ms, then -> bounds.add(ms to then) })

    @Test
    fun `a view made anew with something asked over the tab is not seen until that is taken off`() {
        val cover = cover()
        cover.ask(true, seen = true) {}
        assertTrue(cover.on)
        // Another view made, put on the tab, its first screen drawn (SatoriSectionPlugin gives it cover.on).
        var view = Sight(covered = cover.on).copy(tab = true).after(Event.ARRIVED)
        assertEquals(Load.SHOWN, view.load)
        assertFalse(view.visible)
        cover.ask(false, view.visible) { view = view.copy(covered = false) }
        assertFalse(view.visible)
        draws.last().run()
        assertTrue(view.visible)
    }

    @Test
    fun `with no view on the screen a covering is done at once, and nothing is over it once taken off`() {
        val cover = cover()
        var told = false
        cover.ask(true, seen = false) { told = true }
        assertTrue(told)
        cover.ask(false, seen = false) {}
        assertFalse(cover.on)
    }

    @Test
    fun `one request waits for the wallet at a time, and is answered once by its own number`() {
        val one = One<String>()
        assertEquals(1, one.hold("first"))
        assertNull(one.hold("second"))
        assertNull(one.take(2))
        assertEquals("first", one.take(1))
        assertNull(one.take(1))
        assertEquals(2, one.hold("third"))
    }

    @Test
    fun `a request let go is not answered after, and its number is not used again`() {
        val one = One<String>()
        assertNull(one.drop())
        one.hold("first")
        assertEquals(1 to "first", one.drop())
        assertNull(one.drop())
        assertNull(one.take(1))
        assertEquals(2, one.hold("second"))
        assertNull(one.take(1))
        assertEquals("second", one.take(2))
    }

    // The view and the plugin are Android's, which these tests cannot make: what they call is read from their source.
    @Test
    fun `what ends the section, its view or the wallet's page lets the waiting request go`() {
        fun body(file: String, head: String) =
            File("src/main/java/com/satori/wallet/satorinative/$file").readText().substringAfter(head, "").substringBefore("\n    }")
        for (head in listOf("fun reload() {", "fun destroy() {")) {
            assertTrue(head, "drop()" in body("SatoriNativeView.kt", head))
        }
        // Capacitor calls it as the wallet's page is loaded anew, when whoever would have answered is gone.
        assertTrue("removeAllListeners", "drop()" in body("SatoriSectionPlugin.kt", "override fun removeAllListeners() {"))
    }
}
