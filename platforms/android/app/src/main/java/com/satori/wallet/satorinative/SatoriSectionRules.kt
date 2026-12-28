package com.satori.wallet.satorinative

import android.view.MotionEvent

/**
 * The Satori section's rules, apart from React Native's classes so they are tested as they are: how it
 * stands, when it is seen, whose Back is, what counts for the idle lock, and what waits for the app's page.
 */
object SatoriSectionRules {
    /** How the section stands. STOPPED: React Native ended on a crash, and no view is made until it is asked for. */
    enum class Load { LOADING, SHOWN, STOPPED }

    /** What happens to its view: started anew, and its first screen drawn. */
    enum class Event { ASKED, ARRIVED }

    fun after(load: Load, event: Event) = when (event) {
        Event.ASKED -> Load.LOADING
        Event.ARRIVED -> if (load == Load.LOADING) Load.SHOWN else load
    }

    /**
     * [tab]: the app is on its tab (not on another, and not at its lock screen); [load]: how its first
     * screen stands (ARRIVED once drawn, ASKED when started anew); [covered]: the wallet asks the person
     * something over it.
     */
    data class Sight(
        val tab: Boolean = false,
        val load: Load = Load.LOADING,
        val covered: Boolean = false,
    ) {
        val visible get() = tab && !covered && load == Load.SHOWN

        fun after(event: Event) = copy(load = after(load, event))
    }

    /** Whether the section comes into sight from [was] to [now]: it is told so, and looks at its accounts again. */
    fun comesIntoSight(was: Sight, now: Sight) = now.visible && !was.visible

    /**
     * Whether the section goes out of sight from [was] to [now], by whatever hides it: its keyboard goes down then,
     * and its box loses the cursor, or what is typed would show over what covers it. Only from in sight: a keyboard
     * up while it is out of sight is the wallet's.
     */
    fun goesOutOfSight(was: Sight, now: Sight) = was.visible && !now.visible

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

    /**
     * Whether what is asked over the tab has no view to wait out: [on], and no view of the tab's is [seen]. An
     * uncovering waits for its draw whatever the view.
     */
    fun coversAtOnce(on: Boolean, seen: Boolean) = on && !seen

    /**
     * What is asked of the view and waits for the app's page to draw what it changed, only the last asking
     * counting. Android says that the draw after its word shows the change, not that the word comes (to an app
     * left, or with the screen off), so it is not waited for past [LATEST_MS]: the view left over the wallet, or
     * over what the person is asked, would have no way out.
     */
    class Asked(private val atDraw: (Runnable) -> Unit, private val later: (Long, Runnable) -> Unit) {
        private var last = 0

        /** [then], once: at the draw or at the bound, unless something else is asked first. With [now] there is
         *  nothing to wait for: it is done at once, and what waited is dropped. */
        fun once(now: Boolean = false, then: () -> Unit) {
            val mine = ++last
            val done = Runnable {
                if (mine == last) {
                    last++
                    then()
                }
            }
            if (now) return done.run()
            atDraw(done)
            later(LATEST_MS, done)
        }

        /** Something else was asked and done at once: what waits is dropped. */
        fun drop() {
            last++
        }

        companion object {
            const val LATEST_MS = 1000L
        }
    }

    /**
     * The one request of the section's that the wallet's page has (src/shell/walletProvider.js asks, the page answers):
     * one at a time, under a number never used again, and let go at every ending: answered, or what asked it or would
     * answer it is gone.
     */
    class Requests {
        interface Asker {
            fun yes(result: String)
            fun no(code: Int, message: String)
        }

        /** The wallet's page, as the section's plugin reaches it. */
        interface Page {
            /** Whether anything there hears [request]. */
            fun listening(): Boolean
            fun request(id: Int, account: String, method: String, params: String)
            fun dropped(id: Int)
        }

        private class Held(val account: String, val asker: Asker, val page: Page)

        private var number = 0
        private var held: Held? = null

        @Synchronized
        fun ask(page: Page, account: String, method: String, params: String, asker: Asker) {
            if (held != null) return asker.no(-32002, "Another request is waiting in your wallet.")
            if (!page.listening()) return asker.no(4900, "Your wallet could not be asked. Try again.")
            held = Held(account, asker, page)
            page.request(++number, account, method, params)
        }

        /** The page's answer to request [id]: [result], or the error. Any other number goes nowhere. */
        @Synchronized
        fun answer(id: Int, result: String?, code: Int, message: String) {
            val asker = held?.takeIf { id == number }?.asker ?: return
            held = null
            if (result != null) asker.yes(result) else asker.no(code, message)
        }

        /** Whoever waits is let go, both ends told. Whether something was sent meanwhile is not known here. */
        @Synchronized
        fun drop() {
            val gone = held ?: return
            held = null
            gone.asker.no(4900, "Your wallet's answer was lost. Check its activity before you try again.")
            gone.page.dropped(number)
        }

        /** Satori is off for [address]: a request of that account's is let go. */
        @Synchronized
        fun removed(address: String) {
            if (held?.account.equals(address, ignoreCase = true)) drop()
        }

        companion object {
            /** The process's: a view or a page made anew must not use a number again. */
            val shared = Requests()
        }
    }

    /**
     * What is asked over the tab, as the app's page last asked of `cover`. That page asks only as this
     * changes, so it is kept here, apart from any view, and a view made anew starts so.
     */
    class Cover(atDraw: (Runnable) -> Unit, later: (Long, Runnable) -> Unit) {
        private val asked = Asked(atDraw, later)
        var on = false
            private set

        /** [on] is asked: [then] when [Asked] does it, [seen] being whether a view of the tab's is on the screen. */
        fun ask(on: Boolean, seen: Boolean, then: () -> Unit) {
            this.on = on
            asked.once(coversAtOnce(on, seen), then)
        }
    }
}
