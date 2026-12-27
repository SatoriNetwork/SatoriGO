package com.satori.wallet.daily

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L

/** Android's job, the app's keeping of it, and the main thread, shared by one process and the next. */
private class Phone {
    var time = 1_000_000_000_000L

    /** What was asked of Android, in order. */
    val asked = mutableListOf<String>()
    var pending = false
    var kept: Long? = null

    val jobs = object : Jobs {
        override fun set(afterMs: Long) = Unit.also { asked.add("set ${afterMs / MINUTE}"); pending = true }
        override fun cancel() = Unit.also { asked.add("cancel"); pending = false }
        override fun pending() = pending
    }
    val box = object : Kept {
        override var at: Long?
            get() = kept
            set(value) { kept = value }
    }

    /** A word of a page's, with a next start [minutes] from now. */
    fun next(minutes: Long?) = """{"next":${minutes?.let { (time + it * MINUTE) / 1000 }}}"""
    fun ran(minutes: Long?) = """{"ran":true,"left":0,"wallets":2,${next(minutes).drop(1)}"""
}

/** The tab's view: on the screen with the app in front, unless said otherwise. */
private class View(private val asked: (String) -> Unit = {}, private val gone: (Tab) -> Unit = {}) : Tab {
    override var running = true
    override fun ask(run: Boolean) = asked(if (run) "run" else "status")
    override fun close() = gone(this)
}

/** A process of the app. */
private class Process(phone: Phone, private val able: Boolean = true) {
    /** The main thread: what was posted, waiting to be run. */
    private val posted = mutableListOf<Pair<Long, () -> Unit>>()

    /** The hidden pages made, and how many of them are closed. */
    var made = 0
    var closed = 0

    /** What the tab's view was asked: a run, or what stands. */
    val tabAsked = mutableListOf<String>()

    /** What became of the views, in order, and what was logged. */
    val views = mutableListOf<String>()
    val logged = mutableListOf<String>()

    // Closed, the view tells that it is gone, as SatoriPageView's destroy does.
    val tab: View = View({ tabAsked.add(it) }) {
        views.add("tab closed")
        daily.closed(it)
    }

    /** The jobs Android was told are done, and whether each is to be run again. */
    val finished = mutableListOf<Boolean>()
    val daily: Daily = Daily(
        phone.jobs,
        phone.box,
        { after, what -> posted.add(after to what) },
        { _ -> if (able) Page { closed++ }.also { made++; views.add("page made") } else null },
        { phone.time },
        { logged.add(it) },
    )

    fun start() = daily.start { finished.add(it) }

    /** The oldest bound posted comes, and no later one. */
    fun firstBound() = posted.removeAt(posted.indexOfFirst { it.first == Daily.LIMIT_MS }).second()

    fun next(after: Long = 0) {
        val due = posted.filter { it.first == after }
        posted.removeAll(due)
        due.forEach { it.second() }
    }
}

class DailyTest {
    private val phone = Phone()
    private val app = Process(phone)

    // The job from a status.

    @Test
    fun theTabLeftReadsWhenTheNextRunWouldStartAndSetsTheJobThen() {
        app.daily.opened(app.tab)
        app.daily.left()
        assertEquals(listOf("status"), app.tabAsked)
        app.daily.said(phone.next(600))
        assertEquals(listOf("set 600"), phone.asked)
        assertEquals(phone.time + 600 * MINUTE, phone.kept)
    }

    @Test
    fun aRunDueAlreadyIsSetForNow() {
        app.daily.said(phone.next(-30))
        assertEquals(listOf("set 0"), phone.asked)
    }

    @Test
    fun withNoNextStartNoJobIsSetAndTheOneSetIsTakenBack() {
        app.daily.said(phone.next(600))
        app.daily.said(phone.next(null))
        assertEquals(listOf("set 600", "cancel"), phone.asked)
        assertEquals(null, phone.kept)
    }

    @Test
    fun aNextStartThatIsNoTimeIsNoneAndEndsNothing() {
        app.daily.said("""{"next":"soon"}""")
        assertEquals(listOf("cancel"), phone.asked)
    }

    @Test
    fun aWordThatSaysNothingOfTheNextStartLeavesTheJobAsItIs() {
        app.daily.said(phone.next(600))
        app.daily.said("""{"failed":true}""")
        app.daily.said("not a word of the script's")
        assertEquals(listOf("set 600"), phone.asked)
    }

    @Test
    fun withNoViewOfTheTabNothingIsReadAsTheAppIsLeft() {
        app.daily.left()
        app.daily.opened(app.tab)
        app.daily.closed(app.tab)
        app.daily.left()
        assertEquals(emptyList<String>(), app.tabAsked)
        assertEquals(0, app.made)
    }

    // The phone's clock put back since the start was written down, say.
    @Test
    fun aStartMoreThanADayAndAnHourAheadIsSetNoLaterThanThat() {
        app.daily.said(phone.next(5 * 1440))
        phone.pending = false
        Process(phone).daily.appStarted()
        assertEquals(listOf("set 1500", "set 1500"), phone.asked)
    }

