package com.satori.wallet

/**
 * The status and navigation bars: the colour behind them, and whether their icons are the dark ones.
 */
data class BarsLook(val behind: Int, val darkIcons: Boolean) {
    companion object {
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
