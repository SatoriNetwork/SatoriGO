package com.satori.wallet.phonedata

import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.CurrentLocationRequest
import com.google.android.gms.location.LocationCallback
import com.google.android.gms.location.LocationRequest
import com.google.android.gms.location.LocationResult
import com.google.android.gms.location.LocationServices
import com.google.android.gms.location.Priority
import com.satori.wallet.MainActivity
import com.satori.wallet.R
import java.util.concurrent.Executors

/**
 * Sends the phone's location to the neuron while the switch is on: a foreground service of type
 * `location` on the fused provider. What is a point ([Cadence]), what waits and how it goes out
 * ([PhoneData], [Uploader]) are plain classes; this is Android around them.
 */
class LocationService : Service() {
    private val data by lazy { Phone.data(this) }
    private val client by lazy { LocationServices.getFusedLocationProviderClient(this) }
    private val alarms by lazy { getSystemService(AlarmManager::class.java) }
    private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }
    private val main = Handler(Looper.getMainLooper())
    private val sender = Executors.newSingleThreadExecutor()
    private val uploader by lazy {
        Uploader(data, HttpPost(), SystemClock::elapsedRealtime, awake = { sending.acquire(Tuning.SEND_AWAKE_MS) })
    }
    private lateinit var sending: PowerManager.WakeLock
    private lateinit var fixing: PowerManager.WakeLock
    private var cadence = newCadence()

    /** The neuron the updates are running for; null before they are asked for. */
    private var tracked: Neuron? = null
    private var noticeSays = Notice.ON
    private var destroyed = false

    private val updates = object : LocationCallback() {
        override fun onLocationResult(result: LocationResult) {
            for (location in result.locations) {
                val fix = location.toFix() ?: continue
                if (cadence.moved(fix)) point(fix)
            }
        }
    }

    // A Handler sleeps with the CPU: what must happen later is an alarm.
    private val timers = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (intent.action) {
                ACTION_STILL -> if (cadence.takeStill(SystemClock.elapsedRealtime())) {
                    currentFix { if (cadence.careful(it)) point(it) }
                }
                ACTION_RETRY -> send()
            }
        }
    }

    /** The phone's location turned off or on. */
    private val locationSwitch = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = refreshNotice()
    }

    private val networks = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            main.post {
                if (destroyed) return@post
                sender.execute { uploader.networkBack() }
                send()
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val power = getSystemService(PowerManager::class.java)
        sending = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "satori:sending").apply { setReferenceCounted(false) }
        fixing = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "satori:fixing").apply { setReferenceCounted(false) }
        val filter = IntentFilter(ACTION_STILL).apply { addAction(ACTION_RETRY) }
        ContextCompat.registerReceiver(this, timers, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        ContextCompat.registerReceiver(
            this, locationSwitch, IntentFilter(LocationManager.MODE_CHANGED_ACTION), ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    /** Also what Android calls, with no intent, when it starts the service again after killing it. */
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // The notice's "Turn off". A switch that cannot be turned off stays on, and so do the sending
        // and its notice.
        if (intent?.action == ACTION_STOP && runCatching { data.on = false }.isSuccess) return end()
        if (intent?.action == ACTION_END) return end()
        // First: a service started as a foreground one must show its notice, whatever follows.
        if (!show()) {
            data.started(false)
            return end()
        }
        // Android's own start, after a kill, comes with no intent and finds the app out of sight.
        if (!data.mayRun(Phone.abilities(this), outOfSight = intent == null)) return end()
        val neuron = data.neuron() ?: return end()
        if (tracked == null && !track()) {
            data.started(false)
            return end()
        }
        data.started(true)
        // A new neuron gets a first point at once, wherever the last one's was.
        if (neuron.username != tracked?.username) {
            cadence = newCadence()
            currentFix { if (cadence.moved(it)) point(it) }
        }
        if (neuron.password != tracked?.password) sender.execute { uploader.retryNow() }
        tracked = neuron
        send()
        return START_STICKY
    }

    override fun onDestroy() {
        destroyed = true
        client.removeLocationUpdates(updates)
        alarms.cancel(timer(ACTION_STILL))
        alarms.cancel(timer(ACTION_RETRY))
        unregisterReceiver(timers)
        unregisterReceiver(locationSwitch)
        if (tracked != null) runCatching { connectivity.unregisterNetworkCallback(networks) }
        sender.shutdownNow()
        super.onDestroy()
    }

    private fun end(): Int {
        stopSelf()
        return START_NOT_STICKY
    }

    /** The standing notice. False when Android refuses to run the service in the foreground. */
    private fun show(): Boolean = try {
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION else 0
        ServiceCompat.startForeground(this, NOTICE_ID, notice(), type)
        true
    } catch (e: Exception) {
        false
    }

    private fun notice(): Notification {
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, getString(R.string.phone_data_channel), NotificationManager.IMPORTANCE_LOW),
        )
        noticeSays = data.notice(Phone.abilities(this))
        val text = getString(
            when (noticeSays) {
                Notice.ON -> R.string.phone_data_notice
                Notice.SCAN_AGAIN -> R.string.phone_data_scan_again
                Notice.LOCATION_OFF -> R.string.phone_data_location_off
            },
        )
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val off = PendingIntent.getService(
            this, 0, Intent(this, LocationService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_sending_location)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .addAction(0, getString(R.string.phone_data_turn_off), off)
            .setOngoing(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    @SuppressLint("MissingPermission")
    private fun track(): Boolean = try {
        val request = LocationRequest.Builder(Priority.PRIORITY_BALANCED_POWER_ACCURACY, Tuning.MOVE_INTERVAL_MS)
            .setMinUpdateIntervalMillis(Tuning.MOVE_INTERVAL_MS)
            .setMinUpdateDistanceMeters(Tuning.MOVE_METRES)
            .build()
        client.requestLocationUpdates(request, updates, Looper.getMainLooper()).addOnFailureListener {
            data.started(false)
            stopSelf()
        }
        connectivity.registerDefaultNetworkCallback(networks)
        true
    } catch (e: SecurityException) {
        false
    }

    /** One fresh, careful fix. */
    @SuppressLint("MissingPermission")
    private fun currentFix(then: (Fix) -> Unit) {
        fixing.acquire(Tuning.FIX_WAIT_MS + 5_000)
        val request = CurrentLocationRequest.Builder()
            .setPriority(Priority.PRIORITY_HIGH_ACCURACY)
            .setMaxUpdateAgeMillis(0)
            .setDurationMillis(Tuning.FIX_WAIT_MS)
            .build()
        try {
            client.getCurrentLocation(request, null).addOnCompleteListener { task ->
                if (task.isSuccessful && !destroyed) task.result?.toFix()?.let(then)
                fixing.release()
            }
        } catch (e: SecurityException) {
            fixing.release()
        }
    }

    private fun newCadence() = Cadence { wakeAt(ACTION_STILL, it) }

    private fun point(fix: Fix) {
        // Held over the hand-over to the sending thread.
        sending.acquire(Tuning.SEND_AWAKE_MS)
        // A full disk loses the point, not the service.
        runCatching { data.take(fix, phoneNow(), System.currentTimeMillis() / 1000) }
        send()
    }

    private fun send() {
        if (destroyed) return
        sending.acquire(Tuning.SEND_AWAKE_MS)
        sender.execute {
            // An exception left to a thread of its own would take the app down.
            runCatching {
                uploader.send()?.let { wakeAt(ACTION_RETRY, SystemClock.elapsedRealtime() + it) }
            }
            sending.release()
            main.post { refreshNotice() }
        }
    }

    /**
     * The notice's new words, when they changed. Not by starting in the foreground again: from out of
     * sight Android may refuse that with the phone's location off, and the old words stay.
     */
    private fun refreshNotice() {
        if (!destroyed && data.notice(Phone.abilities(this)) != noticeSays) {
            getSystemService(NotificationManager::class.java).notify(NOTICE_ID, notice())
        }
    }

    private fun timer(action: String) = PendingIntent.getBroadcast(
        this, 0, Intent(action).setPackage(packageName), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    private fun wakeAt(action: String, elapsed: Long) =
        alarms.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, elapsed, timer(action))

    private fun phoneNow(): PhoneNow {
        val battery = registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
        val network = connectivity.getNetworkCapabilities(connectivity.activeNetwork)
        return PhoneNow(
            battery = if (level >= 0 && scale > 0) level * 100 / scale else null,
            charging = when (battery?.getIntExtra(BatteryManager.EXTRA_STATUS, -1)) {
                BatteryManager.BATTERY_STATUS_DISCHARGING, BatteryManager.BATTERY_STATUS_NOT_CHARGING -> 1
                BatteryManager.BATTERY_STATUS_CHARGING -> 2
                BatteryManager.BATTERY_STATUS_FULL -> 3
                else -> null
            },
            connection = when {
                network == null -> "o"
                network.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "w"
                network.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "m"
                else -> null
            },
        )
    }

    private fun Location.toFix(): Fix? = if (!hasAccuracy()) null else Fix(
        lat = latitude,
        lon = longitude,
        time = time / 1000,
        accuracy = accuracy,
        atMs = elapsedRealtimeNanos / 1_000_000,
        altitude = if (hasAltitude()) altitude else null,
        speed = if (hasSpeed()) speed else null,
    )

    companion object {
        private const val ACTION_STOP = "com.satori.wallet.phonedata.STOP"
        private const val ACTION_END = "com.satori.wallet.phonedata.END"
        private const val ACTION_STILL = "com.satori.wallet.phonedata.STILL"
        private const val ACTION_RETRY = "com.satori.wallet.phonedata.RETRY"
        private const val CHANNEL = "phone-data"
        private const val NOTICE_ID = 1

        /**
         * Starts the service when it may run ([PhoneData.mayRun]); what stands in the way is in
         * [PhoneData.status].
         *
         * @param outOfSight the app is not on screen (a restart of the phone, an update)
         */
        fun start(context: Context, outOfSight: Boolean = false) {
            val data = Phone.data(context)
            if (!data.mayRun(Phone.abilities(context), outOfSight)) return
            try {
                ContextCompat.startForegroundService(context, Intent(context, LocationService::class.java))
            } catch (e: Exception) {
                data.started(false)
            }
        }

        /** Ends the service. The switch is [PhoneDataAnswers]': it has turned it off before it asks this. */
        fun stop(context: Context) {
            val intent = Intent(context, LocationService::class.java)
            // As a command, so it comes after a start still on its way.
            try {
                context.startService(intent.setAction(ACTION_END))
            } catch (e: IllegalStateException) {
                context.stopService(intent)
            }
        }
    }
}
