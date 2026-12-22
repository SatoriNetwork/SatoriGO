package com.satori.wallet

/**
 * Takes back a copy of something secret after a while, as far as Android lets an app: no clipboard
 * expires by itself, so this is a timer in the app. It runs behind another app too, while Android
 * keeps the app running; one that was held back (the phone asleep, the app frozen) runs late, when
 * the app runs again. A copy whose app was killed before its time is not taken back by us.
 *
 * Android 10 shows the clipboard only to the app in front, and lets any app write it. So when the
 * time is up and nothing can be read, it is cleared all the same: whatever was copied elsewhere
 * since goes with it, as with a password manager. A text it can read that is not the one it copied
 * is the user's, and kept.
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
    private var turn = 0

    /** The wallet has just put `text` on the clipboard; clear it after `seconds` (0: keep it). */
    fun copied(text: String, seconds: Double) {
        copied = if (seconds > 0) text else null
        if (seconds <= 0) return
        deadline = now() + (seconds * 1000).toLong()
        val mine = ++turn
        // Its delay is this run's proof that the time is up: a clock set back, or a millisecond
        // behind, would say not yet, and nothing would ask again.
        schedule((seconds * 1000).toLong()) { if (mine == turn) takeBack() }
    }

    /** For a timer that was held back: takes the copy back if its time is up. */
    fun runIfDue() {
        if (now() >= deadline) takeBack()
    }

    private fun takeBack() {
        val mine = copied ?: return
        copied = null
        val held = clipboard.text()
        if (held == null || held == mine) clipboard.clear()
    }

    /**
     * The page asks for its copy to be taken back now (the user left a screen that showed a secret).
     * The page does not hear when the timer has done that, so it asks all the same: by the same rule
     * as the timer, what was copied since is kept.
     */
    fun clearNow() = takeBack()
}
