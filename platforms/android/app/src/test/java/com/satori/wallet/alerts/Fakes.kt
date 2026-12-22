package com.satori.wallet.alerts

/** What happened, in order, across the fakes. */
class Log {
    val events = mutableListOf<String>()
}

class FakeBox(private val log: Log = Log()) : Box {
    val kept = mutableMapOf<String, String>()
    var full = false

    override fun get(key: String) = kept[key]
    override fun keys(): Set<String> = kept.keys.toSet()
    override fun put(changes: Map<String, String?>): Boolean {
        if (full) return false
        changes.forEach { (key, value) -> if (value == null) kept.remove(key) else kept[key] = value }
        log.events.add("keep " + changes.keys.sorted().joinToString(","))
        return true
    }
}

class FakeNotices(private val log: Log = Log()) : Notices {
    var on = true
    var broken: String? = null
    val posted = mutableListOf<Alert>()

    override fun allowed() = on
    override fun post(alert: Alert) {
        if (alert.id == broken) throw IllegalStateException("cannot post")
        posted.add(alert)
        log.events.add("post " + alert.id)
    }
}

class FakeJobs : Jobs {
    val calls = mutableListOf<String>()
    override fun every() = Unit.also { calls.add("every") }
    override fun now() = Unit.also { calls.add("now") }
    override fun cancel() = Unit.also { calls.add("cancel") }
}
