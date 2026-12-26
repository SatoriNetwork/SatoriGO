package com.satori.wallet.daily

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.webkit.WebView
import com.satori.wallet.satoripage.SatoriPageRules
import com.satori.wallet.satoripage.SiteClient
import com.satori.wallet.satoripage.SiteWeb

/**
 * The day's run while the tab has no view: a web view drawn nowhere, on the site, in the app's one web
 * view profile, so that it finds the site's wallets and keys as the tab left them. It has none of the
 * wallet's scripts and no port of the wallet's: nothing of the phone's wallet answers in it, so the
 * person is asked nothing and the site's wallets stay as they are.
 */
class DailyPage(context: Context, private val daily: Daily) : Page {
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

    /** A page closed has nothing more to say. */
    private fun tell(word: () -> Unit) {
        if (web != null) word()
    }

    // Closed from within its own callbacks too: taken down in a task of its own.
    override fun close() {
        val view = web ?: return
        web = null
        Handler(Looper.getMainLooper()).post { view.destroy() }
    }
}
