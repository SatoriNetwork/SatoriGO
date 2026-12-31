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

    override fun start(over: () -> Unit): (() -> Unit)? {
        if (gone) return null
        val id = ++last
        going[id] = over
        did.add("start $id")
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

}

/** A process of the app with the switch on. */
private class App {
    private val time = 1_000_000_000_000L
    private val posted = mutableListOf<Pair<Long, () -> Unit>>()

    /** What was asked of Android's alarm and holder. */
    val asked = mutableListOf<String>()

    /** The jobs Android was told are done, and whether each is to be run again. */
    val finished = mutableListOf<Boolean>()
    val engine = Engine()

    private val holder = object : Holder {
        override fun now() = Unit.also { asked.add("hold") }
        override fun cancel() = Unit.also { asked.add("drop") }
        override fun pending() = false
    }
    private val alarm = object : Alarm {
        override fun mayBeExact() = true
        override fun exactly(at: Long) = Unit.also { asked.add("alarm ${(at - time) / MINUTE}") }
        override fun about(at: Long) = Unit.also { asked.add("inexact alarm ${(at - time) / MINUTE}") }
        override fun cancel() = Unit.also { asked.add("alarm off") }
    }
    private val kept = object : Kept {
        override var owed = false
        override var at: Long? = null
        override var times: String? = null
    }
    val daily: Daily = Daily(holder, alarm, kept, { after, what -> posted.add(after to what) }, { native.page() }, now = { time })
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
        assertEquals(listOf("drop", "alarm 600"), app.asked)
    }

    // The job's run.

    @Test
    fun theRunIsTheHeadlessTask() {
        app.job()
        assertEquals(listOf("start 1"), did())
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
        assertEquals(listOf("drop", "alarm 600"), app.asked)
    }

    @Test
    fun aRunCutOffFinishesItsTaskAndTheJob() {
        app.job()
        app.cutOff()
        app.engine.tell()
        assertEquals(listOf("start 1", "finish 1"), did())
        assertEquals(listOf(true), app.finished)
    }

    @Test
    fun aRunCutOffLeavesNothingToFailTheNextOne() {
        app.job()
        app.cutOff()
        app.job() // Android runs it again, after its backoff
        app.engine.end(1) // the first run's task reaches its own end
        app.engine.tell()
        assertEquals(listOf("start 1", "finish 1", "start 2"), did())
        assertEquals(listOf(true), app.finished)
    }

    @Test
    fun aJobAndroidStopsFinishesItsTask() {
        app.job()
        app.daily.stop()
        app.engine.tell()
        assertEquals(listOf("start 1", "finish 1"), did())
        assertEquals(emptyList<Boolean>(), app.finished)
    }

    // React Native gone, by a crash of the section's or its being started anew: its tasks never end by themselves.

    @Test
    fun aRunWhoseReactNativeIsGoneEndsToBeRunAgain() {
        app.job()
        app.native.lost()
        assertEquals(listOf(true), app.finished)
        assertEquals(listOf("start 1"), did()) // nothing is asked of what is gone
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
        assertEquals(listOf("start 1"), did())
    }

    @Test
    fun aRunAskedBeforeReactNativeIsUpStartsOnceItIs() {
        app.engine.up = false
        app.job()
        assertEquals(emptyList<String>(), did())
        app.engine.comesUp()
        assertEquals(listOf("start 1"), did())
    }
}
