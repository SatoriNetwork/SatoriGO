package com.satori.wallet

import java.nio.ByteBuffer
import java.security.PrivateKey
import java.security.PublicKey
import java.security.spec.MGF1ParameterSpec
import javax.crypto.BadPaddingException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.OAEPParameterSpec
import javax.crypto.spec.PSource
import javax.crypto.spec.SecretKeySpec

/**
 * The passwords saved for fingerprint or face unlock, as the iPhone keeps them in the Keychain
 * under `biometryCurrentSet`: readable only after the phone has recognised the user, and not at
 * all once another finger or face is enrolled.
 *
 * Each password is sealed with a fresh AES key ([VaultCrypto]), and that key is wrapped with the
 * PUBLIC half of an RSA pair whose private half lives in the Android Keystore and can be used only
 * with a fingerprint or face ([BiometricKey]). Saving needs no prompt, because a public key is not
 * restricted: the password is saved silently after each unlock, as on iOS. Reading needs the
 * private half, so it needs the prompt: [unwrapCipher] is the cipher the prompt authorises, and
 * [open] finishes the read with it. A wrapped key, not the password itself, goes through RSA so a
 * password of any length fits.
 *
 * File: two bytes (the wrapped key's length), the wrapped key, the sealed password.
 */
class BiometricVault(private val blobs: BlobFiles, private val publicKey: (slot: String) -> PublicKey) {
    fun save(name: String, password: String) {
        val dataKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val wrapper = Cipher.getInstance(TRANSFORM).apply { init(Cipher.ENCRYPT_MODE, publicKey(name), OAEP) }
        val wrapped = wrapper.doFinal(dataKey.encoded)
        val sealed = VaultCrypto { dataKey }.seal(name, password.toByteArray(Charsets.UTF_8))
        blobs.write(name, ByteBuffer.allocate(2 + wrapped.size + sealed.size).putShort(wrapped.size.toShort()).put(wrapped).put(sealed).array())
    }

    /** Whether a password is saved. Needs nothing from the user. */
    fun has(name: String): Boolean = blobs.has(name)

    /** What is stored under [name], to hand to [open] once the user is recognised; null when nothing is. */
    fun blob(name: String): ByteArray? = blobs.read(name)

    /** The password in [blob], opened with [unwrapped]: the cipher from [unwrapCipher] after the prompt accepted it. */
    fun open(name: String, blob: ByteArray, unwrapped: Cipher): String {
        if (blob.size < 2) throw BadPaddingException("saved password too short")
        val wrappedSize = ByteBuffer.wrap(blob).short.toInt() and 0xffff
        if (blob.size < 2 + wrappedSize) throw BadPaddingException("saved password too short")
        val dataKey = unwrapped.doFinal(blob, 2, wrappedSize)
        val plain = VaultCrypto { SecretKeySpec(dataKey, "AES") }.open(name, blob.copyOfRange(2 + wrappedSize, blob.size))
        return String(plain, Charsets.UTF_8)
    }

    /**
     * Forgets the saved password of every wallet but those whose slot is in [kept]: a wallet that is gone, or
     * moved to the app password, has none of its own. The app's is not a wallet's, and stays.
     */
    fun keepWallets(kept: Collection<String>) = blobs.keys().filter { it.startsWith("wallet:") && it !in kept }.forEach(blobs::remove)

    fun removeAll() = blobs.keys().forEach(blobs::remove)

    companion object {
        private const val TRANSFORM = "RSA/ECB/OAEPWithSHA-256AndMGF1Padding"

        // The Keystore does OAEP with SHA-256 and an MGF1 of SHA-1 only (before Android 14), so both
        // halves are told so; the public half would otherwise pick MGF1 with SHA-256.
        private val OAEP = OAEPParameterSpec("SHA-256", "MGF1", MGF1ParameterSpec.SHA1, PSource.PSpecified.DEFAULT)

        /** A cipher ready to unwrap, initialised with the private half of the pair. */
        fun unwrapCipher(privateKey: PrivateKey): Cipher =
            Cipher.getInstance(TRANSFORM).apply { init(Cipher.DECRYPT_MODE, privateKey, OAEP) }
    }
}
