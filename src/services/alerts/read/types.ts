import type { Reading } from '../rule';
import type { ChainWords } from '../words';

export interface Read {
  reading: Reading;
  words: ChainWords;
}

export interface ReadContext {
  /** Past this time no more details are asked for: they stay for the next run. */
  deadline: number;
  /** Aborted when the account is given up on. */
  signal: AbortSignal;
  /** Every reader puts its first question to the server through this. Where two
   *  accounts in a row get no answer to it, the chain's others are not asked this run. */
  first<T>(asked: Promise<T>): Promise<T>;
}
