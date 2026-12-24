package com.satori.wallet

import java.security.GeneralSecurityException
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * AES-256-GCM over one key that never leaves the Android Keystore ([KeystoreKey]); tests hand it a
 * plain key. The cipher picks each value's random 96-bit nonce (the Keystore insists on it), which
 * is written in front of the ciphertext, and the value is bound to the name it is stored under, so
 * a file copied over another entry fails to open.
 */
class VaultCrypto(private val key: (sealing: Boolean) -> SecretKey) {
    fun seal(name: String, plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
        val iv = cipher.iv
        if (iv.size != NONCE_BYTES) throw GeneralSecurityException("unexpected nonce size ${iv.size}")
        return iv + cipher.doFinal(plain)
    }

    /** Throws [GeneralSecurityException] for a wrong key, a changed byte or another entry's name. */
    fun open(name: String, sealed: ByteArray): ByteArray {
        if (sealed.size < NONCE_BYTES + TAG_BITS / 8) throw GeneralSecurityException("vault entry too short")
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(TAG_BITS, sealed.copyOfRange(0, NONCE_BYTES)))
        cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
        return cipher.doFinal(sealed, NONCE_BYTES, sealed.size - NONCE_BYTES)
    }

    private companion object {
        const val TRANSFORM = "AES/GCM/NoPadding"
        const val NONCE_BYTES = 12
        const val TAG_BITS = 128
    }
}
