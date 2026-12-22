package com.satori.wallet

import androidx.datastore.preferences.core.MutablePreferences
import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.doublePreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import java.io.File
import java.io.IOException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class MagicPrefsTest {
    @get:Rule
    val tmp = TemporaryFolder()

    /** A file written by AndroidX DataStore itself, as shared_preferences_android 2.4.4 writes Magic's. */
    private fun dataStoreFile(write: MutablePreferences.() -> Unit): File {
        val file = File(tmp.root, "files/datastore/FlutterSharedPreferences.preferences_pb")
        val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
        try {
            val store = PreferenceDataStoreFactory.create(scope = scope) { file }
            runBlocking { store.edit { it.write() } }
        } finally {
            scope.cancel()
        }
        return file
    }

    @Test
    fun readsTheStringsOfAFileTheRealLibraryWroteAndSkipsTheRest() {
        val json = """[{"id":"x","note":"é ${"long ".repeat(60)}"}]"""
        val file = dataStoreFile {
            this[stringPreferencesKey("channels:evrmore")] = json
            this[stringPreferencesKey("multisigs:evrmore")] = "[]"
            this[booleanPreferencesKey("flag")] = true
            this[intPreferencesKey("count")] = 7
            this[longPreferencesKey("big")] = 1L shl 40
            this[doublePreferencesKey("ratio")] = 1.5
            this[stringSetPreferencesKey("set")] = setOf("a", "b")
            this[stringPreferencesKey("empty")] = ""
        }
        assertEquals(mapOf("channels:evrmore" to json, "multisigs:evrmore" to "[]", "empty" to ""), MagicPrefs.strings(file))
    }

    @Test
    fun noFileIsNoEntries() {
        assertEquals(emptyMap<String, String>(), MagicPrefs.strings(File(tmp.root, "none.preferences_pb")))
    }

    @Test
    fun aFileThatIsNotADataStoreFileThrows() {
        val file = File(tmp.root, "bad.preferences_pb").apply { writeBytes(byteArrayOf(0x0a, 0x7f, 1, 2)) }
        try {
            MagicPrefs.strings(file)
            fail("a cut-short file must not read as empty")
        } catch (e: IOException) {
            // expected
        }
    }
}
