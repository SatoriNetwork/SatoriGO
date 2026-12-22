package com.satori.wallet.phonedata

/**
 * Whether Android would still show its prompt for a permission that is not allowed. Capacitor's
 * `denied` does not say: it writes that also for a prompt only closed (Back, Home), after which
 * Android asks again. Told to the page through here, `denied` means Android will not ask.
 *
 * Android gives up after the second "Don't allow", so one seen and then `denied` is the end.
 */
class Refusals(private val kept: Kept) {
    /** Names that outlive the app. */
    interface Kept {
        fun has(name: String): Boolean
        fun set(name: String, refused: Boolean)
    }

    /** Capacitor's state of a permission, as the page is to hear it. */
    fun told(permission: String, state: String): String {
        when (state) {
            "granted" -> kept.set(permission, false)
            "prompt-with-rationale" -> kept.set(permission, true)
            "denied" -> if (!kept.has(permission)) return "prompt"
        }
        return state
    }

    /** A request has been answered, [millis] after it was made. Answered faster than a person could,
     *  nothing was shown: what a phone says that was refused before this was written down. */
    fun answered(permission: String, state: String, millis: Long) {
        if (state == "denied" && millis < NO_PROMPT_MS) kept.set(permission, true)
    }

    private companion object {
        const val NO_PROMPT_MS = 1000L
    }
}
