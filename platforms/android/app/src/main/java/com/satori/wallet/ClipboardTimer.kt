package com.satori.wallet

/**
 * Takes back a copy of something secret after a while, as far as Android lets an app: there is no
 * clipboard that expires by itself, so this is a timer in the app, and it cannot run while the app
 * is closed or in the background (Android 10 lets only the app on screen touch the clipboard). A
 * missed deadline is caught the next time the app comes back ([runIfDue]).
 *
 * It only clears what it copied: if the clipboard holds something else by then, the user copied it
 * and keeps it.
 */
class ClipboardTimer(
    private val clipboard: Clipboard,
    private val schedule: (delayMs: Long, run: () -> Unit) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    interface Clipboard {
        fun text(): String?
        fun clear()
    }

    private var copied: String? = null
    private var deadline = 0L

    /** The wallet has just put `text` on the clipboard; clear it after `seconds` (0: keep it). */
    fun copied(text: String, seconds: Double) {
        copied = if (seconds > 0) text else null
        if (seconds <= 0) return
        deadline = now() + (seconds * 1000).toLong()
        schedule((seconds * 1000).toLong()) { runIfDue() }
    }

    fun runIfDue() {
        val mine = copied ?: return
        if (now() < deadline) return
        copied = null
        if (clipboard.text() == mine) clipboard.clear()
    }

    /** The page asks for the clipboard to be blanked now (the user left a screen that showed a secret). */
    fun clearNow() {
        copied = null
        clipboard.clear()
    }
}
