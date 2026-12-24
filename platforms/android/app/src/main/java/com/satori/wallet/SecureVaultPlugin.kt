package com.satori.wallet

import android.app.KeyguardManager
import android.content.Context
import android.content.pm.PackageManager
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File

/** The vault's folder, the folder of the copies of Magic's lists, and what seals and opens both with the vault's key. */
internal fun Context.vaultFolder() = File(filesDir, "vault")

internal fun Context.magicCopiesFolder() = File(filesDir, MagicKeys.COPIES_FOLDER)

internal fun Context.vaultCrypto() = VaultCrypto(KeystoreKey.vault(vaultFolder(), magicCopiesFolder()))

/**
 * The vault, as `SecureVault` in src/platform/native.ts: the wallet's ENCRYPTED vault and the app's
 * secure settings, sealed with a key in the Android Keystore ([VaultFiles]), in the app's private
 * folder. That folder is off cloud backup and device transfer (res/xml/data_extraction_rules.xml),
 * and the Keystore key would not travel with it anyway.
 *
 * A read that fails rejects; only a missing entry answers null.
 *
 * Unlock by fingerprint or face (the methods from `biometry` down): the user's password, kept where
 * only the phone's biometric prompt opens it ([BiometricVault], [BiometricKey]), in a folder of its
 * own so the vault's list never includes it and reading the vault never shows a prompt.
 *
 * A wallet with no password at all opens by the phone's own lock ([phoneLock]), as it did in Magic.
 */
@CapacitorPlugin(name = "SecureVault")
class SecureVaultPlugin : Plugin() {
    private val files by lazy { VaultFiles(context.vaultFolder(), context.vaultCrypto()) }
    private val saved by lazy { BlobFiles(File(context.filesDir, "biometric")) }
    private val passwords by lazy { BiometricVault(saved) { slot -> BiometricKey.publicKey(saved, slot) } }

    @PluginMethod
    fun get(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Must provide key")
        try {
            call.resolve(JSObject().put("value", files.get(key) ?: JSObject.NULL))
        } catch (e: Exception) {
            call.reject("Your phone could not read your wallets just now. Nothing was changed. Try again.", e)
        }
    }

    @PluginMethod
    fun set(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Must provide key")
        val value = call.getString("value") ?: return call.reject("Must provide value")
        try {
            files.set(key, value)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Your phone could not save this. Nothing you had was changed. Try again.", e)
        }
    }

    @PluginMethod
    fun remove(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Must provide key")
        try {
            files.remove(key)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not remove the vault entry", e)
        }
    }

    @PluginMethod
    fun keys(call: PluginCall) {
        try {
            call.resolve(JSObject().put("keys", JSArray(files.keys())))
        } catch (e: Exception) {
            call.reject("Could not list the vault", e)
        }
    }

