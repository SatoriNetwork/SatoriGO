package com.satori.wallet.satoripage

/**
 * The Satori view's two rules, kept apart from the web view so they are tested as they are:
 * who reaches the wallet, and where an address opens. Both read only what the web view itself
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
