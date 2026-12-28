package com.satori.wallet.satorinative

import android.os.Bundle
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import com.facebook.react.bridge.Promise
import com.facebook.react.modules.core.DefaultHardwareBackBtnHandler
import com.facebook.react.runtime.ReactSurfaceImpl
import com.satori.wallet.MainActivity
import com.satori.wallet.daily.DailyPhone
import com.satori.wallet.satorinative.SatoriSectionRules.Event
import com.satori.wallet.satorinative.SatoriSectionRules.Load
import com.satori.wallet.satorinative.SatoriSectionRules.Sight

/** How the section is drawn (src/shell/Root.js): the wallet's dark, and the phone's own room above and below, in dp. */
data class Look(val dark: Boolean, val top: Double, val edge: Double) {
    fun props() = Bundle().apply {
        putBoolean("dark", dark)
        putDouble("top", top)
        putDouble("edge", edge)
    }
}

/**
 * React Native's screen on the Satori tab, over the whole window: its own bar is the one shown. What it decides is
 * SatoriSectionRules'. Made on the UI thread, one at a time.
 */
class SatoriNativeView(
    private val activity: MainActivity,
    private val app: Events,
    private var look: Look,
    covered: Boolean,
) {
    /** What the view asks of the app it stands in (SatoriSectionPlugin). */
    interface Events {
        /** How the section stands. */
        fun stands(load: Load)
        /** Whether the view stands over the whole of the app's page. */
        fun covers(whole: Boolean)
        /** The Wallet button in the section's bar was pressed. */
        fun walletAsked()
        /** A finger on the section: the app is in use. */
        fun touched()
        /** The section asks the wallet [method] of [account], [params] as JSON: request [id], for [answer]. */
        fun asks(id: Int, account: String, method: String, params: String)
        /** Request [id] waits no more: an answer to it goes nowhere. */
        fun dropped(id: Int)
        /** React Native ended: this view is done with. */
        fun lost()
    }

    private val host = SatoriReact.host(activity)
    private val surface = host.createSurface(activity, "SatoriNative", look.props()) as ReactSurfaceImpl
    private var sight = Sight(covered = covered)

    val seen get() = sight.visible

    private val holder = object : FrameLayout(activity) {
        override fun dispatchTouchEvent(event: MotionEvent): Boolean {
            if (SatoriSectionRules.isTouch(event.actionMasked)) app.touched()
            return super.dispatchTouchEvent(event)
        }
    }

    private val press: OnBackPressedCallback = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            if (!host.onBackPressed()) back.unwanted()
        }
    }
    private val back: SatoriSectionRules.Back =
        SatoriSectionRules.Back({ press.isEnabled = it }) { activity.onBackPressedDispatcher.onBackPressed() }

    // JavaScript with nothing open to close hands the press back.
    private val unwanted = DefaultHardwareBackBtnHandler { back.unwanted() }

    init {
        up = this
        val screen = checkNotNull(surface.view)
        // Seen once its first screen is there: until then the app's "Opening Satori" shows.
        screen.setOnHierarchyChangeListener(object : ViewGroup.OnHierarchyChangeListener {
            override fun onChildViewAdded(parent: View, child: View) = see(sight.after(Event.ARRIVED))
            override fun onChildViewRemoved(parent: View, child: View) {}
        })
        holder.visibility = View.INVISIBLE
        holder.addView(screen, FrameLayout.LayoutParams(FILL, FILL))
        activity.addUnderCover(holder)
        activity.onBackPressedDispatcher.addCallback(press)
        surface.start()
        front(true)
    }

    /** Onto the app's tab. */
    fun show(look: Look) {
        if (look != this.look) {
            this.look = look
            surface.updateInitProps(look.props())
        }
        see(sight.copy(tab = true))
        app.stands(sight.load)
    }

    fun hide() = see(sight.copy(tab = false))

    fun cover(on: Boolean) = see(sight.copy(covered = on))

    fun front(on: Boolean) = if (on) host.onHostResume(activity, unwanted) else host.onHostPause(activity)

    /** The phone's settings changed under the activity: React Native reads the screen's density again. */
    fun configured() = host.onConfigurationChanged(activity)

    /** The Wallet button in the section's bar. */
    fun walletAsked() = app.walletAsked()

    /** Typed into the section: the keyboard's touches are not its own, and this is use as much. */
    fun touched() = app.touched()

    /** The section asks the wallet to sign: [asker] is answered by [answer], or let go by [drop]. */
    fun ask(account: String, method: String, params: String, asker: Promise) {
        val id = asked.hold(asker) ?: return asker.reject("-32002", "Another request is waiting in your wallet.")
        app.asks(id, account, method, params)
    }

    /**
     * What waits is let go: the section's JavaScript starts anew or ends, its view goes, or the wallet's page that
     * would answer does. Said to both ends. Whether something was sent meanwhile is not known here.
     */
    fun drop() {
        val (id, asker) = asked.drop() ?: return
        asker.reject("4900", "Your wallet's answer was lost. Check its activity before you try again.")
        app.dropped(id)
    }

    /** A fresh JavaScript runtime, which starts again with what is on. */
    fun reload() {
        drop()
        DailyPhone.native(activity).lost()
        see(sight.after(Event.ASKED))
        host.reload("Satori starts again")
    }

    /** React Native ended on a crash of the section's: this view comes down, and the next one asked for starts anew. */
    fun lost() {
        app.lost()
        app.stands(Load.STOPPED)
    }

    fun destroy() {
        up = null
        app.covers(false)
        drop()
        hide() // out of sight as by any other way: its keyboard goes down
        press.remove()
        surface.stop()
        host.onHostDestroy(activity)
        (holder.parent as? ViewGroup)?.removeView(holder)
    }

    private fun see(next: Sight) {
        val was = sight
        sight = next
        val leaves = SatoriSectionRules.goesOutOfSight(was, next)
        // Asked before the view is hidden, while the box still has the keyboard.
        if (leaves) activity.getSystemService(InputMethodManager::class.java).hideSoftInputFromWindow(holder.windowToken, 0)
        holder.visibility = if (next.visible) View.VISIBLE else View.INVISIBLE
        // The box's cursor with it, or the keyboard could come back with the section for a box nobody tapped.
        if (leaves) holder.clearFocus()
        if (next.visible != was.visible) app.covers(next.visible)
        if (next.load != was.load) app.stands(next.load)
        // Heard by src/platform/phone.native.js.
        if (SatoriSectionRules.comesIntoSight(was, next)) host.currentReactContext?.emitDeviceEvent("satoriShown")
        back.stands(next)
    }

    companion object {
        private const val FILL = ViewGroup.LayoutParams.MATCH_PARENT

        /** The one there is, for what the section asks of it (SatoriFrameModule). */
        var up: SatoriNativeView? = null
            private set

        // The process's, not a view's: a view made anew must not use a number again.
        private val asked = SatoriSectionRules.One<Promise>()

        /** The wallet's answer to request [id]: [result], or where there is none the error [code]. */
        fun answer(id: Int, result: String?, code: Int, message: String) {
            val asker = asked.take(id) ?: return
            if (result != null) asker.resolve(result) else asker.reject(code.toString(), message)
        }
    }
}
