package com.satori.wallet.satorinative

import android.app.Activity
import android.os.Bundle
import com.facebook.react.ReactHost
import com.facebook.react.interfaces.fabric.ReactSurface

/**
 * The picture build's screen (satori-native/src/shell/pictures.mjs): one page of the section over the window, on a
 * stand-in for the app. Opened by adb: `am start ... --es page <id> --ez dark <true|false>`.
 */
class PictureActivity : Activity() {
    private lateinit var host: ReactHost
    private lateinit var surface: ReactSurface

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val asked = Bundle().apply {
            putString("page", intent.getStringExtra("page") ?: "home")
            putBoolean("dark", intent.getBooleanExtra("dark", false))
        }
        host = SatoriReact.host(this)
        surface = host.createSurface(this, "SatoriPicture", asked)
        surface.start()
        setContentView(surface.view)
    }

    override fun onResume() {
        super.onResume()
        host.onHostResume(this)
    }

    override fun onPause() {
        host.onHostPause(this)
        super.onPause()
    }

    override fun onDestroy() {
        surface.stop()
        host.onHostDestroy(this)
        super.onDestroy()
    }
}
