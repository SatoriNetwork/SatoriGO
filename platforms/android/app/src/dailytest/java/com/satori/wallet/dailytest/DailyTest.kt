package com.satori.wallet.dailytest

import android.content.BroadcastReceiver
import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.satori.wallet.daily.Daily
import com.satori.wallet.daily.DailyPhone
import com.satori.wallet.daily.Page
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.concurrent.thread

// The day's run on a short day, for its test alone (satori-native/scripts/daily-run/): only the build made with
// -PsatoriDailyTest=true has this. The app's own scheduling is as it is: this only books a start through it, watches
// the run it starts, and, between whole runs, stands in for the section's task.

private const val TAG = "DailyTest"
private const val SERVICE = "https://network.satorinet.io"
private val PAGES = listOf("/api/v1/peer/relays", "/api/v1/base/config", "/api/v1/pool/open")
private const val DAY_S = 24 * 60 * 60

private fun log(line: String) {
    Log.i(TAG, line)
}

private fun plan(context: Context) = context.getSharedPreferences("dailytest", Context.MODE_PRIVATE)

/** `am broadcast ... --el at <ms> --el length_ms <ms>`: a run at `at`, stood in for where `length_ms` is over 0. */
class Hand : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val at = intent.getLongExtra("at", 0)
        val length = intent.getLongExtra("length_ms", 0)
        plan(context).edit().putLong("length_ms", length).commit()
        // The word the section's task says when the app is left: the app books its job from it, as it does then.
        DailyPhone.daily(context).said(JSONObject().put("next", at / 1000).toString())
        log("booked at=$at length_ms=$length")
    }
}

/** Puts itself where [Daily] asks for a run's task, whatever started the run. */
class Watch : ContentProvider() {
    override fun onCreate(): Boolean {
        val context = context!!.applicationContext
        val daily = DailyPhone.daily(context)
        val field = Daily::class.java.getDeclaredField("open").apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST")
        val real = field.get(daily) as (Daily) -> Page?
        field.set(daily, { d: Daily -> open(context, d, real) })
        return true
    }

    private fun open(context: Context, daily: Daily, real: (Daily) -> Page?): Page? {
        val length = plan(context).getLong("length_ms", 0)
        log("open " + if (length > 0) "stand-in" else "real")
        val asking = Asking()
        if (length > 0) {
            // As long as a whole run, on the processor and the network, then answered as the task answers.
            asking.start(length) {
                Handler(Looper.getMainLooper()).post {
                    val next = System.currentTimeMillis() / 1000 + DAY_S
                    daily.said(JSONObject().put("ran", true).put("why", "stand-in").put("next", next).toString())
                }
            }
            return Page { asking.stop() }
        }
        val page = real(daily) ?: return null.also { log("closed: no task") }
        asking.start(null) {}
        return Page {
            asking.stop()
            page.close()
        }
    }

    override fun query(uri: android.net.Uri, projection: Array<String>?, selection: String?, args: Array<String>?, sort: String?) = null
    override fun getType(uri: android.net.Uri) = null
    override fun insert(uri: android.net.Uri, values: ContentValues?) = null
    override fun delete(uri: android.net.Uri, selection: String?, args: Array<String>?) = 0
    override fun update(uri: android.net.Uri, values: ContentValues?, selection: String?, args: Array<String>?) = 0
}

/**
 * Asks the Service's public pages for as long as a run goes, each answer logged: whether the run had the network, and,
 * by the gaps between the lines, the processor. Takes no wake lock of its own: what keeps the phone awake is what is
 * under test.
 */
private class Asking {
    @Volatile private var stopped = false
    private var asked = 0

    /** With [lengthMs], works between the asks as a run does, and says [done] after a last ask at the end of it. */
    fun start(lengthMs: Long?, done: () -> Unit) {
        thread {
            val end = lengthMs?.let { SystemClock.elapsedRealtime() + it }
            while (!stopped) {
                val last = end != null && SystemClock.elapsedRealtime() >= end
                ask(PAGES[asked++ % PAGES.size])
                if (last) break
                if (end != null) work(1_000)
                Thread.sleep(2_000)
            }
            if (!stopped && lengthMs != null) done()
        }
    }

    fun stop() {
        if (stopped) return
        stopped = true
        log("closed")
    }

    private fun work(ms: Long) {
        val digest = MessageDigest.getInstance("SHA-256")
        val until = SystemClock.uptimeMillis() + ms
        var bytes = ByteArray(32)
        while (!stopped && SystemClock.uptimeMillis() < until) bytes = digest.digest(bytes)
    }

    private fun ask(path: String) {
        val t0 = SystemClock.elapsedRealtime()
        val took = { "${SystemClock.elapsedRealtime() - t0}ms" }
        try {
            val connection = URL(SERVICE + path).openConnection() as HttpURLConnection
            connection.connectTimeout = 10_000
            connection.readTimeout = 10_000
            try {
                val code = connection.responseCode
                val size = (if (code < 400) connection.inputStream else connection.errorStream)?.use { it.readBytes().size } ?: 0
                log("ask $path $code ${size}B ${took()}")
            } finally {
                connection.disconnect()
            }
        } catch (e: IOException) {
            log("ask $path failed ${e.javaClass.simpleName} ${took()}")
        }
    }
}
