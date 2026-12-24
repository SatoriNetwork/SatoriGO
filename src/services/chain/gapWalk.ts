// BIP-44's gap rule over one chain of addresses, as the wallet's scan and the
// alerts both walk it. Which addresses a chain has and how one is asked about
// is the caller's.

export interface GapWalkResult {
  highestUsedIndex: number;
  endedOnGapLimit: boolean;
  /** Ended early: the connection is gone, or the caller said stop. */
  cut: boolean;
}

/** Walks from index 0 until `gap` empty addresses in a row, or past `last`.
 *  `ask`: true = has history, false = provably empty, null = could not be read.
 *  A read that failed is never "empty": it neither advances nor resets the gap. */
export async function walkGap(
  ask: (index: number) => boolean | null | Promise<boolean | null>,
  opts: {
    gap: number;
    last: number;
    /** Failed reads in a row that give the walk up. */
    failures: number;
    stopped: () => boolean;
    /** Each answer, in the addresses' order. */
    answered?: (used: boolean | null, highestUsedIndex: number, index: number) => void;
  },
): Promise<GapWalkResult> {
  let highestUsedIndex = -1;
  let consecutiveEmpty = 0;
  let consecutiveFailures = 0;
  let endedOnGapLimit = false;
  let cut = false;

  walk: for (let next = 0; next <= opts.last && !endedOnGapLimit; ) {
    if (opts.stopped()) {
      cut = true;
      break;
    }
    // Asked together: the addresses the gap rule must read whatever they
    // answer, as it cannot end before this many more empty ones.
    const first = next;
    next = Math.min(first + opts.gap - consecutiveEmpty, opts.last + 1);
    const indexes = Array.from({ length: next - first }, (_, i) => first + i);
    const answers = await Promise.all(indexes.map(ask));

    // The rule is applied in the addresses' order, whatever order they came in.
    for (const [i, used] of answers.entries()) {
      if (used === null) consecutiveFailures++;
      else consecutiveFailures = 0;

      if (used === true) {
        highestUsedIndex = indexes[i];
        consecutiveEmpty = 0;
      } else if (used === false) {
        consecutiveEmpty++;
      }
      // used === null deliberately touches neither gap counter.

      opts.answered?.(used, highestUsedIndex, indexes[i]);

      if (used === false && consecutiveEmpty >= opts.gap) endedOnGapLimit = true;
      if (used === null && consecutiveFailures >= opts.failures) {
        cut = true; // the connection is gone; keep whatever was proven before it died
        break walk;
      }
    }
    // Told to stop while those were out: what they brought is kept, and the walk is cut.
    if (opts.stopped()) cut = true;
  }
  return { highestUsedIndex, endedOnGapLimit, cut };
}
