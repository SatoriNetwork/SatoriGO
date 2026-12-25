package com.satori.wallet

import android.text.InputType
import android.view.inputmethod.EditorInfo

/**
 * What the keyboard is told of a box while a secret is on the screen ([SecureWindow]'s secretOnScreen):
 * to learn nothing typed, and over a box that asks for no suggestions to show none. With no secret it
 * is told what the web view asked.
 */
object SecretKeyboard {
    /**
     * Gboard keeps its suggestions over a text box that only asks for none
     * (TYPE_TEXT_FLAG_NO_SUGGESTIONS, the web view's word for autocomplete="off"), so such a box also
     * says it is a password, of the kind that shows what is typed. A box that does not ask for none
     * keeps its keyboard, which as a password's may give Latin letters alone: a wallet's name.
     */
    @JvmStatic
    fun inputType(asked: Int, secretOnScreen: Boolean): Int {
        val text = asked and InputType.TYPE_MASK_CLASS == InputType.TYPE_CLASS_TEXT
        if (!secretOnScreen || !text || asked and InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS == 0) return asked
        return (asked and InputType.TYPE_MASK_VARIATION.inv()) or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
    }

    /** A request a keyboard may leave unheeded, as Android says of it. */
    @JvmStatic
    fun imeOptions(asked: Int, secretOnScreen: Boolean): Int =
        if (secretOnScreen) asked or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING else asked

    /**
     * [outer], or the first of what it wraps in turn that is [wanted], [inside] saying what one wraps;
     * null where none is. For the activity behind a view's context.
     */
    fun <T : Any> firstWithin(outer: T, inside: (T) -> T?, wanted: (T) -> Boolean): T? =
        generateSequence(outer, inside).firstOrNull(wanted)
}
