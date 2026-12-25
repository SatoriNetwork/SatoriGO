package com.satori.wallet

/**
 * The look of Android's own dialogs over the app, among them the list a drop-down opens: the style
 * to lay over the activity's theme for the theme the page shows.
 */
object DialogLook {
    /** [page]: as for [BarsLook.of]. Dark while it has said none. Its dark icons say it is light. */
    @JvmStatic
    fun of(page: BarsLook?): Int = if (page?.darkIcons == true) R.style.DialogsLight else R.style.DialogsDark
}
