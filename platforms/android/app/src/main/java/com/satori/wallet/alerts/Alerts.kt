package com.satori.wallet.alerts

import org.json.JSONArray
import org.json.JSONObject

/** Where the alerts keep what they keep: SharedPreferences "alerts" on a phone. */
interface Box {
    fun get(key: String): String?
    fun keys(): Set<String>

    /** Writes [changes] at once, a null removing its key. False if the phone did not keep them. */
    fun put(changes: Map<String, String?>): Boolean
}

/** One notice, in the check's words. [id] is the same for the same payment every time. [to] is where in
 *  the wallet a tap goes, where not to its first page. */
data class Alert(val id: String, val walletId: String, val title: String, val text: String, val to: String? = null)

/** The phone's notices. */
interface Notices {
    /** False when a notice posted now would not be shown. */
    fun allowed(): Boolean
    fun post(alert: Alert)
}

/** Android's jobs that run the check. */
interface Jobs {
    /** The run every quarter hour, left as it is when it is already set. */
    fun every()

    /** One run as soon as there is a network. */
    fun now()

    fun cancel()
}

/** [watched]: how many accounts are kept to look at, null until the open app has said what to watch. */
data class Status(val on: Boolean, val allowed: Boolean, val lastRun: Long?, val answered: Boolean, val watched: Int?)

/**
 * Everything the alerts keep and every change to it. One instance in the app's process:
 * the plugin, the job and the page's bridge are on different threads.
 *
 * What the check is to look at, what it has told and what the open app has shown are the
 * check's own text, kept and handed back unread. A run alone writes an account's state, the
 * open app alone the watch list and what was shown.
 */
class Alerts(
    private val box: Box,
    private val notices: Notices,
    private val jobs: Jobs,
    private val now: () -> Long = System::currentTimeMillis,
) {
    /** The switch. */
    val on: Boolean
        @Synchronized get() = box.get(ON) != null

    /** On: a run now, so that money that comes before the next quarter hour is not taken for money already there. */
    @Synchronized
    fun set(on: Boolean) {
        if (on) {
            keep(mapOf(ON to "1"))
            jobs.every()
            jobs.now()
        } else {
            jobs.cancel()
            keep(box.keys().associateWith { null })
        }
    }

    /**
     * What the open app says to watch: [json] for the check, [keys] its accounts. An account
     * gone loses its state; one not watched before is looked at at once, as on switching on.
     * Off, nothing is kept.
     */
    @Synchronized
    fun watch(json: String, keys: List<String>) {
        if (!on) return
        val before = accounts().orEmpty()
        val gone = box.keys().filter { it.startsWith(STATE) && it.removePrefix(STATE) !in keys } +
            box.keys().filter { it.startsWith(SHOWN) && it.removePrefix(SHOWN) !in keys }
        keep(mapOf(WATCH to json, KEYS to JSONArray(keys).toString()) + gone.associateWith { null })
        if (!before.containsAll(keys)) jobs.now()
    }

    /** The watch list as last kept, for the open app to make the next one from. */
    @Synchronized
    fun watching(): String? = box.get(WATCH)

    /** What the open app has shown the person of one account, for the next run. Off, nothing is kept. */
    @Synchronized
    fun shown(key: String, json: String) {
        if (on) keep(mapOf(SHOWN + key to json))
    }

    /** The app is open: a force stop cancels its jobs, and this is where they are set again. */
    @Synchronized
    fun appStarted() {
        if (on) jobs.every()
    }

    /**
     * What the page is given, `{watch, state, shown}`, or null when there is nothing to run:
     * off, no notice could be shown, or no account to watch (every wallet of a kind that cannot be).
     */
    @Synchronized
    fun input(): String? {
        if (!on || !notices.allowed() || accounts().isNullOrEmpty()) return null
        val watch = box.get(WATCH) ?: return null
        return """{"watch":$watch,"state":${perAccount(STATE)},"shown":${perAccount(SHOWN)}}"""
    }

    /** The accounts of the watch list kept, null while none is. */
    private fun accounts() = box.get(KEYS)?.let { JSONArray(it) }?.let { list -> List(list.length()) { list.getString(it) } }

    /** The texts kept under [prefix], by account key, as one JSON object. */
    private fun perAccount(prefix: String) = box.keys().filter { it.startsWith(prefix) }
        .joinToString(",", "{", "}") { JSONObject.quote(it.removePrefix(prefix)) + ":" + box.get(it) }

    /**
     * One account read: its notices are posted, then its state is kept. Throws with the state
     * as it was where a notice cannot be posted, so that it is told on a later run, and for an
     * account no longer watched (its wallet removed while the run was out): that one is told nothing.
     */
    @Synchronized
    fun report(key: String, alerts: String, state: String) {
        check(on) { "off" }
        check(key in accounts().orEmpty()) { "not watched" }
        check(notices.allowed()) { "notices are off" }
        val list = JSONArray(alerts)
        for (i in 0 until list.length()) notices.post(alert(list.getJSONObject(i)))
        keep(mapOf(STATE + key to state))
    }

    /**
     * A run ended. [answered]: a server answered for at least one account. Where the phone does
     * not keep it nothing is thrown: the switch shows the run before, and this one ends as it should.
     */
    @Synchronized
    fun ran(answered: Boolean) {
        if (on) box.put(mapOf(RAN to now().toString(), ANSWERED to if (answered) "1" else null))
    }

    @Synchronized
    fun status() = Status(on, notices.allowed(), box.get(RAN)?.toLongOrNull(), box.get(ANSWERED) != null, accounts()?.size)

    private fun alert(json: JSONObject) =
        Alert(
            json.getString("id"),
            json.getString("walletId"),
            json.getString("title"),
            json.getString("text"),
            json.optString("to").ifEmpty { null },
        )

    private fun keep(changes: Map<String, String?>) = check(box.put(changes)) { "not kept" }

    private companion object {
        const val ON = "on"
        const val WATCH = "watch"
        const val KEYS = "keys"
        const val STATE = "state:"
        const val SHOWN = "shown:"
        const val RAN = "ran"
        const val ANSWERED = "answered"
    }
}

/** The scheme of a notice's tap: `satori-alert:<wallet id>`, with `#<where>` for a place in it. */
const val TAP_SCHEME = "satori-alert"

/** The wallet a notice was tapped for. None when Android starts the app again from Recents with the old tap. */
fun tappedWallet(scheme: String?, walletId: String?, fromHistory: Boolean): String? =
    walletId?.takeIf { scheme == TAP_SCHEME && !fromHistory }
