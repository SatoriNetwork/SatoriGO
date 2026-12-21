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

    private fun store() = KeyStore.getInstance(PROVIDER).apply { load(null) }

    /**
     * The public half, for saving a password: the pair is made when there is none, and made again
     * when new enrolment destroyed the one there was, so a password saved after an unlock with the
     * password works with the fingers and faces the phone knows now.
     */
    @Synchronized
    fun publicKey(): PublicKey {
        val store = store()
        if (store.containsAlias(ALIAS)) {
            try {
                unwrapCipher()
            } catch (e: KeyPermanentlyInvalidatedException) {
                store.deleteEntry(ALIAS)
            }
        }
        if (!store.containsAlias(ALIAS)) generate()
        val keystorePublic = store.getCertificate(ALIAS).publicKey
        // A plain copy, so saving never touches the Keystore's rules for the key.
        return KeyFactory.getInstance(keystorePublic.algorithm).generatePublic(X509EncodedKeySpec(keystorePublic.encoded))
    }

    /**
     * The cipher the prompt authorises. Throws when there is no pair, or when new enrolment
     * destroyed it ([KeyPermanentlyInvalidatedException]): both mean the saved passwords are gone.
     */
    @Synchronized
    fun unwrapCipher(): Cipher {
        val key = store().getKey(ALIAS, null) as? PrivateKey ?: throw IllegalStateException("no biometric key")
        return BiometricVault.unwrapCipher(key)
    }

    @Synchronized
    fun delete() {
        val store = store()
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