    /** Which biometric the phone has AND has enrolled that the Keystore will bind a key to, or "none". */
    @PluginMethod
    fun biometry(call: PluginCall) {
        val usable = BiometricManager.from(context).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) ==
            BiometricManager.BIOMETRIC_SUCCESS
        val has = { feature: String -> context.packageManager.hasSystemFeature(feature) }
        val type = if (!usable) "none"
        else BiometricAnswers.kind(has(PackageManager.FEATURE_FINGERPRINT), has(PackageManager.FEATURE_FACE), has(PackageManager.FEATURE_IRIS))
        call.resolve(JSObject().put("type", type))
    }

    @PluginMethod
    fun setBiometric(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Must provide key")
        val value = call.getString("value") ?: return call.reject("Must provide value")
        try {
            passwords.save(key, value)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not keep the password behind the biometric", e)
        }
    }

    /** Whether a saved password exists, WITHOUT a prompt. */
    @PluginMethod
    fun hasBiometric(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Must provide key")
        call.resolve(JSObject().put("exists", passwords.has(key)))
    }

    /**
     * Reads a saved password, showing the system prompt with `reason`. With no value it says why:
     * "cancelled", "failed" (the item stays) or "gone" (nothing saved, or what was can never be
     * opened again, [BiometricAnswers.read]; everything saved is deleted, so the next unlock with the
     * password can save it again). As on the iPhone, the prompt is the system's, over our lock screen.
     */
    @PluginMethod
    fun getBiometric(call: PluginCall) {
        val key = call.getString("key") ?: return call.reject("Must provide key")
        val reason = call.getString("reason") ?: "Unlock your wallet"
        val answer = { outcome: String ->
            if (outcome == "gone") runCatching { forgetAll() }
            call.resolve(JSObject().put("value", JSObject.NULL).put("outcome", outcome))
        }
        val blob = runCatching { passwords.blob(key) }.getOrElse { return call.reject("Could not read the saved password", it as Exception) }
            ?: return answer("gone")
        val cipher = BiometricAnswers.read(answer) { BiometricKey.unwrapCipher() } ?: return
        val host = activity as? FragmentActivity ?: return call.reject("The app is not on screen")
        host.runOnUiThread {
            val callback = object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    val unwrapped = result.cryptoObject?.cipher ?: return answer("failed")
                    val password = BiometricAnswers.read(answer) { passwords.open(key, blob, unwrapped) } ?: return
                    call.resolve(JSObject().put("value", password))
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    answer(BiometricAnswers.outcome(errorCode))
                }
            }
            val info = BiometricPrompt.PromptInfo.Builder()
                .setTitle(reason)
                .setNegativeButtonText("Use password")
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
                .setConfirmationRequired(false)
                .build()
            BiometricAnswers.ask(host.supportFragmentManager.isStateSaved, { answer("failed") }) {
                BiometricPrompt(host, ContextCompat.getMainExecutor(host), callback)
                    .authenticate(info, BiometricPrompt.CryptoObject(cipher))
            }
        }
    }

    /**
     * Asks the phone's own lock, for a wallet that has no password: any fingerprint or face the phone
     * knows, or its PIN, pattern or password. Answers "passed", "none" (the phone has no lock, so
     * there is nothing to ask), "cancelled" or "failed" ([BiometricAnswers.phoneLock]). Every path
     * answers, a prompt that cannot be shown too: the page waits on it to open the wallet or to ask again.
     */
    @PluginMethod
    fun phoneLock(call: PluginCall) {
        val reason = call.getString("reason") ?: "Open your wallet"
        val hasLock = { context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true }
        val answer = { outcome: String -> call.resolve(JSObject().put("outcome", outcome)) }
        if (!hasLock()) return answer("none")
        val host = activity as? FragmentActivity ?: return answer("failed")
        host.runOnUiThread {
            val callback = object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = answer("passed")

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) =
                    answer(BiometricAnswers.phoneLock(hasLock(), errorCode))
            }
            val info = BiometricPrompt.PromptInfo.Builder()
                .setTitle(reason)
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                .setConfirmationRequired(false)
                .build()
            val prompt = Runnable {
                BiometricAnswers.ask(host.supportFragmentManager.isStateSaved, { answer("failed") }) {
                    BiometricPrompt(host, ContextCompat.getMainExecutor(host), callback).authenticate(info)
                }
            }
            // Not over the launch animation, as the iPhone's Face ID is not. The page asks this before it has
            // drawn, so it cannot wait for the animation itself (`Launch.settled`): it is held here.
            val launch = (host as? MainActivity)?.launch()
            if (launch == null) prompt.run() else launch.ask(prompt)
        }
    }

    /** The saved passwords of wallets whose slot is not in `keys` go ([BiometricVault.keepWallets]); the app's and the key pair stay. */
    @PluginMethod
    fun keepWalletBiometric(call: PluginCall) {
        val keys = call.getArray("keys") ?: return call.reject("Must provide keys")
        try {
            passwords.keepWallets(keys.toList<String>())
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not remove the saved passwords", e)
        }
    }

    @PluginMethod
    fun removeAllBiometric(call: PluginCall) {
        try {
            forgetAll()
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not remove the saved passwords", e)
        }
    }

    private fun forgetAll() {
        passwords.removeAll()
        BiometricKey.delete()
    }
}
