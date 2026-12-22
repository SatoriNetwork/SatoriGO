package com.satori.wallet.phonedata

import java.io.File

/** An entry's file name in a [com.satori.wallet.BlobFiles] folder. */
private fun hex(name: String) = name.toByteArray().joinToString("") { "%02x".format(it) }

/** A write of [name] fails, as on a full disk: its temporary file cannot be made. */
fun fullDisk(folder: File, name: String) {
    File(folder, hex(name) + ".tmp").mkdirs()
}

/** [name] is there, and can be neither read nor deleted. */
fun undeletable(folder: File, name: String) {
    val file = File(folder, hex(name))
    file.delete()
    File(file, "held").mkdirs()
}
