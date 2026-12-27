package com.satori.wallet.daily

import com.facebook.react.bridge.Promise
import com.satori.wallet.satorinative.said
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Test

private const val MINUTE = 60_000L

/** React Native: up or not yet, and the tasks started and finished. */
private class Engine : TaskEngine {
    var up = true
    val did = mutableListOf<String>()
    private var last = 0
    private val waiting = mutableListOf<() -> Unit>()
    private val going = mutableMapOf<Int, () -> Unit>()

    /** Ends not told yet: React Native tells them later, on the main thread. */
    private val ended = mutableListOf<() -> Unit>()

    override fun whenUp(then: () -> Unit) {
        if (up) then() else waiting.add(then)
    }

    override fun start(run: Boolean, over: () -> Unit): Int {
        going[++last] = over
        did.add("start $last run=$run")
        return last
    }

    override fun finish(id: Int) {
        did.add("finish $id")
        end(id)
    }

    /** The task is over: by its promise, its timeout or [finish]. */
    fun end(id: Int) {
        going.remove(id)?.let(ended::add)
    }

    fun tell() = ended.toList().also { ended.clear() }.forEach { it() }

    fun comesUp() {
        up = true
        waiting.toList().also { waiting.clear() }.forEach { it() }
    }
}

/** A process of the app with the switch on. */
private class App {
    private val time = 1_000_000_000_000L
    private val posted = mutableListOf<Pair<Long, () -> Unit>>()

    /** What was asked of Android's scheduler. */
    val asked = mutableListOf<String>()

    /** The jobs Android was told are done, and whether each is to be run again. */
    val finished = mutableListOf<Boolean>()
    val engine = Engine()

    private val jobs = object : Jobs {
        override fun set(afterMs: Long) = Unit.also { asked.add("set ${afterMs / MINUTE}") }
        override fun cancel() = Unit.also { asked.add("cancel") }
        override fun pending() = false
    }
    private val kept = object : Kept {
        override var at: Long? = null
    }
    val daily: Daily = Daily(jobs, kept, { after, what -> posted.add(after to what) }, { native.page() }, { time })
    val native: DailyNative = DailyNative(daily, engine)

    private fun come(after: Long) {
        val due = posted.filter { it.first == after }
        posted.removeAll(due)
        due.forEach { it.second() }
    }

    /** Android starts the job. */
    fun job() {
        daily.start { finished.add(it) }
        come(0)
    }

    fun cutOff() = come(Daily.LIMIT_MS)

    fun ran() = """{"ran":true,"wallets":2,"left":0,"next":${(time + 600 * MINUTE) / 1000}}"""
}

class DailyNativeTest {
    private val app = App()

    private fun did() = app.engine.did

    // The word.

    @Test
    fun theWordIsTakenOnTheMainThreadAndOnlyThenAnswered() {
        val main = mutableListOf<() -> Unit>()
        val answered = mutableListOf<String>()
        val promise = Proxy.newProxyInstance(javaClass.classLoader, arrayOf(Promise::class.java)) { _, method, _ ->
            answered.add("${method.name} after ${app.finished}")
            null
        } as Promise
        app.job()
        promise.said(app.ran(), { main.add(it) }) { app.daily }
        assertEquals(emptyList<Boolean>(), app.finished)
        assertEquals(emptyList<String>(), answered)
        main.forEach { it() }
        assertEquals(listOf("resolve after [false]"), answered)
        assertEquals(listOf("set 600"), app.asked)
    }

    // The job's run.

    @Test
    fun withNoSectionOnTheScreenTheRunIsTheHeadlessTask() {
        app.job()
        assertEquals(listOf("start 1 run=true"), did())
    }

    @Test
    fun theRunsTaskOverWithNoWordIsARunThatFailed() {
        app.job()
        app.engine.end(1)
        app.engine.tell()
        assertEquals(listOf(true), app.finished)
    }

    @Test
    fun theRunsTaskOverAfterItsWordChangesNothing() {
        app.native.shown(true)
        app.job()
        app.daily.said(app.ran())
        app.engine.end(1)
        app.engine.tell()
        assertEquals(listOf(false), app.finished)
        assertEquals(listOf("set 600"), app.asked)
    }

