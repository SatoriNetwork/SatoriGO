package com.satori.wallet.satorinative

import android.view.MotionEvent
import com.satori.wallet.satoripage.SatoriPageRules
import com.satori.wallet.satoripage.SatoriPageRules.Event
import com.satori.wallet.satoripage.SatoriPageRules.Load

/**
 * The native Satori section's rules, apart from React Native's classes so they are tested as they are:
 * when it is seen, what that asks of the window, whose Back is, and what counts for the idle lock. It
 * stands over the whole of the app's page, the bottom bar with it: its own bar is the one shown.
 */
object SatoriSectionRules {
    /**
     * [tab]: the app is on its tab (not on another, and not at its lock screen); [load]: how its first
     * screen stands (ARRIVED once drawn, ASKED when started anew); [secret]: it says a secret is on it;
     * [covered]: the wallet asks the person something over it.
     */
    data class Sight(
        val tab: Boolean = false,
        val load: Load = Load.LOADING,
        val secret: Boolean = false,
        val covered: Boolean = false,
    ) {
        val visible get() = tab && !covered && load == Load.SHOWN

        /** Whether the window is to be secure for it. One not seen asks nothing, and its word is kept. */
        val secure get() = secret && visible

        fun after(event: Event) =
            copy(load = SatoriPageRules.after(load, event), secret = secret && event != Event.ASKED)
    }

    /** Whether the section comes into sight from [was] to [now]: it is told so, and looks at its accounts again. */
    fun comesIntoSight(was: Sight, now: Sight) = now.visible && !was.visible

    /** Whether a motion on the section is the app in use, for the idle lock: as the app's page counts them. */
    fun isTouch(action: Int) = action == MotionEvent.ACTION_DOWN

    /**
     * Android's Back. The section has it while seen, and closes what is open in it; with nothing open it
     * hands it on, to what has it behind: the app's own, which leaves the tab. [enable] turns the
     * section's on and off, [app] presses the app's Back.
     */
    class Back(private val enable: (Boolean) -> Unit, private val app: () -> Unit) {
        private var wanted = false

        fun stands(sight: Sight) {
            wanted = sight.visible
            enable(wanted)
        }

        /** The section's word, which comes a moment after the press: nothing to close. */
        fun unwanted() {
            if (!wanted) return
            enable(false) // or the press would come to the section again
            app()
            enable(wanted)
        }
    }
}
