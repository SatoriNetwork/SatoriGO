package com.satori.wallet

import java.io.File
import java.io.IOException

/**
 * The string entries of Magic's `SharedPreferencesAsync` file, `files/datastore/FlutterSharedPreferences.preferences_pb`
 * (an AndroidX DataStore file), read by hand and only read. It is a protobuf `PreferenceMap`: repeated
 * field 1 is an entry {1: key (string), 2: Value}, and a Value of text is field 5. Anything else in it
 * (numbers, flags, lists) is skipped. A file that is not this shape throws [IOException].
 */
object MagicPrefs {
    fun strings(file: File): Map<String, String> {
        if (!file.isFile) return emptyMap()
        val out = LinkedHashMap<String, String>()
        val map = Reader(file.readBytes())
        while (!map.done) {
            val tag = map.varint()
            if (tag != FIELD_ENTRY) {
                map.skip(tag)
                continue
            }
            val entry = Reader(map.bytes())
            var key: String? = null
            var value: String? = null
            while (!entry.done) {
                when (val field = entry.varint()) {
                    FIELD_KEY -> key = entry.text()
                    FIELD_VALUE -> {
                        val inner = Reader(entry.bytes())
                        while (!inner.done) {
                            val t = inner.varint()
                            if (t == FIELD_STRING) value = inner.text() else inner.skip(t)
                        }
                    }
                    else -> entry.skip(field)
                }
            }
            if (key != null && value != null) out[key] = value
        }
        return out
    }

    // Tags: (field number shl 3) or wire type. Wire type 2 is length-delimited.
    private const val FIELD_ENTRY = (1L shl 3) or 2
    private const val FIELD_KEY = (1L shl 3) or 2
    private const val FIELD_VALUE = (2L shl 3) or 2
    private const val FIELD_STRING = (5L shl 3) or 2

    private class Reader(private val data: ByteArray) {
        private var at = 0
        val done get() = at >= data.size

        fun varint(): Long {
            var result = 0L
            var shift = 0
            while (true) {
                if (at >= data.size || shift > 63) throw IOException("bad varint")
                val b = data[at++].toInt()
                result = result or ((b and 0x7f).toLong() shl shift)
                if (b and 0x80 == 0) return result
                shift += 7
            }
        }

        fun bytes(): ByteArray {
            val size = length()
            return data.copyOfRange(at, at + size).also { at += size }
        }

        fun text(): String = String(bytes(), Charsets.UTF_8)

        /** Steps over the value that follows [tag]. */
        fun skip(tag: Long) {
            when ((tag and 7).toInt()) {
                0 -> varint()
                1 -> at += fixed(8)
                2 -> {
                    // length() moves `at` past the size, so it is read before the sum, not inside it.
                    val size = length()
                    at += size
                }
                5 -> at += fixed(4)
                else -> throw IOException("unsupported wire type")
            }
        }

        private fun fixed(n: Int): Int {
            if (n > data.size - at) throw IOException("bad length")
            return n
        }

        private fun length(): Int {
            val size = varint()
            if (size < 0 || size > data.size - at) throw IOException("bad length")
            return size.toInt()
        }
    }
}
