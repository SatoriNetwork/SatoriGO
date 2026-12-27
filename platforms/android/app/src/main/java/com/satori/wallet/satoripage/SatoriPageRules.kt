package com.satori.wallet.satoripage

import android.webkit.PermissionRequest

/**
 * The Satori view's rules, kept apart from the web view so they are tested as they are. Who
 * reaches the wallet and where an address opens read only what the web view itself
 * says (the origin of the frame that spoke, the address it is about to load), never anything a
 * page wrote into a message.
 */
object SatoriPageRules {
    /** The one site the view shows, and the only origin the wallet answers. */
    const val ORIGIN = "https://app.satorinet.io"

    /** Where the view starts. */
    const val START = "$ORIGIN/"

    enum class Where { IN_VIEW, IN_BROWSER, NOWHERE }

    /**
     * Whether a message reaches the wallet: only the site's own page, never a frame inside it.
     * [sourceOrigin] is an origin as the web view writes one, with or without its root.
     */
    fun reachesWallet(sourceOrigin: String, isMainFrame: Boolean) =
        isMainFrame && (sourceOrigin == ORIGIN || sourceOrigin == START)

    /**
     * What the site's page says besides what it asks of the wallet (the site's src/ui/secretshown.js):
     * that a secret came on its screen, or left it. Null: [text] is not that.
     */
    fun secretSaid(text: String): Boolean? = when (text) {
        "secret:on" -> true
        "secret:off" -> false
        else -> null
    }

    /** What the site's page says of a bar of its own. */
    enum class Bar { ON, OFF, WALLET }

    /**
     * Also said by the site's page (its src/ui/appbar.js): that its own bar is drawn, or is not, or that the
     * Wallet button in it was pressed. Null: [text] is not that.
     */
    fun barSaid(text: String): Bar? = when (text) {
        "bar:on" -> Bar.ON
        "bar:off" -> Bar.OFF
        "bar:wallet" -> Bar.WALLET
        else -> null
    }

    /**
     * The daily run's script (public/), put into every page of the site the app has; the port it answers
     * on; and the call that asks it, for the day's run or only for when the next would start.
     */
    const val DAILY_SCRIPT = "satori-page-daily.js"
    const val JOB_PORT = "satoriGoJobPort"
    fun ask(run: Boolean) = "window.satoriGoAsk?.($run)"

    /**
     * The daily run's questions to a page that may not be there. One that is there is asked at once. A run
     * waits for a page on its way, and one that failed is asked for [again], as the person's Try again does;
     * what stands is asked only of a page there is.
     */
    class Questions(private val ask: (run: Boolean) -> Unit, private val again: () -> Unit, private val failed: () -> Unit) {
        private var owed = false

        fun put(run: Boolean, load: Load) {
            if (load == Load.SHOWN) return ask(run)
            if (!run) return
            owed = true
            if (load == Load.FAILED) again()
        }

        /** How the page stands now. */
        fun stands(load: Load) {
            if (!owed || load == Load.LOADING) return
            owed = false
            if (load == Load.SHOWN) ask(true) else failed()
        }
    }

    /** The site as the wallet knows it: the origin as a browser writes one, with no root. */
    fun origin(sourceOrigin: String) = sourceOrigin.removeSuffix("/")

    /** Of what a page asks of the phone, what is given: the camera, to the site alone. */
    fun grants(origin: String, resources: Array<String>): Array<String> =
        if (origin(origin) != ORIGIN) emptyArray()
        else resources.filter { it == PermissionRequest.RESOURCE_VIDEO_CAPTURE }.toTypedArray()

    private fun theme(dark: Boolean) = if (dark) "dark" else "light"

    /**
     * What is put into the site's page as it starts: the app's light or dark; that the app takes its own
     * bottom bar out while the site draws one, so the site puts its way back to the wallet in it and says
     * when it is drawn ([barSaid]); then [scripts] in their order, each on lines of its own. In the main
     * frame alone: a frame inside, even the site's own, would get a wallet whose requests nothing answers.
     */
    fun atStart(dark: Boolean, scripts: List<String>) =
        "if (window === window.top) {\nwindow.satoriAppTheme = '${theme(dark)}';\nwindow.satoriAppBar = true;\n" +
            "${scripts.joinToString("\n")}\n}"

