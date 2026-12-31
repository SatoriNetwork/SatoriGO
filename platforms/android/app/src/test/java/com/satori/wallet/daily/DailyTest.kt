package com.satori.wallet.daily

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private const val MINUTE = 60_000L

/** Android's alarm and holder, the app's keeping of the start, and the main thread, shared by one process and the next. */
private class Phone {
    var time = 1_000_000_000_000L

    /** What was asked of Android, in order. */
    val asked = mutableListOf<String>()
    var pending = false
    var kept: Long? = null
    var times: String? = null
    var zone = "Europe/Paris"
    var owed = false

    /** What waits for React Native to read the zone again. */
    var rezoned: (() -> Unit)? = null

    /** Google's push id, null in a build or on a phone with none. */
    var fid: String? = "this-phone"

    /** Whether the person lets the app ring at the very time: Android 12 and 12L let them say no. */
    var mayBeExact = true

    /** The alarm as last set, and whether it is an exact one. */
    var alarm: Pair<Long, Boolean>? = null

    val holder = object : Holder {
        override fun now() = Unit.also { asked.add("hold"); pending = true }
        override fun cancel() = Unit.also { asked.add("drop"); pending = false }
        override fun pending() = pending
    }

    /** Whether Android refuses a service started from the background. */
    var refuses = false

    /** The service a ring from outside holds its run by. */
    val service = object : Holder {
        override fun now() {
            asked.add("hold by the service")
            // startForegroundService's ForegroundServiceStartNotAllowedException is one of these.
            if (refuses) throw IllegalStateException("startForegroundService() not allowed")
        }
        override fun cancel() = Unit.also { asked.add("drop the service") }
        override fun pending() = false
    }
    val alarms = object : Alarm {
        override fun mayBeExact() = mayBeExact
        override fun exactly(at: Long) = set("alarm", at, exact = true)
        override fun about(at: Long) = set("inexact alarm", at, exact = false)
        private fun set(word: String, at: Long, exact: Boolean) {
            asked.add("$word ${(at - time) / MINUTE}")
            alarm = at to exact
        }
        override fun cancel() = Unit.also { asked.add("alarm off"); alarm = null }
    }
    val box = object : Kept {
        override var at: Long?
            get() = kept
            set(value) { kept = value }
        override var times: String?
            get() = this@Phone.times
            set(value) { this@Phone.times = value }
        override var owed: Boolean
            get() = this@Phone.owed
            set(value) { this@Phone.owed = value }
    }

    fun seconds() = time / 1000

    /** What the section is given to tell the Satori Service. */
    fun told(app: Process, answered: Boolean = false): JSONObject {
        var text = ""
        app.daily.phone(answered) { text = it }
        return JSONObject(text)
    }

    /** The kept starts' times. */
    fun starts(app: Process): List<Map<String, Any>> = told(app).getJSONArray("starts").let { all ->
        (0 until all.length()).map { i -> all.getJSONObject(i).let { o -> o.keys().asSequence().associateWith { k -> o.get(k).let { if (it is Int) it.toLong() else it } } } }
    }

    /** A word of a page's, with a next start [minutes] from now. */
    fun next(minutes: Long?) = """{"next":${minutes?.let { (time + it * MINUTE) / 1000 }}}"""
    fun ran(minutes: Long?) = """{"ran":true,"left":0,"wallets":2,${next(minutes).drop(1)}"""

    /** The alarm rings at its time, in [app] or a process started for it. */
    fun ring(app: Process = Process(this)) {
        time = checkNotNull(alarm) { "no alarm stands" }.first
        alarm = null
        app.daily.keptStart(rang = true)
    }
}

/** A process of the app. */
private class Process(phone: Phone, private val able: Boolean = true) {
    /** The main thread: what was posted, waiting to be run. */
    private val posted = mutableListOf<Pair<Long, () -> Unit>>()

    /** The tasks made for a run out of sight, and how many of them are closed. */
    var made = 0
    var closed = 0

