package com.satori.wallet

import android.content.Context
import android.content.ContextWrapper
import android.util.AttributeSet
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import com.getcapacitor.CapacitorWebView

/**
 * The web view of the app's own page: Capacitor's, which also says to the keyboard what
 * [SecretKeyboard] asks. It takes Capacitor's place in res/layout/capacitor_bridge_layout_main.xml.
 */
class WalletWebView(context: Context, attrs: AttributeSet?) : CapacitorWebView(context, attrs) {
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        val connection = super.onCreateInputConnection(outAttrs)
        // A view's context is its activity, or something that wraps it, a theme's among them.
        val activity = SecretKeyboard.firstWithin<Context>(context, { (it as? ContextWrapper)?.baseContext }) { it is MainActivity }
        // With none to ask, a secret is taken to be there: a box with no suggestions is seen, a phrase learnt is not.
        val secret = (activity as MainActivity?)?.isSecretOnScreen != false
        outAttrs.inputType = SecretKeyboard.inputType(outAttrs.inputType, secret)
        outAttrs.imeOptions = SecretKeyboard.imeOptions(outAttrs.imeOptions, secret)
        return connection
    }
}
