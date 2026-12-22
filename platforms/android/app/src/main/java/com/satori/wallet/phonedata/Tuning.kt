package com.satori.wallet.phonedata

/** The numbers of the phone data, in one place. */
object Tuning {
    /** A point after this far moved, and never sooner than this after the last one. */
    const val MOVE_METRES = 100f
    const val MOVE_INTERVAL_MS = 60_000L

    /**
     * Android hands a fix over up to a tenth of the asked interval early. One refused for that is
     * not offered again: the next comes a whole interval later, and half a walk's points were lost.
     */
    const val MOVE_EARLY_MS = MOVE_INTERVAL_MS / 10

    /** No new point for this long: the phone is still, and gets one careful fix for the stay. */
    const val STILL_AFTER_MS = 5 * 60_000L

    /** How long a careful fix is waited for. */
    const val FIX_WAIT_MS = 30_000L

    /** Points waiting at most; past it the oldest goes. */
    const val MAX_WAITING = 5_000

    /** At least this long from one post to the next (Ingest takes 120 a minute for a key). */
    const val SEND_GAP_MS = 1_000L

    /** After a post that could not be delivered: the first wait, doubled each time up to the longest. */
    const val RETRY_FIRST_MS = 30_000L
    const val RETRY_LONGEST_MS = 15 * 60_000L

    /** Connecting, and then waiting for the answer. */
    const val HTTP_TIMEOUT_MS = 15_000

    /** As much of an answer to a post as is read. */
    const val MAX_ANSWER_BYTES = 64 * 1024

    /** The CPU is kept awake at most this long for one post. */
    const val SEND_AWAKE_MS = 60_000L
}