    // Which view is asked.

    @Test
    fun whileTheTabsViewIsOnTheScreenTheRunIsAskedOfItAndNoSecondViewIsMade() {
        app.daily.opened(app.tab)
        app.start()
        app.next()
        assertEquals(listOf("run"), app.tabAsked)
        assertEquals("neither closed nor made", emptyList<String>(), app.views)
    }

    // A page out of sight is stopped by Chromium after some minutes, its storage and timers with it, and
    // says nothing: the job would wait its eight minutes for no answer.

    @Test
    fun aTabsViewNotOnTheScreenAtTheStartIsClosedAndAHiddenPageMadeInItsPlace() {
        app.daily.opened(app.tab)
        app.tab.running = false
        app.start()
        assertEquals("gone before the hidden page is made", listOf("tab closed"), app.views)
        app.next()
        assertEquals(listOf("tab closed", "page made"), app.views)
        assertEquals(emptyList<String>(), app.tabAsked)
        assertTrue("tab closed for the run" in app.logged)
        assertEquals("closing it ended nothing", emptyList<Boolean>(), app.finished)
        app.daily.said(phone.ran(600))
        assertEquals(listOf(false), app.finished)
    }

    @Test
    fun whetherTheTabsViewIsOnTheScreenIsReadAsTheRunStarts() {
        app.daily.opened(app.tab)
        app.tab.running = false
        app.daily.left()
        app.tab.running = true
        app.start()
        assertEquals("back since it was left: asked as it stands", emptyList<String>(), app.views)
        app.daily.said(phone.ran(600))
        app.tab.running = false // and no word of it to the run
        app.start()
        assertEquals(listOf("tab closed"), app.views)
    }

    // To the wallet's part and back must not load the tab anew.
    @Test
    fun aRunGoingInTheTabsPageIsLeftToItWhenThePersonStepsOffAndTheNextStartClosesIt() {
        for (end in listOf<() -> Unit>({ app.next(Daily.LIMIT_MS) }, { app.daily.stop() })) {
            app.tab.running = true
            app.daily.opened(app.tab)
            app.start()
            app.tab.running = false
            app.daily.left()
            end()
            assertEquals("nothing is closed as it is left, at the bound or at Android's stop", emptyList<String>(), app.views)
            app.start()
            app.next()
            assertEquals(listOf("tab closed", "page made"), app.views)
            app.daily.said(phone.ran(600))
            app.views.clear()
        }
    }

    // A process started by Android for the job, as after the phone's restart: nothing of the tab's is there.
    @Test
    fun withNoViewAHiddenPageIsMadeInATaskOfItsOwn() {
        app.start()
        assertEquals("nothing is built inside the job's answer", 0, app.made)
        app.next()
        assertEquals(1, app.made)
    }

    @Test
    fun theTabsViewMadeWhileAHiddenPageRunsTakesTheRunOverAndTheHiddenOneGoes() {
        app.start()
        app.next()
        app.daily.opened(app.tab)
        assertEquals(1, app.closed)
        assertEquals(listOf("run"), app.tabAsked)
        assertEquals(emptyList<Boolean>(), app.finished)
        app.daily.said(phone.ran(600))
        assertEquals(listOf(false), app.finished)
    }

    @Test
    fun theTabsViewMadeBeforeTheHiddenPageIsBuiltLeavesItUnbuilt() {
        app.start()
        app.daily.opened(app.tab)
        app.next()
        assertEquals(0, app.made)
        assertEquals(listOf("run"), app.tabAsked)
    }

    @Test
    fun aPhoneThatCanMakeNoPageEndsTheJobForGood() {
        val old = Process(phone, able = false)
        old.start()
        old.next()
        assertEquals(listOf(false), old.finished)
    }

    // The job after a run.

    @Test
    fun aRunAnsweredClosesItsPageEndsTheJobOnceAndSetsTheNext() {
        app.start()
        app.next()
        app.daily.said(phone.ran(1440))
        assertEquals(1, app.closed)
        assertEquals(listOf(false), app.finished)
        assertEquals(listOf("set 1440"), phone.asked)
        app.next(Daily.LIMIT_MS)
        assertEquals(listOf(false), app.finished)
    }

    @Test
    fun aRunOfTheTabsViewSetsTheNextJobToo() {
        app.daily.opened(app.tab)
        app.start()
        app.daily.said(phone.ran(2))
        assertEquals(listOf(false), app.finished)
        assertEquals(listOf("set 2"), phone.asked)
    }

    @Test
    fun aRunTheSiteAnswersAsOffLeavesNoJob() {
        app.start()
        app.next()
        app.daily.said("""{"ran":false,"why":"off","next":null}""")
        assertEquals(listOf("cancel"), phone.asked)
        assertEquals(listOf(false), app.finished)
    }

