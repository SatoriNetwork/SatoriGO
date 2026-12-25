package com.satori.wallet

import android.text.InputType
import android.view.inputmethod.EditorInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

/** What the keyboard is told of a box while a secret is on the screen, and that it is told nothing else otherwise. */
class SecretKeyboardTest {
    // What the web view asks for, box by box.
    private val webText = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_WEB_EDIT_TEXT
    private val phraseBox = webText or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    private val codeBox = webText or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    private val nameBox = webText or InputType.TYPE_TEXT_FLAG_AUTO_CORRECT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
    private val hiddenBox = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
    private val numberBox = InputType.TYPE_CLASS_NUMBER

    // Gboard keeps its suggestions over a box that only asks for none; a password it takes at its word.
    @Test
    fun aBoxThatAsksForNoSuggestionsIsMadeAPasswordThatShowsWhileASecretIsOnTheScreen() {
        // The number a phone showed for the phrase box, and the one it is to show.
        assertEquals(0xa00a1, phraseBox)
        assertEquals("the phrase, key and Monero words boxes", 0xa0091, SecretKeyboard.inputType(phraseBox, true))
        assertEquals(0x800a1, codeBox)
        assertEquals("the recovery code box", 0x80091, SecretKeyboard.inputType(codeBox, true))
    }

    // As a password that shows, Gboard may give Latin letters alone: a wallet is named in any script.
    @Test
    fun aBoxThatAsksForSuggestionsKeepsItsKeyboardWhileASecretIsOnTheScreen() {
        assertEquals("a wallet's name box", nameBox, SecretKeyboard.inputType(nameBox, true))
    }

    @Test
    fun aHiddenPasswordStaysHiddenAndANumberStaysANumber() {
        for (asked in listOf(hiddenBox, numberBox, InputType.TYPE_NULL)) {
            assertEquals(asked, SecretKeyboard.inputType(asked, true))
        }
    }

    // The box's class decides, not the flag: a password's variation is for text alone.
    @Test
    fun aNumberBoxThatAsksForNoSuggestionsStaysANumberBox() {
        val asked = numberBox or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        assertEquals(asked, SecretKeyboard.inputType(asked, true))
    }

    private class Wrapped(val inside: Wrapped? = null, val activity: Boolean = false)

    private fun activityWithin(context: Wrapped) = SecretKeyboard.firstWithin(context, { it.inside }) { it.activity }

    @Test
    fun theActivityIsFoundThroughEveryContextThatWrapsIt() {
        val activity = Wrapped(activity = true)
        assertSame("the context is the activity", activity, activityWithin(activity))
        assertSame("the activity is wrapped twice", activity, activityWithin(Wrapped(Wrapped(activity))))
    }

    @Test
    fun whereNoContextIsAnActivityNoneIsFound() {
        assertNull(activityWithin(Wrapped(Wrapped())))
    }

    @Test
    fun nothingTypedWithASecretOnTheScreenIsToBeLearnt() {
        for (asked in listOf(0, EditorInfo.IME_ACTION_GO, EditorInfo.IME_ACTION_NONE or EditorInfo.IME_FLAG_NO_FULLSCREEN)) {
            assertEquals(asked or EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING, SecretKeyboard.imeOptions(asked, true))
        }
    }

    @Test
    fun withNoSecretOnTheScreenTheKeyboardIsAskedAsBefore() {
        for (asked in listOf(phraseBox, codeBox, nameBox, hiddenBox, numberBox, InputType.TYPE_NULL)) {
            assertEquals(asked, SecretKeyboard.inputType(asked, false))
        }
        for (asked in listOf(0, EditorInfo.IME_ACTION_GO, EditorInfo.IME_ACTION_NEXT)) {
            assertEquals(asked, SecretKeyboard.imeOptions(asked, false))
        }
    }
}
