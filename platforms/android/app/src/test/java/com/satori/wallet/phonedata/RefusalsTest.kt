package com.satori.wallet.phonedata

import org.junit.Assert.assertEquals
import org.junit.Test

/** The states are Capacitor's: it writes `denied` for a prompt only closed and for one that is over. */
class RefusalsTest {
    private val kept = object : Refusals.Kept {
        val names = mutableSetOf<String>()
        override fun has(name: String) = name in names
        override fun set(name: String, refused: Boolean) {
            if (refused) names.add(name) else names.remove(name)
        }
    }
    private val refusals = Refusals(kept)

    private fun told(state: String) = refusals.told("location", state)

    @Test
    fun aPromptOnlyClosedWouldBeAskedAgain() {
        refusals.answered("location", "denied", 4000)
        assertEquals("prompt", told("denied"))
    }

    @Test
    fun refusedTwiceIsOver() {
        assertEquals("prompt-with-rationale", told("prompt-with-rationale"))
        refusals.answered("location", "denied", 4000)
        assertEquals("denied", told("denied"))
    }

    @Test
    fun aRefusalIsOneApartFromAnotherPermissions() {
        told("prompt-with-rationale")
        assertEquals("prompt", refusals.told("camera", "denied"))
    }

    // A phone updated with both refusals behind it, or one whose owner's rules say no: nothing was
    // ever seen but that Android answers without asking.
    @Test
    fun anAnswerNobodyCouldHaveGivenIsOver() {
        refusals.answered("location", "denied", 400)
        assertEquals("denied", told("denied"))
    }

    @Test
    fun aQuickRefusalAndroidWouldAskAgainAfterIsNotOver() {
        refusals.answered("location", "prompt-with-rationale", 400)
        refusals.answered("location", "granted", 400)
        assertEquals("prompt", told("denied"))
    }

    @Test
    fun allowingItForgetsTheRefusals() {
        told("prompt-with-rationale")
        assertEquals("granted", told("granted"))
        // Taken back later: Capacitor still has its old `denied`.
        assertEquals("prompt", told("denied"))
    }

    @Test
    fun neverAskedStaysSo() = assertEquals("prompt", told("prompt"))
}