    /** The jobs Android was told are done, and whether each is to be run again. */
    val finished = mutableListOf<Boolean>()
    val daily: Daily = Daily(
        phone.holder,
        phone.alarms,
        phone.box,
        { after, what -> posted.add(after to what) },
        { _ -> if (able) Page { closed++ }.also { made++ } else null },
        now = { phone.time },
        ringed = phone.service,
        notice = { phone.asked.add("notice $it") },
        push = { then -> then(phone.fid) },
        zone = { phone.zone },
        rezone = { then -> phone.asked.add("react rezone"); phone.rezoned = then },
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

    // The booking from a status.

    @Test
    fun aRunDueAlreadyIsHeldNow() {
        app.daily.said(phone.next(-30))
        assertEquals(listOf("alarm 30", "hold"), phone.asked)
    }

    // The app says it as a run begins, and at its every change while a day is due: asked anew each time, a run waiting
    // out Android's backoff after a failed one would run at once, again and again.
    @Test
    fun aRunDueAndHeldAlreadyIsLeftAsItIs() {
        app.daily.said(phone.next(-30))
        app.daily.said(phone.next(-29))
        assertEquals(listOf("alarm 30", "hold"), phone.asked)
    }

    @Test
    fun aStartAheadIsAnAlarmAtItAndWhatWasHeldIsDropped() {
        app.daily.said(phone.next(600))
        assertEquals(listOf("drop", "alarm 600"), phone.asked)
    }

    @Test
    fun withNoNextStartNothingIsBookedAndWhatWasIsTakenBack() {
        app.daily.said(phone.next(600))
        phone.asked.clear()
        app.daily.said(phone.next(null))
        assertEquals(listOf("alarm off", "drop"), phone.asked)
        assertEquals(null, phone.kept)
    }

    @Test
    fun aNextStartThatIsNoTimeIsNoneAndEndsNothing() {
        app.daily.said("""{"next":"soon"}""")
        assertEquals(listOf("alarm off", "drop"), phone.asked)
    }

    @Test
    fun aWordThatSaysNothingOfTheNextStartLeavesTheBookingAsItIs() {
        app.daily.said(phone.next(600))
        phone.asked.clear()
        app.daily.said("""{"failed":true}""")
        app.daily.said("not a word of the script's")
        assertEquals(emptyList<String>(), phone.asked)
    }

    // The phone's clock put back since the start was written down, say.
    @Test
    fun aStartMoreThanADayAndAnHourAheadRingsNoLaterThanThat() {
        app.daily.said(phone.next(5 * 1440))
        Process(phone).daily.keptStart()
        assertEquals(listOf("drop", "alarm 1500", "drop", "alarm 1500"), phone.asked)
    }

    // The alarm: at the time itself, and exact, which Android does not count against the app's standby bucket.

    @Test
    fun theAlarmIsAnExactOneAtTheStartItselfAndItsRingAsksTheRun() {
        for (minutes in listOf(1L, 3, 30, 35, 141, 600, 1440, 1500)) {
            val phone = Phone()
            val at = (phone.time / 1000 + minutes * 60) * 1000
            Process(phone).daily.said("""{"next":${at / 1000}}""")
            assertEquals("$minutes min ahead", at to true, phone.alarm)
            phone.ring()
            assertEquals("$minutes min ahead: one ring", "hold", phone.asked.last())
        }
    }

    // Turned off, an exact one throws, and the app would end at every open.
    @Test
    fun whereExactAlarmsAreTurnedOffAnInexactOneIsSetAtTheStartItself() {
        phone.mayBeExact = false
        val at = (phone.time / 1000 + 600 * 60) * 1000
        app.daily.said("""{"next":${at / 1000}}""")
        assertEquals(at to false, phone.alarm)
        phone.ring()
        assertEquals(listOf("drop", "inexact alarm 600", "inexact alarm 30", "hold"), phone.asked)
    }

    // The person turns them off and on again as they like: each alarm set asks.
    @Test
    fun whetherAnAlarmMayBeExactIsAskedAtEachOneSet() {
        app.daily.said(phone.next(600))
        phone.mayBeExact = false
        app.daily.said(phone.next(600))
        phone.mayBeExact = true
        app.daily.said(phone.next(600))
        assertEquals(listOf("drop", "alarm 600", "drop", "inexact alarm 600", "drop", "alarm 600"), phone.asked)
    }

    // A restart, an update or an open of the app may find the start a moment off: the section counts a run due from its
    // second, so the run is held and waits for it.
    @Test
    fun theKeptStartLookedAtJustBeforeItIsTakenAsItAndTheTaskAskedAtTheStart() {
        app.daily.said(phone.next(60))
        phone.time += 60 * MINUTE - 20_000
        phone.asked.clear()
        app.daily.keptStart()
        assertEquals(listOf("alarm 30", "hold"), phone.asked)
        app.start()
        app.next()
        assertEquals(0, app.made)
        app.next(20_000)
        assertEquals(1, app.made)
    }

    // Behind a run asked. Android may drop what it is asked (a bind that times out, an onStartJob unanswered) or never
    // start it, and a process may die with its run going: an alarm stands behind each, and asks again.

    @Test
    fun anAlarmIsSetBeforeARunIsAskedToRingHalfAnHourOn() {
        app.daily.said(phone.next(-30))
        assertEquals(listOf("alarm 30", "hold"), phone.asked)
        assertEquals(phone.time + 30 * MINUTE to true, phone.alarm)
    }

    // Asked again of a holder that has it still, it is in place of the one not started: one run.
    @Test
    fun aRunAskedAndDroppedOrNeverStartedIsAskedAgainAtTheRing() {
        for (dropped in listOf(true, false)) {
            val phone = Phone()
            Process(phone).daily.said(phone.next(-1))
            phone.pending = !dropped
            phone.asked.clear()
            phone.ring()
            assertEquals("dropped=$dropped", listOf("alarm 30", "hold"), phone.asked)
        }
    }

    @Test
    fun aRunWhoseProcessDiesUnansweredIsAskedAgainAtTheRing() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        phone.pending = false // gone with its process
        phone.asked.clear()
        phone.ring()
        assertEquals(listOf("alarm 30", "hold"), phone.asked)
    }

