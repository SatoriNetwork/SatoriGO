package com.satori.wallet.phonedata

/**
 * What the screen's asks come to (the plugin's methods, without Android): the status after, or the
 * words the screen says for what did not happen. Nothing is thrown, as from a full disk: Capacitor
 * throws it on, and the app is gone.
 *
 * @param run starts the service when it may run
 * @param end ends the service
 */
class PhoneDataAnswers(
    private val data: PhoneData,
    private val abilities: () -> Abilities,
    private val run: () -> Unit,
    private val end: () -> Unit,
) {
    /** Where a code sends to, for the screen to ask about before [pair]: nothing is kept. */
    fun hostOf(code: String): Result<String> = runCatching { readPairing(code).host }

    fun pair(code: String) = ask("Could not keep the code on this phone") {
        data.pair(code)
        run()
    }

    fun start(): Result<Status> {
        if (data.neuron() == null) return refused("Scan your neuron's code first")
        return ask("Could not turn it on. Check the phone's free space, then try again.") {
            data.on = true
            run()
        }
    }

    /** The switch first: while it cannot be turned off it reads on, and the sending goes on. */
    fun stop() = ask("Could not turn it off. It is still on. Try again.") {
        data.on = false
        end()
    }

    fun forget() = ask("Could not forget this neuron: its code is still on this phone. Try again.") {
        try {
            data.forget()
        } finally {
            // Also after a forget that failed part way: with the switch off the service is over.
            if (!data.on) end()
        }
    }

    fun status(): Result<Status> = try {
        Result.success(data.status(abilities()))
    } catch (e: Exception) {
        refused("Could not read the phone data on this phone.")
    }

    private fun ask(failed: String, act: () -> Unit): Result<Status> {
        try {
            act()
        } catch (e: PairingException) {
            return Result.failure(e)
        } catch (e: Exception) {
            return refused(failed)
        }
        return status()
    }

    private fun refused(words: String): Result<Status> = Result.failure(Exception(words))
}
