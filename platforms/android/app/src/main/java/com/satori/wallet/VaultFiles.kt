package com.satori.wallet

import java.io.File

/**
 * The vault's entries as sealed files in the app's private folder, one file per name.
 *
 * The rule the web side depends on (StringStore in src/platform/types.ts): a read that FAILS
 * throws. Only "nothing is stored under this name" answers null. Mistaking one for the other would
 * offer onboarding over a wallet that is still there.
 */
class VaultFiles(folder: File, private val crypto: VaultCrypto) {
    private val blobs = BlobFiles(folder)

    fun get(name: String): String? = blobs.read(name)?.let { String(crypto.open(name, it), Charsets.UTF_8) }

    fun set(name: String, value: String) = blobs.write(name, crypto.seal(name, value.toByteArray(Charsets.UTF_8)))

    fun remove(name: String) = blobs.remove(name)

    fun keys(): List<String> = blobs.keys()
}