    @Test
    fun aRunThatAnswersLeavesTheAlarmAtTheNextStart() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        app.daily.said(phone.ran(1439))
        assertEquals(listOf("alarm 30", "hold", "drop", "alarm 1439"), phone.asked)
    }

    // A restart of the phone takes the alarm, an update of the app is followed the same way.

    @Test
    fun theKeptStartAheadIsSetAgain() {
        app.daily.said(phone.next(600))
        phone.alarm = null
        phone.time += 60 * MINUTE
        Process(phone).daily.keptStart()
        assertEquals(listOf("drop", "alarm 600", "drop", "alarm 540"), phone.asked)
    }

    // Also over what an app before this one left set for later, which Android would hold while the phone is idle.
    @Test
    fun theKeptStartDueIsHeldNowEvenOverWhatIsBooked() {
        app.daily.said(phone.next(600))
        phone.pending = true
        phone.time += 601 * MINUTE
        phone.asked.clear()
        Process(phone).daily.keptStart()
        assertEquals(listOf("alarm 30", "hold"), phone.asked)
    }

    @Test
    fun aRingAsARunGoesAsksForNoSecondOneAndAnAlarmStandsStill() {
        app.daily.said(phone.next(-1))
        app.start()
        phone.asked.clear()
        phone.ring(app)
        assertEquals(listOf("alarm 30"), phone.asked)
    }

    @Test
    fun withNoRunWantedNothingIsBooked() {
        app.daily.keptStart()
        app.daily.said(phone.next(null))
        phone.asked.clear()
        Process(phone).daily.keptStart()
        assertEquals(emptyList<String>(), phone.asked)
    }

    // A change of the phone's clock or time zone. The day's time is a local one, so the kept start is the old clock's:
    // the section is asked, by a run, which runs only what is due and says the next start by the new one.

    @Test
    fun aChangeOfClockOrZoneHoldsARunAndItsAnswerSetsTheAlarmAnew() {
        app.daily.said(phone.next(600))
        phone.time -= 3 * 1440 * MINUTE // the clock set back: the alarm is days off
        phone.asked.clear()
        app.daily.clockChanged()
        assertEquals(listOf("alarm 30", "hold"), phone.asked)
        app.start()
        app.next()
        app.daily.said("""{"ran":false,"why":"not due","next":${(phone.time + 600 * MINUTE) / 1000}}""")
        assertEquals(listOf("alarm 30", "hold", "drop", "alarm 600"), phone.asked)
        assertEquals(listOf(false), app.finished)
    }

    @Test
    fun aChangeOfClockWithNothingBookedAsksNothing() {
        app.daily.clockChanged()
        app.daily.said(phone.next(null))
        phone.asked.clear()
        app.daily.clockChanged()
        assertEquals(emptyList<String>(), phone.asked)
    }

    // React Native's engine keeps the zone it first read (Hermes caches it, and React Native never has it look
    // again): one that runs would say the next start, and save a first prediction's time, by the zone left.
    @Test
    fun aNewTimeZoneIsReadByReactNativeBeforeTheSectionIsAsked() {
        app.daily.zoneChanged() // nothing booked: the section on the screen keeps time all the same
        assertEquals(listOf("react rezone"), phone.asked)
        phone.rezoned!!()
        app.daily.said(phone.next(600))
        phone.asked.clear()
        app.daily.zoneChanged()
        assertEquals(listOf("react rezone"), phone.asked)
        phone.rezoned!!()
        assertEquals(listOf("react rezone", "alarm 30", "hold"), phone.asked)
    }

    // The run goes on: its answer comes by the new zone already.
    @Test
    fun aNewTimeZoneAsARunGoesAsksForNoSecondOne() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        phone.asked.clear()
        app.daily.zoneChanged()
        phone.rezoned!!()
        assertEquals(emptyList<Boolean>(), app.finished)
        assertEquals(listOf("react rezone", "alarm 30"), phone.asked)
    }

    // Its answer, when it comes, is by the new clock already.
    @Test
    fun aChangeOfClockAsARunGoesAsksForNoSecondOne() {
        app.daily.said(phone.next(600))
        app.start()
        phone.asked.clear()
        app.daily.clockChanged()
        assertEquals(listOf("alarm 30"), phone.asked)
    }

    // The run.

    // A process started by Android for the job, as after the phone's restart: nothing of the tab's is there.
    @Test
    fun withNoViewAHiddenPageIsMadeInATaskOfItsOwn() {
        app.start()
        assertEquals("nothing is built inside the job's answer", 0, app.made)
        app.next()
        assertEquals(1, app.made)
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
        assertEquals(listOf("drop", "alarm 1440"), phone.asked)
        app.next(Daily.LIMIT_MS)
        assertEquals(listOf(false), app.finished)
    }

    @Test
    fun aRunTheSiteAnswersAsOffLeavesNothingBooked() {
        app.start()
        app.next()
        app.daily.said("""{"ran":false,"why":"off","next":null}""")
        assertEquals(listOf("alarm off", "drop"), phone.asked)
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

    // The ring from outside (a server's push), the net under the phone's own alarm.

    /** The phone's alarm never rang: the run's time has passed, and nothing is held. */
    private fun late(): Long {
        app.daily.said(phone.next(600))
        val set = phone.seconds() + 600 * 60
        phone.time += 645 * MINUTE
        phone.asked.clear()
        return set
    }

    @Test
    fun aRingFromOutsideWithTheRunDueIsShownAtOnceAndHeldByTheService() {
        late()
        app.daily.rung(high = true)
        assertEquals(listOf("notice SENDING", "alarm 30", "drop", "hold by the service"), phone.asked)
    }

    // A foreground service may not be started on a message Google has lowered: the job then.
    @Test
    fun aRingNotOfHighPriorityIsHeldByTheJobAndStartsNoService() {
        late()
        app.daily.rung(high = false)
        assertEquals(listOf("notice SENDING", "alarm 30", "hold"), phone.asked)
    }

    // Left to go, the refusal would end the app, the run not held by anything.
    @Test
    fun whereAndroidRefusesTheServiceTheJobHoldsTheRun() {
        late()
        phone.refuses = true
        app.daily.rung(high = true)
        assertEquals(listOf("notice SENDING", "alarm 30", "drop", "hold by the service", "hold"), phone.asked)
        assertTrue(phone.pending)
    }

    @Test
    fun aRingWhileARunIsHeldStartsNone() {
        late()
        app.daily.rung(high = true)
        app.start()
        app.next()
        phone.asked.clear()
        app.daily.rung(high = true)
        app.daily.rung(high = false)
        assertEquals(listOf("notice SENDING", "alarm 30", "notice SENDING", "alarm 30"), phone.asked)
        assertEquals(1, app.made)
    }

    // The job the alarm asked and Android held back may come up once the ring's service holds the run.
    @Test
    fun aSecondHolderComingUpWhileARunIsHeldHoldsNothing() {
        app.daily.said(phone.next(-1))
        assertTrue(app.start())
        app.next()
        assertEquals(false, app.start())
        app.next()
        assertEquals(1, app.made)
        assertEquals(emptyList<Boolean>(), app.finished)
    }

    @Test
    fun aRingAfterTheDaysRunAnsweredStartsNone() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        app.daily.said(phone.ran(1439))
        phone.asked.clear()
        app.daily.rung(high = true)
        assertEquals(listOf("notice NOTHING_DUE"), phone.asked)
    }

    // A run that failed for a wallet waits to try again, its alarm ahead: nothing is held, and predictions are owed.
    @Test
    fun aRingWhileAFailedRunWaitsSaysSoAndNotThatThereIsNothingToSend() {
        fun rungAfter(answer: String): List<String> {
            app.daily.said(phone.next(-1))
            app.start()
            app.next()
            app.daily.said(answer)
            phone.asked.clear()
            Process(phone).daily.rung(high = true) // the process may be another by then
            return phone.asked.toList()
        }
        val wait = """"next":${phone.seconds() + 3600}}"""
        assertEquals(listOf("notice LATER"), rungAfter("""{"ran":true,"left":1,"wallets":2,$wait"""))
        assertEquals(listOf("notice LATER"), rungAfter("""{"ran":false,"why":"waiting to try again",$wait"""))
        assertEquals(listOf("notice NOTHING_DUE"), rungAfter(phone.ran(1439)))
    }

    // None has anything to open by a tap, so each goes by itself. The one for a run stays while one can still be going.
    @Test
    fun everyNoticeOfARingEndsByItself() {
        assertEquals(Daily.LIMIT_MS, Notice.SENDING.standsMs)
        assertEquals(60 * MINUTE, Notice.NOTHING_DUE.standsMs)
        assertEquals(60 * MINUTE, Notice.LATER.standsMs)
    }

    @Test
    fun aRingWithNoRunWantedShowsAndStartsNothing() {
        app.daily.rung(high = true)
        assertEquals(emptyList<String>(), phone.asked)
    }

    // The last starts' times, for the Satori Service.

    @Test
    fun aStartsTimesAreKeptFromItsRingToItsAnswer() {
        app.daily.said(phone.next(600))
        val set = phone.seconds() + 600 * 60
        phone.ring()
        app.start()
        phone.time += 2000
        app.next()
        phone.time += 40_000
        app.daily.said(phone.ran(1439))
        val end = phone.seconds()
        assertEquals(
            listOf(mapOf("set" to set, "rang" to set, "held" to set, "started" to set + 2, "ended" to end, "how" to "answered")),
            phone.starts(Process(phone)),
        )
    }

    @Test
    fun aRingFromOutsideIsKeptWithTheStartItFindsDue() {
        val set = late()
        app.daily.rung(high = true)
        assertEquals(listOf(mapOf("set" to set, "pushed" to phone.seconds())), phone.starts(app))
    }

    @Test
    fun aRingThatCameLowerThanHighIsSaidSo() {
        val set = late()
        app.daily.rung(high = false)
        assertEquals(listOf(mapOf("set" to set, "pushed" to phone.seconds(), "lowered" to true)), phone.starts(app))
    }

    @Test
    fun howARunEndedIsKept() {
        val ends = listOf<Pair<String, (Process) -> Unit>>(
            "failed" to { it.daily.failed() },
            "cut off" to { it.next(Daily.LIMIT_MS) },
            "stopped" to { it.daily.stop() },
        )
        for ((how, end) in ends) {
            val phone = Phone()
            val app = Process(phone)
            app.daily.said(phone.next(-1))
            app.start()
            app.next()
            end(app)
            assertEquals(how, phone.starts(app).single()["how"])
        }
        val phone = Phone()
        val old = Process(phone, able = false)
        old.daily.said(phone.next(-1))
        old.start()
        old.next()
        assertEquals("no page", phone.starts(old).single()["how"])
    }

    // Told as the run answers, while what holds it still does.
    @Test
    fun theTimesAskedAsTheRunAnswersSayItAnswered() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        val told = phone.told(app, answered = true).getJSONArray("starts").getJSONObject(0)
        assertEquals("answered", told.getString("how"))
        assertEquals("this-phone", phone.told(app).getString("fid"))
        assertEquals("Europe/Paris", phone.told(app).getString("tz"))
    }

    // The section sends them as the run answers, before its word ends the run: the end written then would make a start
    // of nothing but its end, told again over the whole one.
    @Test
    fun aStartTakenAsItsRunAnsweredIsNotKeptAgainByTheRunsEnd() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        app.daily.told(phone.told(app, answered = true).toString())
        app.daily.said(phone.ran(1439))
        assertEquals(emptyList<Any>(), phone.starts(app))
    }

    // A start can be rung more than once: the first time says how late the phone was.
    @Test
    fun eachOfAStartsTimesIsTheFirstOne() {
        val set = late()
        app.daily.rung(high = true)
        val first = phone.seconds()
        phone.time += MINUTE
        app.daily.rung(high = true)
        assertEquals(listOf(mapOf("set" to set, "pushed" to first)), phone.starts(app))
    }

    // Cut off while the Service was still being told: the run answered all the same.
    @Test
    fun anAnsweredStartStaysAnsweredWhateverEndsItsHolder() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        phone.told(app, answered = true)
        val answered = phone.seconds()
        phone.time += MINUTE
        app.next(Daily.LIMIT_MS)
        val start = phone.starts(app).single()
        assertEquals("answered", start["how"])
        assertEquals(answered, start["ended"])
    }

    // Told as cut off, and answered on its next try before the Service's word came back: that is still to be told.
    @Test
    fun aStartThatEndedAgainSinceItWasToldIsKept() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        app.next(Daily.LIMIT_MS)
        val told = phone.told(app)
        app.start()
        app.next()
        app.daily.said(phone.ran(1439))
        app.daily.told(told.toString())
        assertEquals("answered", phone.starts(app).single()["how"])
    }

    @Test
    fun theTimesAreKeptUntilToldAndAStartStillGoingUntilItHasEnded() {
        app.daily.said(phone.next(-1))
        app.start()
        app.next()
        val going = phone.told(app)
        app.daily.told(going.toString())
        assertEquals("not ended: kept", 1, phone.starts(app).size)
        app.daily.said(phone.ran(1439))
        val ended = phone.told(app)
        app.daily.told(going.toString())
        assertEquals("it has changed since that was told", 1, phone.starts(Process(phone)).size)
        app.daily.told(ended.toString())
        assertEquals(0, phone.starts(Process(phone)).size)
    }

    @Test
    fun onlyTheLastStartsAreKept() {
        for (day in 1..10) {
            app.daily.said(phone.next(1440))
            phone.ring()
            app.start()
            app.next()
            app.daily.failed()
            app.daily.said(phone.next(1440))
        }
        assertEquals(7, phone.starts(app).size)
    }

    // A build with no google-services.json, or a phone with no Google services.
    @Test
    fun withNoPushThereIsNoIdAndTheTimesAreKept() {
        phone.fid = null
        app.daily.said(phone.next(-1))
        app.start()
        assertEquals(false, phone.told(app).has("fid"))
        assertEquals(1, phone.starts(app).size)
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
    fun aWordOfAChangeOnceARunHasStartedSetsNothingAndEndsNothing() {
        app.start()
        app.daily.said(phone.next(600))
        assertEquals(emptyList<String>(), phone.asked)
        assertEquals(emptyList<Boolean>(), app.finished)
    }
}
