package com.satori.wallet.daily

import org.json.JSONArray
import org.json.JSONObject

private const val KEPT_STARTS = 7

/**
 * The last starts' times, for the Satori Service (satori-native/src/ring.js): no address and no name, unix seconds only.
 * One entry a start, under the time it was set for (`set`): when its alarm `rang`, when the server's ring `pushed` (and
 * whether Google had `lowered` it), when it was `held`, its task `started`, and when and `how` it `ended`.
 */
internal class Times(private val kept: Kept) {
    fun all(): JSONArray = kept.times?.let(::JSONArray) ?: JSONArray()

    /** [value] as the start's [name], where it has none yet: the first ring, the first hold. */
    fun first(set: Long, name: String, value: Any) = change(set) { if (!it.has(name)) it.put(name, value) }

    /**
     * How the start's run ended: the latest try's, and once answered it stays. Not of one let go already, told whole as
     * its run answered: written again here it would be told as a start with nothing but its end.
     */
    fun ended(set: Long, at: Long, how: String) {
        if (entries(all()).none { it.optLong("set") == set }) return
        change(set) {
            if (it.optString("how") != "answered") it.put("ended", at).put("how", how)
        }
    }

    /** Let go of those in [told] that have ended and are still as they were told. */
    fun told(told: JSONArray) {
        val had = entries(told).filter { it.has("how") }.map(JSONObject::toString).toSet()
        keep(entries(all()).filterNot { it.toString() in had })
    }

    private fun change(set: Long, what: (JSONObject) -> Unit) {
        val list = entries(all())
        val entry = list.lastOrNull { it.optLong("set") == set } ?: JSONObject().put("set", set).also(list::add)
        what(entry)
        keep(list.takeLast(KEPT_STARTS))
    }

    private fun entries(array: JSONArray) = MutableList(array.length(), array::getJSONObject)

    private fun keep(list: List<JSONObject>) {
        kept.times = if (list.isEmpty()) null else JSONArray(list).toString()
    }
}
