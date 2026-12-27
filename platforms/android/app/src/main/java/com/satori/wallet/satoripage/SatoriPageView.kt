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
import android.view.ViewOutlineProvider
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ScriptHandler
import androidx.webkit.WebViewCompat
import com.satori.wallet.daily.Daily
import com.satori.wallet.daily.Tab
import com.satori.wallet.satoripage.SatoriPageRules.Bar
import com.satori.wallet.satoripage.SatoriPageRules.Event
import com.satori.wallet.satoripage.SatoriPageRules.Load
import com.satori.wallet.satoripage.SatoriPageRules.Sight
import kotlin.math.roundToInt

/**
 * The web view of the Satori site, its own: no bridge of the app's in it, no files, no mixed
 * content (SiteWeb), nothing shared with the app's page. The wallet is reached by one object the web view
 * itself puts in the site's pages and hears with its own word on who spoke. The scripts that
 * make a wallet of it are the app's own assets (public/). What it decides is SatoriPageRules'.
 * A run of the site's daily run ([daily]) that starts while this is on the screen is asked of its page;
 * one that starts otherwise closes it.
 */
@SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
class SatoriPageView(
    private val activity: ComponentActivity,
    private val app: Events,
    private val daily: Daily,
    made: (front: Boolean) -> Sight,
) : Tab {
    interface Events {
        /** A message of the site's own page, and the web view's word on its origin. */
        fun said(text: String, origin: String)
        /** Whether the window is to be secure for what the page shows. */
        fun secret(shown: Boolean)
        /** How the page stands. */
        fun stands(load: Load)
        /** Whether the view stands over the whole of the app's page. */
        fun covers(whole: Boolean)
        /** The Wallet button in the page's own bar was pressed. */
        fun walletAsked()
        /** A finger on the page: the app is in use. */
        fun touched()
        /** The page's process is gone: this view is done with. */
        fun lost()
        /** The day's run is made out of sight: this view is done with. */
        fun closedForRun()
    }

    val view = WebView(activity)
    // What is put on the screen. It ends where the view is to be seen to end, and the view runs on under it,
    // cut off there (lay): a change of bars moves the holder alone.
    val holder = FrameLayout(activity).apply {
        addView(view)
        // Cut off by its own bounds, not its parent's word: the launch screen has the parents draw unclipped.
        outlineProvider = ViewOutlineProvider.BOUNDS
        clipToOutline = true
    }
    var sight = made(activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED))
        private set
    // Where the app put the view, in CSS px from the screen's edges (show).
    private var top = 0.0
    private var overBar = 0.0
    private var edge = 0.0
    private var reply: JavaScriptReplyProxy? = null
    private var atStart: ScriptHandler? = null
    private var dark: Boolean? = null
    private var choosing: ValueCallback<Array<Uri>>? = null
    private var camera: PermissionRequest? = null
    private val scripts by lazy { SCRIPTS.map { SiteWeb.script(activity, it) } }
    private val questions = SatoriPageRules.Questions(
        ask = { run -> view.evaluateJavascript(SatoriPageRules.ask(run), null) },
        again = { reload() },
        failed = { daily.failed() },
    )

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
    private val able = SiteWeb.able

    init {
        SiteWeb.settle(view)
        view.visibility = View.GONE
        // The keys take their room from the whole window (Capacitor's SystemBars): the holder shrinks with it.
        holder.addOnLayoutChangeListener { _, _, top, _, bottom, _, wasTop, _, wasBottom ->
            if (bottom - top != wasBottom - wasTop) holder.post { if (view.parent != null) lay() }
        }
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
            // The daily run's port, apart from the wallet's: nothing said on it reaches the wallet.
            SiteWeb.hear(view, SatoriPageRules.JOB_PORT) { text, _, _ -> daily.said(text) }
            daily.opened(this)
        }
    }

    override val running get() = sight.running

    override fun ask(run: Boolean) = questions.put(run, sight.load)

    override fun close() = app.closedForRun()

    /**
     * Onto the app's tab: [top] CSS px below the screen's upper edge, and above its lower one by [overBar], on
     * top of the app's bottom bar, or by [edge] where the page draws a bar of its own (lay).
     */
    fun show(top: Double, overBar: Double, edge: Double, dark: Boolean) {
        this.top = top
        this.overBar = overBar
        this.edge = edge
        val first = this.dark == null
        if (able && this.dark != dark) {
            atStart?.remove()
            atStart = SiteWeb.atStart(view, SatoriPageRules.atStart(dark, scripts))
            if (!first) view.evaluateJavascript(SatoriPageRules.themeChange(dark), null)
        }
        this.dark = dark
        see(sight.copy(tab = true, load = if (able) sight.load else Load.FAILED))
        if (first && able) view.loadUrl(SatoriPageRules.START)
        app.stands(sight.load)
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
        daily.closed(this)
        app.covers(false)
        sight = sight.hearsBar(false) // what the web view was asked says nothing now
        choosing?.onReceiveValue(null)
        files.unregister()
        cameraAnswer.unregister()
        back.remove()
        (holder.parent as? ViewGroup)?.removeView(holder)
        holder.removeView(view)
        view.destroy()
    }

    // The view's own pause, never pauseTimers: that would stop the app's page too.
    private fun see(next: Sight) {
        val was = sight
        sight = next
        lay()
        if (next.coversAll != was.coversAll) app.covers(next.coversAll)
        if (next.secure != was.secure) app.secret(next.secure)
        view.visibility = if (next.visible) View.VISIBLE else View.GONE
        if (next.running != was.running) if (next.running) view.onResume() else view.onPause()
        back.isEnabled = next.visible && view.canGoBack()
        if (next.asksAnew(was)) awaitBar(next.turn)
        if (was.tab && !next.tab || was.front && !next.front) daily.left()
    }

    // The view goes down over the app's bar only in the web view's answer, never at the page's word: at the
    // word the screen still shows what was there before, with no bar of the page's at its foot. Asked in a
    // turn of its own, after the layout this one asked for: a view just made visible has its size by then.
    private fun awaitBar(turn: Int) = view.post {
        if (view.parent == null) return@post
        view.postVisualStateCallback(turn.toLong(), object : WebView.VisualStateCallback() {
            override fun onComplete(requestId: Long) {
                val next = sight.draws(requestId.toInt())
                if (next != sight) see(next)
            }
        })
    }

    // Here, and not by the app's page: that one is drawn by the same process as the site's and waits its
    // turn behind it, so both bars would show meanwhile. The web view keeps its size through a change of
    // bars: it ends at the phone's own room, under the holder's end where that is higher.
    private fun lay() {
        val density = activity.resources.displayMetrics.density
        fun px(css: Double) = (css * density).roundToInt()
        val floor = px(sight.floor(overBar, edge))
        val keys = ViewCompat.getRootWindowInsets(holder)?.isVisible(WindowInsetsCompat.Type.ime()) == true
        val under = SatoriPageRules.under(floor, px(edge), keys)
        holder.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply {
            topMargin = px(top)
            bottomMargin = floor
        }
        view.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT).apply {
            bottomMargin = -under
        }
        view.evaluateJavascript(SatoriPageRules.room((under / density).toDouble()), null)
    }

    private fun happened(event: Event) {
        val next = sight.after(event)
        if (next != sight) standing(next)
    }

    /** Takes [next] in, and tells the app where that changes how the page stands. */
    private fun standing(next: Sight) {
        val moved = next.load != sight.load
        see(next)
        if (moved) app.stands(next.load)
        questions.stands(next.load)
    }

    private inner class Client : SiteClient() {
        override fun elsewhere(address: Uri) {
            try {
                activity.startActivity(Intent(Intent.ACTION_VIEW, address))
            } catch (e: ActivityNotFoundException) {
                // No browser on the phone: the address opens nowhere.
            }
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
            whatArrived(view) { error -> happened(if (error) Event.FAILED else Event.ARRIVED) }
        }

        override fun failed() = happened(Event.FAILED)

        override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) {
            back.isEnabled = sight.visible && view.canGoBack()
        }

        override fun lost() = app.lost()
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
        val SCRIPTS = listOf("satori-page-relay.js", "inpage-evm.js", "satori-page-setup.js", SatoriPageRules.DAILY_SCRIPT)
    }
}