    /** The app's light or dark changed under a page already there. */
    fun themeChange(dark: Boolean) = theme(dark).let {
        "window.satoriAppTheme = '$it'; try { localStorage.setItem('satori-theme', '$it') } catch (e) {} " +
            "document.documentElement.dataset.theme = '$it'"
    }

    /**
     * How the page stands. STOPPED: its process was lost, and no view is made until it is asked for. CLOSED:
     * its view was closed for a run made out of sight, and the next show makes another.
     */
    enum class Load { LOADING, SHOWN, FAILED, STOPPED, CLOSED }

    /** What happens to the page: asked for again, then the web view's own telling of it. */
    enum class Event { ASKED, STARTED, COMMITTED, ARRIVED, FAILED }

    /**
     * A page that failed stays failed until it is asked for again: the web view tells of an HTTP
     * error before it tells of the page's start, and goes on to draw the error as a page.
     */
    fun after(load: Load, event: Event) = when (event) {
        Event.ASKED -> Load.LOADING
        Event.STARTED -> if (load == Load.FAILED) load else Load.LOADING
        Event.COMMITTED -> load
        Event.ARRIVED -> if (load == Load.LOADING) Load.SHOWN else load
        Event.FAILED -> Load.FAILED
    }

    /** Whether a request that failed was for the site's own page: not a picture or a call, and not a frame. */
    fun isSitesPage(url: String, isMainFrame: Boolean) = isMainFrame && url.startsWith(START)

    /**
     * Asked of a page as it arrives: whether it is an error. The site's service worker hands on the
     * server's 4xx and 5xx as they are, and of those the web view says nothing. Null: the document up
     * was there when the page was last asked for, and says nothing of it.
     */
    const val IS_ERROR = "document.satoriAskedOver ? null : location.protocol === 'chrome-error:' || " +
        "performance.getEntriesByType('navigation')[0]?.responseStatus >= 400"

    /**
     * Marks the document that is up, before the page is asked for again. A load still on its way is
     * cancelled then, and the web view tells of its end as of an arrival with that document still up:
     * an error page, the site's page from before, or the view's own empty one.
     */
    const val MARK_ASKED_OVER = "document.satoriAskedOver = true"

