package com.satori.wallet.phonedata

import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Which fixes become points: one after every 100 m moved, never closer than 60 s, and one careful
 * fix for a stay, when 5 minutes have brought no new point ([Tuning]). A move shorter than the new
 * fix's own accuracy is no move: a phone lying still has coarse fixes that hop.
 *
 * @param wakeAt asked to wake the phone when a careful fix comes due, on [Fix.atMs]'s clock
 */
class Cadence(private val wakeAt: (Long) -> Unit = {}) {
    private var last: Fix? = null
    private var stayTaken = false

    /** A fix of the ordinary updates. True: it is a point. */
    fun moved(fix: Fix): Boolean {
        val from = last
        if (from != null) {
            val metres = metresBetween(from, fix)
            if (metres < Tuning.MOVE_METRES || metres < fix.accuracy) return false
            if (tooSoon(from, fix)) {
                // The location service now waits for 100 m from here, and a phone that has arrived
                // says no more: the careful fix is what sends this place.
                stayTaken = false
                askToWake()
                return false
            }
        }
        last = fix
        stayTaken = false
        askToWake()
        return true
    }

    /** When this stay's careful fix is due, on [Fix.atMs]'s clock; null when there is none to take. */
    fun stillDueAt(): Long? = if (stayTaken) null else last?.let { it.atMs + Tuning.STILL_AFTER_MS }

    /** True once a stay, when the careful fix is due: the caller then takes it. */
    fun takeStill(now: Long): Boolean {
        val due = stillDueAt() ?: return false
        if (now < due) return false
        stayTaken = true
        return true
    }

    /** The careful fix. True: it is a point, however near the last one. */
    fun careful(fix: Fix): Boolean {
        val from = last
        if (from != null && tooSoon(from, fix)) return false
        last = fix
        return true
    }

    private fun askToWake() {
        stillDueAt()?.let(wakeAt)
    }

    private fun tooSoon(from: Fix, to: Fix) = to.atMs - from.atMs < Tuning.MOVE_INTERVAL_MS - Tuning.MOVE_EARLY_MS
}

private const val EARTH_METRES = 6_371_008.8

/** The great-circle distance (haversine). */
fun metresBetween(a: Fix, b: Fix): Double {
    val dLat = Math.toRadians(b.lat - a.lat)
    val dLon = Math.toRadians(b.lon - a.lon)
    val h = sin(dLat / 2).pow(2) + cos(Math.toRadians(a.lat)) * cos(Math.toRadians(b.lat)) * sin(dLon / 2).pow(2)
    return 2 * EARTH_METRES * asin(min(1.0, sqrt(h)))
}
