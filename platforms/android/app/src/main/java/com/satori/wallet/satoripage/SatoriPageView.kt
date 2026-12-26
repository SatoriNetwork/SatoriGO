package com.satori.wallet.satoripage

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.satori.wallet.satoripage.SatoriPageRules.Bar
import com.satori.wallet.satoripage.SatoriPageRules.Event
import com.satori.wallet.satoripage.SatoriPageRules.Load
import com.satori.wallet.satoripage.SatoriPageRules.Sight
import com.satori.wallet.satoripage.SatoriPageRules.Where
import java.io.ByteArrayInputStream
import kotlin.math.roundToInt

/**
 * The web view of the Satori site, its own: no bridge of the app's in it, no files, no mixed
 * content, nothing shared with the app's page. The wallet is reached by one object the web view
 * itself puts in the site's pages and hears with its own word on who spoke. The scripts that
 * make a wallet of it are the app's own assets (public/). What it decides is SatoriPageRules'.
 */
@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
class SatoriPageView(private val activity: ComponentActivity, private val app: Events) {
    interface Events {
        /** A message of the site's own page, and the web view's word on its origin. */
        fun said(text: String, origin: String)
        /** Whether the window is to be secure for what the page shows. */
        fun secret(shown: Boolean)
        /** How the page stands, and whether a bar of its own is there for the app's to stand aside for. */
        fun stands(load: Load, ownBar: Boolean)
        /** The Wallet button in the page's own bar was pressed. */
        fun walletAsked()
        /** A finger on the page: the app is in use. */
        fun touched()
        /** The page's process is gone: this view is done with. */
        fun lost()
    }

    val view = WebView(activity)
    private var sight = Sight()
    private var reply: JavaScriptReplyProxy? = null
    private var atStart: ScriptHandler? = null
    private var dark: Boolean? = null
    private var choosing: ValueCallback<Array<Uri>>? = null
    private var camera: PermissionRequest? = null
    private val scripts by lazy {
        SCRIPTS.map { name -> activity.assets.open("public/$name").bufferedReader().use { it.readText() } }
    }

