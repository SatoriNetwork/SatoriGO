package com.satori.wallet.phonedata

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailability
import com.satori.wallet.KeystoreKey
import com.satori.wallet.VaultCrypto
import java.io.File

/** This phone, for the phone data: its one [PhoneData] and what it can do. */
object Phone {
    /** The neuron's code has its own Keystore key, one that works with the phone locked. */
    private const val CODE_KEY = "com.satori.wallet.neuron.v1"

    private var data: PhoneData? = null

    @Synchronized
    fun data(context: Context): PhoneData = data ?: PhoneData(
        File(context.filesDir, "phone-data"),
        VaultCrypto { KeystoreKey.named(CODE_KEY) },
        Build.MODEL,
    ).also { data = it }

    fun abilities(context: Context) = Abilities(
        locationService = GoogleApiAvailability.getInstance()
            .isGooglePlayServicesAvailable(context) == ConnectionResult.SUCCESS,
        preciseLocation = granted(context, Manifest.permission.ACCESS_FINE_LOCATION),
        locationOn = LocationManagerCompat.isLocationEnabled(context.getSystemService(LocationManager::class.java)),
        allTheTime = allTheTime(context),
    )

    /** Location "all the time", which Android 10 and later ask for apart. */
    private fun allTheTime(context: Context) =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || granted(context, Manifest.permission.ACCESS_BACKGROUND_LOCATION)

    private fun granted(context: Context, permission: String) =
        ContextCompat.checkSelfPermission(context, permission) == PackageManager.PERMISSION_GRANTED
}