    @Test
    fun noOtherTasksEndCountsAsTheRunFailing() {
        app.native.shown(true)
        app.native.shown(false) // task 1 asks what stands
        app.job() // task 2 runs
        app.engine.end(1)
        app.engine.tell()
        assertEquals(emptyList<Boolean>(), app.finished)
        app.engine.end(2)
        app.engine.tell()
        assertEquals(listOf(true), app.finished)
    }

    @Test
    fun aRunCutOffFinishesItsTaskAndTheJob() {
        app.job()
        app.cutOff()
        app.engine.tell()
        assertEquals(listOf("start 1 run=true", "finish 1"), did())
        assertEquals(listOf(true), app.finished)
    }

    @Test
    fun aJobAndroidStopsFinishesItsTask() {
        app.job()
        app.daily.stop()
        app.engine.tell()
        assertEquals(listOf("start 1 run=true", "finish 1"), did())
        assertEquals(emptyList<Boolean>(), app.finished)
    }

    // One start a question.

    @Test
    fun askedAgainWhileItIsAnsweredNothingMoreStarts() {
        app.job()
        app.native.ask(true)
        app.native.ask(false)
        app.native.ask(false)
        assertEquals(listOf("start 1 run=true", "start 2 run=false"), did())
    }

    @Test
    fun askedOnceItIsOverItStartsAgain() {
        app.native.ask(false)
        app.engine.end(1)
        app.engine.tell()
        app.native.ask(false)
        assertEquals(listOf("start 1 run=false", "start 2 run=false"), did())
    }

    @Test
    fun askedTwiceBeforeReactNativeIsUpItStartsOnce() {
        app.engine.up = false
        app.job()
        app.native.ask(true)
        assertEquals(emptyList<String>(), did())
        app.engine.comesUp()
        assertEquals(listOf("start 1 run=true"), did())
    }

    @Test
    fun aRunCutOffBeforeReactNativeIsUpStartsNoTask() {
        app.engine.up = false
        app.job()
        app.cutOff()
        app.engine.comesUp()
        assertEquals(emptyList<String>(), did())
        assertEquals(listOf(true), app.finished)
    }

    // The section as Daily's tab.

    @Test
    fun theSectionLeftAsksWhenTheNextRunWouldStart() {
        app.native.shown(true)
        assertEquals(emptyList<String>(), did())
        app.native.shown(false)
        assertEquals(listOf("start 1 run=false"), did())
    }

    @Test
    fun theAppLeftAsksTooAndOnlyOnceASectionWasShown() {
        app.native.front(false)
        app.native.front(true)
        assertEquals(emptyList<String>(), did())
        app.native.shown(true)
        app.native.front(false)
        assertEquals(listOf("start 1 run=false"), did())
    }

    @Test
    fun onTheScreenTheSectionIsAskedForTheRun() {
        app.native.shown(true)
        app.job()
        assertEquals(listOf("start 1 run=true"), did())
        // Asked of the tab, the run has no page of its own to close.
        app.cutOff()
        assertEquals(listOf("start 1 run=true"), did())
        assertEquals(listOf(true), app.finished)
    }

    @Test
    fun withTheAppLeftTheSectionIsNotOnTheScreen() {
        app.native.shown(true)
        app.native.front(false) // task 1 asks what stands
        app.job() // the section is let go of: task 2 is a run of its own, which a cut-off finishes
        app.cutOff()
        assertEquals(listOf("start 1 run=false", "start 2 run=true", "finish 2"), did())
    }

    @Test
    fun aSectionOpenedDuringARunTakesItOverAndThatIsNoFailure() {
        app.job()
        app.native.shown(true)
        app.engine.tell()
        assertEquals(listOf("start 1 run=true", "finish 1", "start 2 run=true"), did())
        assertEquals(emptyList<Boolean>(), app.finished)
        app.engine.end(2)
        app.engine.tell()
        assertEquals(listOf(true), app.finished)
    }
}
