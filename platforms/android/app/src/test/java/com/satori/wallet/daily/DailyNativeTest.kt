package com.satori.wallet.daily

import com.facebook.react.bridge.Promise
import com.satori.wallet.satorinative.said
import java.lang.reflect.Proxy
import org.junit.Assert.assertEquals
import org.junit.Test

private const val MINUTE = 60_000L

/** React Native: up or not yet, and the tasks started and ended. */
private class Engine : TaskEngine {
    var up = true

    /** React Native gone by the time the task is to start. */
    var gone = false
    val did = mutableListOf<String>()
    private var last = 0
    private val waiting = mutableListOf<() -> Unit>()
    private val going = mutableMapOf<Int, () -> Unit>()

    /** Ends not told yet: React Native tells them later, on the main thread. */
    private val ended = mutableListOf<() -> Unit>()

    override fun whenUp(then: () -> Unit) {
        if (up) then() else waiting.add(then)
    }

    override fun start(run: Boolean, over: () -> Unit): (() -> Unit)? {
        if (gone) return null
        val id = ++last
        going[id] = over
        did.add("start $id run=$run")
        return {
            did.add("finish $id")
            end(id)
        }
    }

    /** The task is over: by its promise, its timeout or its end being asked. */
    fun end(id: Int) {
        going.remove(id)?.let(ended::add)
    }

    fun tell() = ended.toList().also { ended.clear() }.forEach { it() }

    fun comesUp() {
        up = true
        waiting.toList().also { waiting.clear() }.forEach { it() }
    }

    /** It never comes up for those waiting: what they waited on is gone. */
    fun forgets() = waiting.clear()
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

    /** The person opens the section and leaves it. */
    fun lookedAt() {
        native.shown(true)
        native.shown(false)
    }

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
    fun theRunIsTheHeadlessTask() {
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
        app.job()
        app.daily.said(app.ran())
        app.engine.tell()
        assertEquals(listOf(false), app.finished)
        assertEquals(listOf("set 600"), app.asked)
    }

    @Test
    fun noOtherTasksEndCountsAsTheRunFailing() {
        app.lookedAt() // task 1 reads what stands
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
    fun aRunCutOffWithTheSectionOnTheScreenLeavesNothingToFailTheNextOne() {
        app.native.shown(true)
        app.job()
        app.cutOff()
        app.job() // Android runs it again, after its backoff
        app.engine.end(1) // the first run's task reaches its own end
        app.engine.tell()
        assertEquals(listOf("start 1 run=true", "finish 1", "start 2 run=true"), did())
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

    // React Native gone, by a crash of the section's or its being started anew: its tasks never end by themselves.

    @Test
    fun aRunWhoseReactNativeIsGoneEndsToBeRunAgain() {
        app.job()
        app.native.lost()
        assertEquals(listOf(true), app.finished)
        assertEquals(listOf("start 1 run=true"), did()) // nothing is asked of what is gone
    }

    @Test
    fun whatStandsIsReadAnewAfterReactNativeWent() {
        app.lookedAt() // a reading that is never to end
        app.native.lost()
        app.lookedAt()
        assertEquals(listOf("start 1 run=false", "start 2 run=false"), did())
    }

    // One start a question, and none lost.

    @Test
    fun askedAgainWhileItIsAnsweredNothingMoreStarts() {
        app.lookedAt()
        app.lookedAt()
        assertEquals(listOf("start 1 run=false"), did())
    }

    @Test
    fun askedOnceItIsOverItStartsAgain() {
        app.lookedAt()
        app.engine.end(1)
        app.engine.tell()
        app.lookedAt()
        assertEquals(listOf("start 1 run=false", "start 2 run=false"), did())
    }

    @Test
    fun askedTwiceBeforeReactNativeIsUpItStartsOnce() {
        app.engine.up = false
        app.lookedAt()
        app.lookedAt()
        assertEquals(emptyList<String>(), did())
        app.engine.comesUp()
        assertEquals(listOf("start 1 run=false"), did())
    }

    @Test
    fun whatReactNativeNeverCameUpForIsAskedAgain() {
        app.engine.up = false
        app.lookedAt()
        app.engine.forgets()
        app.engine.up = true
        app.lookedAt()
        assertEquals(listOf("start 1 run=false"), did())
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

    @Test
    fun aRunWithReactNativeGoneByItsStartFailedAndTheNextOneStarts() {
        app.engine.gone = true
        app.job()
        assertEquals(listOf(true), app.finished)
        app.engine.gone = false
        app.job()
        assertEquals(listOf("start 1 run=true"), did())
    }

    // What stands, read where Daily.left asks the web view.

    @Test
    fun theSectionLeftReadsWhenTheNextRunWouldStart() {
        app.native.shown(true)
        assertEquals(emptyList<String>(), did())
        app.native.shown(false)
        assertEquals(listOf("start 1 run=false"), did())
    }

    @Test
    fun theAppLeftReadsItTooOnlyOnceTheSectionWasShown() {
        app.native.front(false)
        app.native.front(true)
        assertEquals(emptyList<String>(), did())
        app.native.shown(true)
        app.native.front(false)
        assertEquals(listOf("start 1 run=false"), did())
    }

    @Test
    fun whileARunGoesNothingIsRead() {
        app.native.shown(true)
        app.job()
        app.native.front(false)
        app.native.shown(false)
        assertEquals(listOf("start 1 run=true"), did())
    }
}
