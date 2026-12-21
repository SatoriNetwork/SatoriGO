package com.satori.wallet.phonedata

import org.json.JSONObject
import java.util.Locale
import kotlin.math.ceil
import kotlin.math.roundToInt

/** One position, as the phone's location service gave it. */
data class Fix(
    val lat: Double,
    val lon: Double,
    /** When the fix was taken, in unix seconds. */
    val time: Long,
    /** Metres. */
    val accuracy: Float,
    /** When the fix was taken on the clock that only goes forward, for the rule of [Cadence]. */
    val atMs: Long,
    /** Metres above sea level. */
    val altitude: Double? = null,
    /** Metres a second. */
    val speed: Float? = null,
)

/** How the phone was when the point was taken, in OwnTracks' terms; null where it cannot be told. */
data class PhoneNow(
    /** Per cent. */
    val battery: Int? = null,
    /** `bs`: 1 unplugged, 2 charging, 3 full. */
    val charging: Int? = null,
    /** `conn`: `w` wifi, `m` mobile, `o` offline. */
    val connection: String? = null,
)

/**
 * The location message OwnTracks posts (its booklet, tech/json), which Ingest takes. `acc` is
 * always there: the neuron reads a missing one as a perfect fix.
 */
fun message(fix: Fix, phone: PhoneNow, trackerId: String, madeAt: Long): String =
    JSONObject().apply {
        put("_type", "location")
        put("lat", fix.lat)
        put("lon", fix.lon)
        put("tst", fix.time)
        put("acc", ceil(fix.accuracy).toInt().coerceAtLeast(1))
        put("tid", trackerId)
        fix.altitude?.let { put("alt", it.roundToInt()) }
        fix.speed?.let { put("vel", (it * 3.6f).roundToInt()) }
        phone.battery?.let { put("batt", it) }
        phone.charging?.let { put("bs", it) }
        phone.connection?.let { put("conn", it) }
        put("created_at", madeAt)
    }.toString()

/** Ingest keeps this much of a device's name. */
private const val NAME_LENGTH = 32

/**
 * `<model>-<4 hex of the install id>`, the stream's name at Ingest, so two phones of one model do
 * not share a stream. Written as Ingest would write it, and short enough that it keeps the hex.
 */
fun deviceName(model: String, installId: String): String {
    val suffix = installId.take(4)
    val slug = model.lowercase(Locale.ROOT).replace(Regex("[^a-z0-9]+"), "-").trim('-')
        .take(NAME_LENGTH - suffix.length - 1).trim('-')
    return "${slug.ifEmpty { "android" }}-$suffix"
}