    /**
     * Whether the page is on the screen and whether it goes on. [tab]: the app is on its tab;
     * [front]: the app is the one in use; [covered]: the wallet asks the person something over it;
     * [secret]: the page last said a secret is on its screen; [heard]: it has said so, or that none is, since
     * the last load started. [bar] and [heardBar]: the same of a bar of its own.
     */
    data class Sight(
        val tab: Boolean = false,
        val front: Boolean = true,
        val covered: Boolean = false,
        val load: Load = Load.LOADING,
        val secret: Boolean = false,
        val heard: Boolean = false,
        val bar: Boolean = false,
        val heardBar: Boolean = false,
        /** The page's bar is in what the view draws next: the web view has said so since the page's word of it. */
        val drawn: Boolean = false,
        /** Goes on at each word of a bar and each new load: a drawing asked for before then says nothing now. */
        val turn: Int = 0,
    ) {
        val visible get() = tab && !covered && load == Load.SHOWN
        val running get() = tab && front

        /** Whether the window is to be secure for the page. One not seen asks nothing, and its word is kept. */
        val secure get() = secret && visible

        /** Whether the page's own bar stands for the app's: it is drawn, and of a page that is shown. */
        val ownBar get() = drawn && load == Load.SHOWN

        /**
         * Whether the view waits to hear that the page's bar is drawn: the page says it when the bar is laid
         * out, before it is on the screen. Asked only of a view that is seen, which alone can be counted on to draw.
         */
        val awaitsBar get() = bar && !drawn && visible && front

        /** Whether that is to be asked now, coming from [was]: once for each word, and again when seen again. */
        fun asksAnew(was: Sight) = awaitsBar && (!was.awaitsBar || turn != was.turn)

        /**
         * The web view's answer to what was asked at [at]: its next drawing has the bar. Not taken for a view
         * hidden since, which is asked again when seen.
         */
        fun draws(at: Int) = if (at == turn && awaitsBar) copy(drawn = true) else this

        /**
         * How far above the screen's lower edge the view ends, in CSS px: [overBar], on top of the app's bottom
         * bar, or, where the page's own bar stands for it, [edge], the phone's own room, covering the app's.
         */
        fun floor(overBar: Double, edge: Double) = if (ownBar) edge else overBar

        /** Whether the view is seen over the whole of the app's page, its bar with it. */
        val coversAll get() = visible && ownBar

        /** The page's word: a secret came on its screen, or left it. */
        fun hears(secret: Boolean) = copy(secret = secret, heard = true)

        /**
         * The page's word: a bar of its own is there, or is not. Gone, it is gone at once. Come, it has still to
         * be drawn, unless it is the same page saying again what was drawn.
         */
        fun hearsBar(there: Boolean) =
            copy(bar = there, heardBar = true, drawn = there && heardBar && drawn, turn = turn + 1)

        /**
         * A word, of a secret or a bar, goes when a new page takes the screen (COMMITTED), not when a load
         * starts: one that ends with the old page still there shows it as it was. A word heard since the load
         * started is the new page's own, said before the web view told of the page, and stays.
         */
        fun after(event: Event): Sight {
            val anew = event == Event.ASKED || event == Event.STARTED
            val kept = bar && (event != Event.COMMITTED || heardBar)
            return copy(
                load = SatoriPageRules.after(load, event),
                secret = secret && (event != Event.COMMITTED || heard),
                heard = heard && !anew,
                bar = kept,
                heardBar = heardBar && !anew,
                drawn = drawn && kept,
                turn = if (anew) turn + 1 else turn,
            )
        }
    }

    /**
     * How far the web view runs on under its holder's lower edge, in px, where it is hidden: from [floor], the
     * holder's end, to [edge], the phone's own room. So its size stays through a change of bars, and the page has
     * nothing to lay out again. None under the keys: a box typed in would be brought into view behind the app's
     * bar, which stands above them.
     */
    fun under(floor: Int, edge: Int, keys: Boolean) = if (keys) 0 else (floor - edge).coerceAtLeast(0)

    /** Keeps that much room, in CSS px, at the page's foot: its last lines are not left under the app's bar. */
    fun room(px: Double) =
        "document.documentElement&&(document.documentElement.style.paddingBottom='${if (px > 0) "${px}px" else ""}')"

    /**
     * Whether what is asked over the tab has no view to wait out: [on], and [view], where one is made, is not on
     * the screen. An uncovering waits for its draw whatever the view.
     */
    fun coversAtOnce(on: Boolean, view: Sight?) = on && view?.visible != true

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
     * What is asked over the tab, as the app's page last asked of `cover`. That page asks only as this
     * changes, so it is kept here, apart from any view, and a view made anew starts so.
     */
    class Cover(atDraw: (Runnable) -> Unit, later: (Long, Runnable) -> Unit) {
        private val asked = Asked(atDraw, later)
        private var on = false

        /** [on] is asked: [then] when [Asked] does it, [view] being how the view up stands, where one is. */
        fun ask(on: Boolean, view: Sight?, then: () -> Unit) {
            this.on = on
            asked.once(coversAtOnce(on, view), then)
        }

        /** How a view stands as it is made. [front]: the app is the one in use. */
        fun made(front: Boolean) = Sight(front = front, covered = on)
    }

    /**
     * Where [url] opens, as the web view writes it (whole, lower case scheme and host). The
     * site stays in the view; any other web address opens in the phone's browser; what is no
     * web address (a file, an intent, a script) opens nowhere. A frame inside the page is the
     * page's own content and loads where it is: it never reaches the wallet.
     */
    fun opens(url: String, isMainFrame: Boolean) = when {
        !isMainFrame || url.startsWith(START) -> Where.IN_VIEW
        url.startsWith("https://") || url.startsWith("http://") -> Where.IN_BROWSER
        else -> Where.NOWHERE
    }
}
