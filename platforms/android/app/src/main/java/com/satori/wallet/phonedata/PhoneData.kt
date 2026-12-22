package com.satori.wallet.phonedata

import com.satori.wallet.BlobFiles
import com.satori.wallet.VaultCrypto
import org.json.JSONObject
import java.io.File
import java.security.SecureRandom

/** What the phone can do right now, as far as sending a location goes. */
data class Abilities(
    val locationService: Boolean,
    val preciseLocation: Boolean,
    val locationOn: Boolean,
    /** Location "all the time". */
    val allTheTime: Boolean,
)

/** What the app says about the phone data. [problem] is null when nothing is wrong. */
data class Status(
    val paired: Boolean,
    val host: String?,
    val on: Boolean,
    /** Unix milliseconds. */
    val lastSent: Long?,
    val waiting: Int,
    val problem: String?,
    val locationService: Boolean,
)

/** What the standing notice says while the service runs. */
enum class Notice { ON, SCAN_AGAIN, LOCATION_OFF }

/** The point at the head of the queue, with where it goes. */
class Outgoing(val id: Long, val neuron: Neuron, val device: String, val body: String)

/** What to do after the server's answer: send the next, stop, or wait and try again. */
enum class Next { GO_ON, STOP, WAIT }

/**
 * Everything the phone data keeps, in one folder of the app's private storage: the neuron's code
 * (sealed), the switch, and the points waiting. One instance in the app's process, for the service,
 * the bridge and the sending, which are on different threads.
 */
class PhoneData(folder: File, private val crypto: VaultCrypto, private val model: String) {
    private val files = BlobFiles(folder)
    private val queue = PointQueue(File(folder, "waiting"))
    private var held: Neuron? = null

    /** The switch. */
    var on: Boolean
        @Synchronized get() = files.has(ON)
        @Synchronized set(value) = flag(ON, value)

    /** Null when not paired, or when the code kept can no longer be opened. */
    @Synchronized
    fun neuron(): Neuron? {
        held?.let { return it }
        return try {
            val sealed = files.read(CODE) ?: return null
            val json = JSONObject(String(crypto.open(CODE, sealed), Charsets.UTF_8))
            Neuron(json.getString("url"), json.getString("username"), json.getString("password"))
                .also { held = it }
        } catch (e: Exception) {
            null
        }
    }

    /**
     * Takes the text of a neuron's code. Points waiting for another key are deleted, those for the
     * same key stay and go out with the new code. Nothing is deleted before the new code is kept.
     */
    @Synchronized
    fun pair(text: String) {
        val neuron = readPairing(text)
        val before = neuron()?.username
        val json = JSONObject().put("url", neuron.url).put("username", neuron.username).put("password", neuron.password)
        files.write(CODE, crypto.seal(CODE, json.toString().toByteArray(Charsets.UTF_8)))
        held = neuron
        if (neuron.username != before) files.remove(LAST_SENT)
        queue.keepOnly(neuron.username)
        files.remove(REFUSED)
        files.remove(UNDELIVERED)
    }

    /**
     * Turns the switch off, then deletes every point waiting and the code. The code goes last: where
     * this throws, it is still kept, and the screen still offers to forget it.
     */
    @Synchronized
    fun forget() {
        files.remove(ON)
        queue.keepOnly(null)
        listOf(LAST_SENT, REFUSED, UNDELIVERED, NOT_STARTED, CODE).forEach(files::remove)
        held = null
    }

    /** `<model>-<4 hex>`, the hex made once for this install. */
    @get:Synchronized
    val device: String
        get() {
            val id = text(INSTALL) ?: ByteArray(8).also(SecureRandom()::nextBytes)
                .joinToString("") { "%02x".format(it) }
                .also { files.write(INSTALL, it.toByteArray()) }
            return deviceName(model, id)
        }

    /** A point for the neuron paired now, written to disk. Nothing with the switch off. */
    @Synchronized
    fun take(fix: Fix, phone: PhoneNow, now: Long) {
        val neuron = neuron() ?: return
        if (on) queue.add(neuron.username, message(fix, phone, device.takeLast(2), now))
    }

    /** The oldest point to send; null with nothing to send, the switch off or the code refused. */
    @Synchronized
    fun next(): Outgoing? {
        if (!on || refused) return null
        val neuron = neuron() ?: return null
        while (true) {
            val entry = queue.oldest() ?: return null
            if (entry.to == neuron.username) return Outgoing(entry.id, neuron, device, entry.body)
            queue.remove(entry.id) // taken for another neuron
        }
    }

