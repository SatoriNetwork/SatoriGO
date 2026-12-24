package com.satori.wallet

import java.util.function.Consumer
import java.util.function.IntConsumer

/**
 * The status and navigation bars: the colour behind them, and whether their icons are the dark ones.
 */
data class BarsLook(val behind: Int, val darkIcons: Boolean) {
    /** Puts the look on the bars, each part by the call of Android's that does it. */
    fun paint(statusBarDarkIcons: Consumer<Boolean>, navigationBarDarkIcons: Consumer<Boolean>, behindThem: IntConsumer) {
        statusBarDarkIcons.accept(darkIcons)
        navigationBarDarkIcons.accept(darkIcons)
        behindThem.accept(behind)
    }

    companion object {
        /** What a page's theme asks: over a light [canvas] the icons are the dark ones. */
        @JvmStatic
        fun ofTheme(dark: Boolean, canvas: Int): BarsLook = BarsLook(canvas, !dark)

        /**
         * [page]: what the page's theme asks, null while it has said none. Until then, and while
         * something dark of the app's own is over the page ([covered]: the cover, the launch
         * animation), the bars are the [shell]'s dark.
         */
        @JvmStatic
        fun of(page: BarsLook?, covered: Boolean, shell: Int): BarsLook =
            if (page == null || covered) BarsLook(shell, false) else page
    }
}
