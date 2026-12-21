package com.satori.wallet

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/**
 * AES keys made once inside the Android Keystore: the app never holds their bytes, and they cannot
 * be read off the phone. Each works with the phone locked. [get] is the vault's; its alias is this app's own, not the one Magic's secure storage
 * uses (com.satori.wallet.FlutterSecureStoragePluginKey), so the two never touch each other's key.
 */
object KeystoreKey {
    private const val VAULT = "com.satori.wallet.vault.v1"
    private const val PROVIDER = "AndroidKeyStore"

    fun get(): SecretKey = named(VAULT)

    @Synchronized
    fun named(alias: String): SecretKey {
        val store = KeyStore.getInstance(PROVIDER).apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, PROVIDER).run {
            init(spec)
            generateKey()
        }
    }
}