    /**
     * The server's answer to [sent], null for none. A point leaves the disk only here: when it was
     * taken (200), or when that body never will be (400, 413). Anything else keeps it. A 403 too:
     * it is Ingest's one stream too many, and also what a proxy or a block in front of it says.
     */
    @Synchronized
    fun answered(sent: Outgoing, status: Int?, now: Long): Next {
        // Another neuron was paired, or this one forgotten, while the point was on its way: the point
        // went with it, and the answer says nothing about what there is now.
        if (neuron()?.username != sent.neuron.username) return Next.GO_ON
        return when (status) {
            200 -> {
                queue.remove(sent.id)
                files.write(LAST_SENT, now.toString().toByteArray())
                files.remove(UNDELIVERED)
                Next.GO_ON
            }
            400, 413 -> {
                queue.remove(sent.id)
                Next.GO_ON
            }
            // Of a code since replaced, a refusal says nothing about the new one.
            401 -> if (neuron()?.password != sent.neuron.password) Next.GO_ON else Next.STOP.also { flag(REFUSED, true) }
            else -> {
                val why = when (status) {
                    null -> NO_NETWORK
                    403 -> SERVER_REFUSED
                    else -> SERVER_BUSY
                }
                files.write(UNDELIVERED, why.toByteArray())
                Next.WAIT
            }
        }
    }

    /** The neuron's code was refused: it must be scanned again. */
    private val refused get() = files.has(REFUSED)

    /**
     * Whether the location may be sent now. Every way into the service asks this: the app's own
     * start, and Android's, which starts it again after a kill (as for a permission taken back)
     * and would give it an approximate location where the precise one is gone.
     *
     * @param outOfSight the app is not on screen, where Android gives no location without
     *   "all the time": that is noted, for [status]
     */
    @Synchronized
    fun mayRun(can: Abilities, outOfSight: Boolean): Boolean {
        if (!on || neuron() == null || !can.locationService || !can.preciseLocation) return false
        if (!outOfSight || can.allTheTime) return true
        started(false)
        return false
    }

    /**
     * Android refused to run the service, or it ran again. Only a note for [status], made where
     * nobody catches: a disk that will not take it loses the note.
     */
    @Synchronized
    fun started(ok: Boolean) {
        runCatching { flag(NOT_STARTED, !ok) }
    }

    /** The notice's words, from the same [status] the screen reads: it says no more than the screen. */
    @Synchronized
    fun notice(can: Abilities): Notice = when (status(can).problem) {
        SCAN_AGAIN -> Notice.SCAN_AGAIN
        LOCATION_OFF -> Notice.LOCATION_OFF
        else -> Notice.ON
    }

    @Synchronized
    fun status(can: Abilities): Status {
        val neuron = neuron()
        val problem = when {
            // A code that is there and will not open is as good as refused.
            neuron == null -> if (files.has(CODE)) SCAN_AGAIN else null
            refused -> SCAN_AGAIN
            !on -> null
            !can.locationService -> NO_LOCATION_SERVICE
            !can.preciseLocation -> NO_PERMISSION
            !can.locationOn -> LOCATION_OFF
            files.has(NOT_STARTED) -> NOT_STARTED_PROBLEM
            else -> text(UNDELIVERED)
        }
        return Status(
            paired = neuron != null,
            host = neuron?.host,
            on = on,
            lastSent = text(LAST_SENT)?.toLongOrNull(),
            waiting = queue.size,
            problem = problem,
            locationService = can.locationService,
        )
    }

    private fun text(name: String): String? = files.read(name)?.toString(Charsets.UTF_8)

    private fun flag(name: String, set: Boolean) = if (set) files.write(name, ByteArray(0)) else files.remove(name)

    companion object {
        // The values of [Status.problem] (src/platform/types.ts).
        const val SCAN_AGAIN = "scan-again"
        const val NO_LOCATION_SERVICE = "no-location-service"
        const val NO_PERMISSION = "no-permission"
        const val LOCATION_OFF = "location-off"
        const val NOT_STARTED_PROBLEM = "not-started"
        const val NO_NETWORK = "no-network"
        const val SERVER_BUSY = "server-busy"
        const val SERVER_REFUSED = "server-refused"

        private const val ON = "on"
        private const val CODE = "code"
        private const val INSTALL = "install"
        private const val LAST_SENT = "last-sent"
        private const val REFUSED = "refused"
        private const val UNDELIVERED = "undelivered"
        private const val NOT_STARTED = "not-started"
    }
}
