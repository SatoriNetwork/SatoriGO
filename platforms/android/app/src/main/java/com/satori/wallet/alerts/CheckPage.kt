package com.satori.wallet.alerts

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * The check's page (alerts.html, src/alertsPage/): a web view drawn nowhere, which loads the
 * app's own files and goes nowhere else. Its bridge is this web view's alone, so the page of
 * the app never sees it.
 */
@SuppressLint("SetJavaScriptEnabled", "JavascriptInterface")
class CheckPage(context: Context, private val run: Run, input: String) : Page {
    private val main = Handler(Looper.getMainLooper())
    private val http = Executors.newFixedThreadPool(HTTP_AT_ONCE)
    private var web: WebView? = WebView(context)

    init {
        web?.apply {
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
                    val url = request.url
                    val answer = served(url.scheme, url.host, url.path, request.isForMainFrame) { context.assets.open(it) }
                        ?: return null
                    val reason = if (answer.status == 200) "OK" else "Not available"
                    return WebResourceResponse(answer.type, "utf-8", answer.status, reason, emptyMap(), answer.body)
                }

                // Unanswered, a lost renderer ends the whole app.
                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                    run.end()
                    return true
                }
            }
            addJavascriptInterface(Bridge(input), "AlertsBridge")
            loadUrl("https://$PAGE_HOST/alerts.html")
        }
    }

    override fun close() {
        web?.destroy()
        web = null
        http.shutdownNow()
    }

    /** `window.AlertsBridge` (src/alertsPage/bridge.ts). Called on the web view's own thread. */
    private inner class Bridge(private val input: String) {
        @JavascriptInterface
        fun input() = input.also { run.spoke() }

        @JavascriptInterface
        fun report(key: String, alerts: String, state: String) =
            run.report(key, alerts, state).also { Log.i(TAG, "account read, kept: $it") }

        @JavascriptInterface
        fun tried(key: String, state: String) = run.tried(key, state)

        @JavascriptInterface
        fun http(id: Int, request: String) {
            http.execute {
                val answer = JSONObject.quote(pageHttp(request))
                main.post { web?.evaluateJavascript("window.__alertsHttp($id, $answer)", null) }
            }
        }

        @JavascriptInterface
        fun done() = run.done()
    }

    private companion object {
        const val HTTP_AT_ONCE = 4
    }
}
