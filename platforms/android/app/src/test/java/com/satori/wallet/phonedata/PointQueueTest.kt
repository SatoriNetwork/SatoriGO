package com.satori.wallet.phonedata

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class PointQueueTest {
    @get:Rule
    val tmp = TemporaryFolder()

    private fun queue(max: Int = 100) = PointQueue(File(tmp.root, "waiting"), max)

    private fun drain(queue: PointQueue): List<String> {
        val bodies = mutableListOf<String>()
        while (true) {
            val entry = queue.oldest() ?: return bodies
            bodies.add(entry.body)
            queue.remove(entry.id)
        }
    }

    @Test
    fun pointsSurviveARestartAndComeOutOldestFirst() {
        val first = queue()
        (1..12).forEach { first.add(KEY_A, "p$it") }
        val again = queue()
        assertEquals(12, again.size)
        again.add(KEY_A, "p13")
        assertEquals((1..13).map { "p$it" }, drain(again))
        assertEquals(0, queue().size)
    }

    @Test
    fun aPointStaysUntilItIsRemoved() {
        val q = queue()
        q.add(KEY_A, "one\nwith a second line")
        assertEquals("one\nwith a second line", q.oldest()!!.body)
        assertEquals(KEY_A, q.oldest()!!.to)
        assertEquals(1, queue().size)
    }

    @Test
    fun aFullQueueDropsTheOldest() {
        val q = queue(max = 3)
        (1..5).forEach { q.add(KEY_A, "p$it") }
        assertEquals(3, q.size)
        assertEquals(listOf("p3", "p4", "p5"), drain(queue(max = 3)))
    }

    @Test
    fun onlyOneNeuronsPointsAreKept() {
        val q = queue()
        q.add(KEY_A, "a1")
        q.add(KEY_B, "b1")
        q.add(KEY_A, "a2")
        q.keepOnly(KEY_A)
        assertEquals(listOf("a1", "a2"), drain(q))
        q.add(KEY_A, "a3")
        q.keepOnly(null)
        assertEquals(0, q.size)
    }

    @Test
    fun aFileCutShortIsDroppedNotSent() {
        val q = queue()
        q.add(KEY_A, "p1")
        q.add(KEY_A, "p2")
        File(tmp.root, "waiting").listFiles()!!.minByOrNull { it.name }!!.writeBytes(ByteArray(0))
        assertEquals("p2", q.oldest()!!.body)
        assertEquals(1, q.size)
        q.remove(q.oldest()!!.id)
        assertNull(q.oldest())
    }
}
