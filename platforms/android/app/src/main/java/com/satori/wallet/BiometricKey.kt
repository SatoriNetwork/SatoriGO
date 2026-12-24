package com.satori.wallet

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.PublicKey
import java.security.spec.X509EncodedKeySpec
import javax.crypto.Cipher

/**
 * The RSA pair behind [BiometricVault], made inside the Android Keystore. Its private half works
 * only for one operation at a time, each one approved by a fingerprint or face (a class 3 sensor,
 * the kind the Keystore will bind a key to), and is destroyed by the phone when another finger or
 * face is enrolled, as the iPhone does for a `biometryCurrentSet` item. Making it needs a screen
 * lock on the phone. The alias is this app's own, apart from the vault's key ([KeystoreKey]).
 */
object BiometricKey {
    private const val ALIAS = "com.satori.wallet.biometric.v1"
    private const val PROVIDER = "AndroidKeyStore"

    private val androidKeystore = { KeyStore.getInstance(PROVIDER).apply { load(null) } }

    /**
     * The public half, for saving [slot]'s password. A pair Android says is permanently invalidated (another finger
     * or face was enrolled) opens nothing again: what [saved] holds is deleted and a new pair made, so a
     * password saved after an unlock with the password works with the fingers and faces the phone knows now.
     *
     * Where the pair cannot be had for any other reason it is made only while [saved] holds nothing but
     * [slot]'s own entry, which this save writes over with the password just typed: making a pair deletes
     * the one that was there, and on Android 8 to 11 a key store that only did not answer says it has none.
     * So a pair that is really gone (Android 12 and up deletes it with the screen lock) comes back at the
     * next unlock with the password, unless another slot's password is saved under it.
     */
    @Synchronized
    fun publicKey(saved: BlobFiles, slot: String, keystore: () -> KeyStore = androidKeystore, make: () -> Unit = ::generate): PublicKey {
        try {
            unwrapCipher(keystore)
        } catch (e: KeyPermanentlyInvalidatedException) {
            saved.keys().forEach(saved::remove)
            keystore().deleteEntry(ALIAS)
            make()
        } catch (e: Exception) {
            if (!saved.holdsNothing { it != slot }) throw e
            make()
        }
        val keystorePublic = keystore().getCertificate(ALIAS).publicKey
        // A plain copy, so saving never touches the Keystore's rules for the key.
        return KeyFactory.getInstance(keystorePublic.algorithm).generatePublic(X509EncodedKeySpec(keystorePublic.encoded))
    }

    /**
     * The cipher the prompt authorises. Throws [KeyPermanentlyInvalidatedException] for a pair that will
     * never work again; anything else thrown, no pair given too, may be the key store not answering.
     */
    @Synchronized
    fun unwrapCipher(keystore: () -> KeyStore = androidKeystore): Cipher {
        val key = keystore().getKey(ALIAS, null) as? PrivateKey ?: throw IllegalStateException("no biometric key")
        return BiometricVault.unwrapCipher(key)
    }

    @Synchronized
    fun delete() {
        val store = androidKeystore()
        if (store.containsAlias(ALIAS)) store.deleteEntry(ALIAS)
    }

    @Suppress("DEPRECATION")
    private fun generate() {
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(2048)
            .setDigests(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA1)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_OAEP)
            .setUserAuthenticationRequired(true)
            .setInvalidatedByBiometricEnrollment(true)
            .apply {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
                else setUserAuthenticationValidityDurationSeconds(-1)
            }
            .build()
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, PROVIDER).run {
            initialize(spec)
            generateKeyPair()
        }
    }
}
