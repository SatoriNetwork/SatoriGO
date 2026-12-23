// What the coin chains' servers really answer when asked for a txid nobody has. Each was read off
// the servers themselves on 2026-12-23, by the call the wallet makes (blockchain.transaction.get for
// a random 32-byte txid) through the wallet's own client, so each is the error's text as it is
// handed to saysNoSuchTransaction.
import { describe, it, expect } from 'vitest';
import { saysNoSuchTransaction } from './unansweredSend';

describe('a server asked for a txid it does not know', () => {
  it.each([
    [
      // Evrmore 1.12, Ravencoin 1.12, Neoxa 1.12, XFER 1.12, and 1.16.0 and 2.0.1 on Bitcoin,
      // Litecoin, Dogecoin, Bitcoin Gold, WojakCoin and Block Zero: the daemon's words, passed on.
      'ElectrumX',
      "Electrum error: daemon error: DaemonError({'code': -5, 'message': 'No such mempool or blockchain transaction. Use gettransaction for wallet transactions.'}) (code 2)",
    ],
    // Bitcoin BLAKE2b.
    ['mempool-electrs 3.4.0-dev', 'Electrum error: missing transaction (code -32603)'],
  ])('%s says so, and is read as no such transaction', (_server, words) => {
    expect(saysNoSuchTransaction(new Error(words))).toBe(true);
  });
});