    // Set for now it would run again at once, and again, for as long as it is in its way.
    @Test
    fun aRunThatLeavesTheRunDueStillIsRunAgainByAndroidsBackoffNotSetForNow() {
        app.start()
        app.next()
        app.daily.said("""{"ran":false,"why":"Satori is open in another page","next":${phone.time / 1000}}""")
        assertEquals(listOf(true), app.finished)
        assertEquals(1, app.closed)
        assertEquals(emptyList<String>(), phone.asked)
    }

    // The bound.

    @Test
    fun aRunPastTheBoundIsCutOffItsPageClosedAndTheJobRunAgain() {
        app.start()
        app.next()
        app.next(Daily.LIMIT_MS)
        assertEquals(1, app.closed)
        assertEquals(listOf(true), app.finished)
        assertEquals("Android's backoff sets it: the app sets none", emptyList<String>(), phone.asked)
    }

    @Test
    fun theBoundIsUnderTheTenMinutesAndroidGivesAJob() {
        assertTrue(Daily.LIMIT_MS < 10 * MINUTE)
        assertTrue("room for every wallet of a few, at two minutes the slowest", Daily.LIMIT_MS >= 5 * MINUTE)
    }

    @Test
    fun theBoundOfARunBeforeDoesNotCutTheOneAfter() {
        app.start()
        app.next()
        app.daily.said(phone.ran(600))
        app.start()
        app.next()
        app.firstBound()
        assertEquals(listOf(false), app.finished)
        assertEquals(1, app.closed)
    }

    @Test
    fun theJobAfterACutOffRunAsksAgain() {
        app.start()
        app.next()
        app.next(Daily.LIMIT_MS)
        app.start()
        app.next()
        assertEquals(2, app.made)
        app.daily.said(phone.ran(600))
        assertEquals(listOf(true, false), app.finished)
    }

    // A run cut off or failed.

    @Test
    fun aRunThatFailedIsRunAgain() {
        app.start()
        app.next()
        app.daily.said("""{"failed":true}""")
        assertEquals(1, app.closed)
        assertEquals(listOf(true), app.finished)
    }

    @Test
    fun aPageThatCouldNotBeHadIsRunAgain() {
        app.start()
        app.next()
        app.daily.failed()
        app.daily.failed()
        assertEquals(1, app.closed)
        assertEquals(listOf(true), app.finished)
    }

    @Test
    fun aRunAndroidStopsClosesItsPageAndAsksToBeRunAgain() {
        app.start()
        app.next()
        assertTrue(app.daily.stop())
        assertEquals(1, app.closed)
        assertEquals("nothing is told to a job taken back", emptyList<Boolean>(), app.finished)
    }

    // Set for the next start while its run still goes, the job is stopped by Android: nothing is to run again.
    @Test
    fun aStopAfterTheRunIsOverAsksForNothing() {
        app.start()
        app.next()
        app.daily.said(phone.ran(600))
        assertEquals(false, app.daily.stop())
        assertEquals(1, app.closed)
    }

    @Test
    fun theTabsViewGoneInARunEndsItToBeRunAgain() {
        app.daily.opened(app.tab)
        app.start()
        app.daily.closed(app.tab)
        assertEquals(listOf(true), app.finished)
    }

    // An activity's view can be destroyed after the next activity's is made: Android promises no order.
    @Test
    fun anotherViewClosingLeavesTheTabsViewAskedAndItsRunGoing() {
        app.daily.opened(app.tab)
        app.start()
        app.daily.closed(View())
        assertEquals(emptyList<Boolean>(), app.finished)
        app.daily.said(phone.ran(600))
        app.start()
        app.next()
        assertEquals(listOf("run", "run"), app.tabAsked)
        assertEquals(0, app.made)
    }

    // A read set now would stop the run going: its own end sets the job.
    @Test
    fun whileARunGoesTheTabLeftReadsNothing() {
        app.daily.opened(app.tab)
        app.start()
        app.daily.left()
        assertEquals(listOf("run"), app.tabAsked)
    }

    @Test
    fun aReadAnsweredOnceARunHasStartedSetsNothingAndEndsNothing() {
        app.daily.opened(app.tab)
        app.daily.left()
        app.start()
        app.daily.said(phone.next(600))
        assertEquals(emptyList<String>(), phone.asked)
        assertEquals(emptyList<Boolean>(), app.finished)
    }

    // The app started.

    @Test
    fun aJobTakenFromAndroidIsSetAgainAsTheAppStarts() {
        app.daily.said(phone.next(600))
        phone.pending = false // a force stop
        phone.time += 60 * MINUTE
        Process(phone).daily.appStarted()
        assertEquals(listOf("set 600", "set 540"), phone.asked)
    }

    @Test
    fun aJobStillThereIsLeftAsTheAppStarts() {
        app.daily.said(phone.next(600))
        Process(phone).daily.appStarted()
        assertEquals(listOf("set 600"), phone.asked)
    }

    @Test
    fun withNoRunWantedNoneIsSetAsTheAppStarts() {
        app.daily.appStarted()
        app.daily.said(phone.next(null))
        Process(phone).daily.appStarted()
        assertEquals(listOf("cancel"), phone.asked)
    }
}
