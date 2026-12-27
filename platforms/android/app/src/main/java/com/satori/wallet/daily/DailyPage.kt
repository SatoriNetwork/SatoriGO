package com.satori.wallet.daily

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import com.satori.wallet.satoripage.SatoriPageRules
import com.satori.wallet.satoripage.SiteClient
import com.satori.wallet.satoripage.SiteWeb

/**
 * The day's run while the tab is not on the screen: a web view drawn nowhere, on the site, in the app's one web
 * view profile, so that it finds the site's wallets and keys as the tab left them. It has none of the
 * wallet's scripts and no port of the wallet's: nothing of the phone's wallet answers in it, so the
 * person is asked nothing and the site's wallets stay as they are.
 */
class DailyPage(context: Context, private val daily: Daily) : Page {
    private val main = Handler(Looper.getMainLooper())
    private var web: WebView? = WebView(context)

    init {
        web?.apply {
            SiteWeb.settle(this)
            SiteWeb.hear(this, SatoriPageRules.JOB_PORT) { text, _, _ -> tell { daily.said(text) } }
            SiteWeb.atStart(this, SiteWeb.script(context, SatoriPageRules.DAILY_SCRIPT))
            webViewClient = object : SiteClient() {
                override fun onPageFinished(view: WebView, url: String) = whatArrived(view) { error ->
                    if (error) failed() else view.evaluateJavascript(SatoriPageRules.ask(true), null)
                }

                override fun failed() = tell { daily.failed() }

                override fun lost() = failed()
            }
            loadUrl(SatoriPageRules.START)
        }
    }

    // What the page says is taken in a task of its own, so that nothing closes it from inside one of its
    // callbacks. A page closed has nothing more to say.
    private fun tell(word: () -> Unit) {
        main.post { if (web != null) word() }
    }

    // At once: the tab's view may be about to load the site, and the two are never to stand together.
    override fun close() {
        web?.destroy()
        web = null
    }
}