    private val files = activity.activityResultRegistry.register(
        "satoriPageFiles", ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        choosing?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data))
        choosing = null
    }

    private val cameraAnswer = activity.activityResultRegistry.register(
        "satoriPageCamera", ActivityResultContracts.RequestPermission(),
    ) { yes ->
        camera?.let { if (yes) it.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) else it.deny() }
        camera = null
    }

    // Back goes back inside the page first; with nowhere left to go, this stands aside and the app's own takes it.
    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() = view.goBack()
    }

    /** Whether this phone's web view can do what the wallet's side rests on. */
    private val able = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) &&
        WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)

    init {
        view.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setGeolocationEnabled(false)
        }
        view.visibility = View.GONE
        view.webViewClient = Client()
        view.webChromeClient = Chrome()
        view.setOnTouchListener { _, e ->
            if (e.actionMasked == MotionEvent.ACTION_DOWN) app.touched()
            false
        }
        activity.onBackPressedDispatcher.addCallback(back)
        if (able) {
            WebViewCompat.addWebMessageListener(view, PORT, setOf(SatoriPageRules.ORIGIN)) { _, message, source, isMainFrame, proxy ->
                val origin = source.toString()
                val text = message.data
                if (text != null && SatoriPageRules.reachesWallet(origin, isMainFrame)) {
                    val secret = SatoriPageRules.secretSaid(text)
                    val bar = SatoriPageRules.barSaid(text)
                    when {
                        secret != null -> see(sight.hears(secret))
                        bar == Bar.WALLET -> app.walletAsked()
                        bar != null -> standing(sight.hearsBar(bar == Bar.ON))
                        else -> {
                            reply = proxy
                            app.said(text, SatoriPageRules.origin(origin))
                        }
                    }
                }
            }
        }
    }

    /** Onto the app's tab, between [top] and [bottom] CSS px from the screen's edges. */
    fun show(top: Double, bottom: Double, dark: Boolean) {
        val density = activity.resources.displayMetrics.density
        view.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply {
            topMargin = (top * density).roundToInt()
            bottomMargin = (bottom * density).roundToInt()
        }
        val first = this.dark == null
        if (able && this.dark != dark) {
            atStart?.remove()
            atStart = WebViewCompat.addDocumentStartJavaScript(view, SatoriPageRules.atStart(dark, scripts), setOf(SatoriPageRules.ORIGIN))
            if (!first) view.evaluateJavascript(SatoriPageRules.themeChange(dark), null)
        }
        this.dark = dark
        see(sight.copy(tab = true, load = if (able) sight.load else Load.FAILED))
        if (first && able) view.loadUrl(SatoriPageRules.START)
        app.stands(sight.load, sight.ownBar)
    }

    fun hide() = see(sight.copy(tab = false))

    fun cover(on: Boolean) = see(sight.copy(covered = on))

    fun front(on: Boolean) = see(sight.copy(front = on))

    /** To the page that asked last: an answer to a page gone since is of an id the new one does not know. */
    @SuppressLint("RequiresFeature") // a proxy exists only where the listener does
    fun send(text: String) {
        reply?.postMessage(text)
    }

    fun reload() {
        if (!able) return
        happened(Event.ASKED)
        view.evaluateJavascript(SatoriPageRules.MARK_ASKED_OVER, null)
        view.loadUrl(SatoriPageRules.START)
    }

    fun destroy() {
        app.secret(false)
        choosing?.onReceiveValue(null)
        files.unregister()
        cameraAnswer.unregister()
        back.remove()
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
    }

    // The view's own pause, never pauseTimers: that would stop the app's page too.
    private fun see(next: Sight) {
        val was = sight
        sight = next
        if (next.secure != was.secure) app.secret(next.secure)
        view.visibility = if (next.visible) View.VISIBLE else View.GONE
        if (next.running != was.running) if (next.running) view.onResume() else view.onPause()
        back.isEnabled = next.visible && view.canGoBack()
    }

    private fun happened(event: Event) {
        val next = sight.after(event)
        if (next != sight) standing(next)
    }

    /** Takes [next] in, and tells the app where that changes how the page stands. */
    private fun standing(next: Sight) {
        val moved = next.load != sight.load || next.ownBar != sight.ownBar
        see(next)
        if (moved) app.stands(next.load, next.ownBar)
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val where = SatoriPageRules.opens(request.url.toString(), request.isForMainFrame)
            if (where == Where.IN_BROWSER) {
                try {
                    activity.startActivity(Intent(Intent.ACTION_VIEW, request.url))
                } catch (e: ActivityNotFoundException) {
                    // No browser on the phone: the address opens nowhere.
                }
            }
            return where != Where.IN_VIEW
        }

        // A page posted to (a form) is not asked above: it is refused here.
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (SatoriPageRules.opens(request.url.toString(), request.isForMainFrame) == Where.IN_VIEW) return null
            return WebResourceResponse("text/plain", "utf-8", 403, "Not here", emptyMap(), ByteArrayInputStream(ByteArray(0)))
        }

        override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) = happened(Event.STARTED)

        // Arrived at whichever comes first: a view not yet on the screen may draw nothing until it is. The
        // first also says the page before is drawn no more, and its word of a secret goes with it.
        override fun onPageCommitVisible(view: WebView, url: String) {
            happened(Event.COMMITTED)
            arrived()
        }

        override fun onPageFinished(view: WebView, url: String) = arrived()

        private fun arrived() {
            if (sight.load != Load.LOADING) return
            view.evaluateJavascript(SatoriPageRules.IS_ERROR) { error ->
                if (error != "null") happened(if (error == "true") Event.FAILED else Event.ARRIVED)
            }
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) = failed(request)

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, answer: WebResourceResponse) =
            failed(request)

        private fun failed(request: WebResourceRequest) {
            if (SatoriPageRules.isSitesPage(request.url.toString(), request.isForMainFrame)) happened(Event.FAILED)
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            back.isEnabled = sight.visible && view.canGoBack()
        }

        // Unanswered, a lost renderer ends the whole app.
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            app.lost()
            return true
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onShowFileChooser(view: WebView, chosen: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            choosing?.onReceiveValue(null)
            choosing = chosen
            return try {
                files.launch(params.createIntent())
                true
            } catch (e: ActivityNotFoundException) {
                choosing = null
                false
            }
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            val asked = SatoriPageRules.grants(request.origin.toString(), request.resources)
            when {
                asked.isEmpty() -> request.deny()
                ContextCompat.checkSelfPermission(activity, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED ->
                    request.grant(asked)
                else -> {
                    camera?.deny()
                    camera = request
                    cameraAnswer.launch(Manifest.permission.CAMERA)
                }
            }
        }
    }

    private companion object {
        /** The object in the site's page (public/satori-page-relay.js). */
        const val PORT = "satoriGoPort"
        val SCRIPTS = listOf("satori-page-relay.js", "inpage-evm.js", "satori-page-setup.js")
    }
}
