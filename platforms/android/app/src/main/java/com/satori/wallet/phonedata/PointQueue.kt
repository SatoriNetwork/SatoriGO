package com.satori.wallet.phonedata

import com.satori.wallet.BlobFiles
import java.io.File

/**
 * The points waiting to be sent, one file each, oldest first, each with the key of the neuron it
 * was taken for. Bounded: when full the oldest goes. One instance for a folder.
 */
class PointQueue(folder: File, private val max: Int = Tuning.MAX_WAITING) {
    class Entry(val id: Long, val to: String, val body: String)

    private val files = BlobFiles(folder)
    private val ids = ArrayDeque(files.keys().mapNotNull { it.toLongOrNull() }.sorted())
    private var newest = ids.lastOrNull() ?: 0L

    val size: Int get() = ids.size

    /** Written to disk before this returns. */
    fun add(to: String, body: String) {
        val id = newest + 1
        files.write(id.toString(), "$to\n$body".toByteArray(Charsets.UTF_8))
        newest = id
        ids.addLast(id)
        while (ids.size > max) remove(ids.first())
    }

    fun oldest(): Entry? {
        while (true) {
            val id = ids.firstOrNull() ?: return null
            read(id)?.let { return it }
            remove(id) // gone, or cut short
        }
    }

    fun remove(id: Long) {
        files.remove(id.toString())
        ids.remove(id)
    }

    /** Deletes every point that is not for [to]; all of them when it is null. */
    fun keepOnly(to: String?) {
        ids.toList().filter { to == null || read(it)?.to != to }.forEach(::remove)
    }

    private fun read(id: Long): Entry? {
        val text = files.read(id.toString())?.toString(Charsets.UTF_8) ?: return null
        val cut = text.indexOf('\n')
        return if (cut <= 0) null else Entry(id, text.substring(0, cut), text.substring(cut + 1))
    }
}
