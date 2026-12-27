package com.satori.wallet

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/** No key under [alias] in the key store, and none may be made. */
class KeyNotThere(alias: String) : GeneralSecurityException("the key $alias is not in the key store")

/**
 * AES keys made once inside the Android Keystore: the app never holds their bytes, and they cannot
 * be read off the phone. Each works with the phone locked. [vault] is the vault's; its alias is this app's own, not the one Magic's secure storage
 * uses (com.satori.wallet.FlutterSecureStoragePluginKey), so the two never touch each other's key.
 *
 * Making a key deletes the one that was under its name, and on Android 8 to 11 getKey() gives null also
 * where the key store only did not answer. So opening never makes one, and the vault's is made only while
 * nothing is sealed that the old one would have to open.
 */
object KeystoreKey {
    private const val VAULT = "com.satori.wallet.vault.v1"
    private const val SATORI_KEYS = "com.satori.wallet.satori-keys.v1"
    private const val PROVIDER = "AndroidKeyStore"
    private val androidKeystore = { KeyStore.getInstance(PROVIDER).apply { load(null) } }

    /**
     * The vault's key, as [VaultCrypto] asks for it. It seals the entries in [vault] and the copies of Magic's
     * lists in [copies], whoever is sealing: it is made only where neither holds anything sealed under it.
     */
    fun vault(vault: File, copies: File, keystore: () -> KeyStore = androidKeystore, make: (String) -> SecretKey = ::generate) =
        named(VAULT, keystore, make) {
            BlobFiles(vault).holdsNothing() && BlobFiles(copies).holdsNothing { MagicKeys.isList(it) }
        }

    /** The Satori keys' own (SatoriKeysStore), never the vault's: made only while their [folder] holds no entry. */
    fun satoriKeys(folder: File, keystore: () -> KeyStore = androidKeystore, make: (String) -> SecretKey = ::generate) =
        named(SATORI_KEYS, keystore, make) { BlobFiles(folder).holdsNothing() }

    /** The key under [alias], for a [VaultCrypto]: made for sealing alone, and then only where [mayMake]. */
    fun named(
        alias: String,
        keystore: () -> KeyStore = androidKeystore,
        make: (String) -> SecretKey = ::generate,
        mayMake: () -> Boolean = { true },
    ): (Boolean) -> SecretKey = { sealing -> get(alias, keystore, make) { sealing && mayMake() } }

    @Synchronized
    private fun get(alias: String, keystore: () -> KeyStore, make: (String) -> SecretKey, mayMake: () -> Boolean): SecretKey =
        keystore().getKey(alias, null) as? SecretKey
            ?: if (mayMake()) make(alias) else throw KeyNotThere(alias)

    private fun generate(alias: String): SecretKey {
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
