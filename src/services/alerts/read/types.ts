import type { AccountState, Reading } from '../rule';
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
  /** Every reader puts its first question to the server through this. A server
   *  that never answers it is not asked for the chain's other accounts this run. */
  first<T>(asked: Promise<T>): Promise<T>;
}

export type { AccountState };
