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

    /** How the page stands. STOPPED: its process was lost, and no view is made until it is asked for. */
    enum class Load { LOADING, SHOWN, FAILED, STOPPED }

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
    ) {
        val visible get() = tab && !covered && load == Load.SHOWN
        val running get() = tab && front

        /** Whether the window is to be secure for the page. One not seen asks nothing, and its word is kept. */
        val secure get() = secret && visible

        /** Whether the app's bottom bar stands aside: the page said it draws one, and it is a page that is shown. */
        val ownBar get() = bar && load == Load.SHOWN

        /** The page's word: a secret came on its screen, or left it. */
        fun hears(secret: Boolean) = copy(secret = secret, heard = true)

        /** The page's word: a bar of its own is drawn, or is not. */
        fun hearsBar(drawn: Boolean) = copy(bar = drawn, heardBar = true)

        /**
         * A word, of a secret or a bar, goes when a new page takes the screen (COMMITTED), not when a load
         * starts: one that ends with the old page still there shows it as it was. A word heard since the load
         * started is the new page's own, said before the web view told of the page, and stays.
         */
        fun after(event: Event) = copy(
            load = SatoriPageRules.after(load, event),
            secret = secret && (event != Event.COMMITTED || heard),
            heard = heard && event != Event.ASKED && event != Event.STARTED,
            bar = bar && (event != Event.COMMITTED || heardBar),
            heardBar = heardBar && event != Event.ASKED && event != Event.STARTED,
        )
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
