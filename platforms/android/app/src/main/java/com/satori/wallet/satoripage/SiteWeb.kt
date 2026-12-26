package com.satori.wallet.satoripage

import android.annotation.SuppressLint
import android.content.Context
import android.net.Uri
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.satori.wallet.satoripage.SatoriPageRules.Where
import java.io.ByteArrayInputStream

/** What makes a web view fit for the Satori site: the tab's, and the daily run's hidden one. */
object SiteWeb {
    /** Whether this phone's web view can do what the app's side of the page rests on. */
    val able
        get() = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
            WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

    /** One of the app's own scripts (public/), to be put into the site's page. */
    fun script(context: Context, name: String) = context.assets.open("public/$name").bufferedReader().use { it.readText() }

    /** The site's storage, and no files, no mixed content, no location. */
    @SuppressLint("SetJavaScriptEnabled")
    fun settle(view: WebView) {
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setGeolocationEnabled(false)
        }
    }

    /** [script] run in the site's pages before anything of theirs. */
    @SuppressLint("RequiresFeature") // asked for only where [able]
    fun atStart(view: WebView, script: String): ScriptHandler =
        WebViewCompat.addDocumentStartJavaScript(view, script, setOf(SatoriPageRules.ORIGIN))

    /** An object [name] in the site's pages: [heard] gets what the site's own page, never a frame in it, posts there. */
    @SuppressLint("RequiresFeature") // asked for only where [able]
    fun hear(view: WebView, name: String, heard: (text: String, origin: String, reply: JavaScriptReplyProxy) -> Unit) =
        WebViewCompat.addWebMessageListener(view, name, setOf(SatoriPageRules.ORIGIN)) { _, message, source, isMainFrame, proxy ->
            val origin = source.toString()
            val text = message.data
            if (text != null && SatoriPageRules.reachesWallet(origin, isMainFrame)) heard(text, origin, proxy)
        }
}

/** The site's pages stay in the view and no other page loads in it; a page of the site's that cannot be had is told. */
abstract class SiteClient : WebViewClient() {
    /** A web address that is none of the site's was to be opened. */
    protected open fun elsewhere(address: Uri) {}

    /** The site's own page could not be had. */
    protected abstract fun failed()

    /** The web view's process is gone: the view is done with. */
    protected abstract fun lost()

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val where = SatoriPageRules.opens(request.url.toString(), request.isForMainFrame)
        if (where == Where.IN_BROWSER) elsewhere(request.url)
        return where != Where.IN_VIEW
    }

    // A page posted to (a form) is not asked above: it is refused here.
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
        if (SatoriPageRules.opens(request.url.toString(), request.isForMainFrame) == Where.IN_VIEW) return null
        return WebResourceResponse("text/plain", "utf-8", 403, "Not here", emptyMap(), ByteArrayInputStream(ByteArray(0)))
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) = check(request)

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, answer: WebResourceResponse) = check(request)

    private fun check(request: WebResourceRequest) {
        if (SatoriPageRules.isSitesPage(request.url.toString(), request.isForMainFrame)) failed()
    }

    /** Asks a page that has arrived whether it is an error no request told of; a page that says nothing is not asked of. */
    protected fun whatArrived(view: WebView, told: (error: Boolean) -> Unit) =
        view.evaluateJavascript(SatoriPageRules.IS_ERROR) { error -> if (error != "null") told(error == "true") }

    // Unanswered, a lost renderer ends the whole app.
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        lost()
        return true
    }
}
