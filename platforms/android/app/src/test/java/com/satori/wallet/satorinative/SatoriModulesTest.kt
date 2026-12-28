package com.satori.wallet.satorinative

import com.facebook.react.bridge.ReactMethod
import org.junit.Assert.assertEquals
import org.junit.Test

class SatoriModulesTest {
    // React Native reads a module's methods at the first asking, and refuses the whole module where one not marked
    // synchronous returns something: every call into it then throws. A Kotlin `fun f() = g()` returns what g does.
    @Test
    fun noMethodTheSectionCallsReturnsAnything() {
        val modules = listOf(SatoriFrameModule::class.java, SatoriKeysModule::class.java, SatoriDailyModule::class.java)
        val returning = modules
            .flatMap { module -> module.declaredMethods.filter { it.getAnnotation(ReactMethod::class.java) != null } }
            .filter { it.returnType != Void.TYPE }
            .map { "${it.declaringClass.simpleName}.${it.name}" }
        assertEquals(emptyList<String>(), returning.sorted())
    }
}
