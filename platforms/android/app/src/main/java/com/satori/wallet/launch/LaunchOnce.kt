package com.satori.wallet.launch

/**
 * Whether an activity just made opens on the animation. A fresh start does (the icon, after the app was
 * swiped away, even in a process the location service kept), and so does the first activity of a process
 * (Android ended the app and brings it back). One made anew in a running app does not (a lost renderer's,
 * a change of font size): the iPhone's page reloads under no animation.
 */
class LaunchOnce {
    private var shown = false

    fun wanted(fromSavedState: Boolean): Boolean {
        val wanted = !fromSavedState || !shown
        shown = true
        return wanted
    }
}
