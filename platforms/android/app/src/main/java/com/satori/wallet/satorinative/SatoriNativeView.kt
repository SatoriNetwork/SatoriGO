package com.satori.wallet.satorinative

import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import com.satori.wallet.MainActivity
import kotlin.math.roundToInt

/** React Native's screen on the Satori tab, where the site's web view would stand. */
class SatoriNativeView(private val activity: MainActivity) {
    private val host = SatoriReact.host(activity)
    private val surface = host.createSurface(activity, "SatoriNative", null)
    private val holder = FrameLayout(activity)

    init {
        surface.start()
        holder.addView(checkNotNull(surface.view), FrameLayout.LayoutParams(FILL, FILL))
        activity.addUnderCover(holder)
        front(true)
    }

    /** [top] CSS px below the screen's upper edge and [bottom] above its lower one, as the app says. */
    fun show(top: Double, bottom: Double) {
        val density = activity.resources.displayMetrics.density
        holder.layoutParams = FrameLayout.LayoutParams(FILL, FILL).apply {
            topMargin = (top * density).roundToInt()
            bottomMargin = (bottom * density).roundToInt()
        }
        visible(true)
    }

    fun visible(on: Boolean) {
        holder.visibility = if (on) View.VISIBLE else View.GONE
    }

    fun front(on: Boolean) = if (on) host.onHostResume(activity) else host.onHostPause(activity)

    fun destroy() {
        surface.stop()
        host.onHostDestroy(activity)
        (holder.parent as? ViewGroup)?.removeView(holder)
    }

    private companion object {
        const val FILL = ViewGroup.LayoutParams.MATCH_PARENT
    }
}
