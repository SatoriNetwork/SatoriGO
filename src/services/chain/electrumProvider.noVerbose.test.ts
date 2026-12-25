// A server with no verbose transaction (electrs, the only kind some chains have)
// still answers for the bytes and the block headers, which is all a row needs.

import { describe, expect, it } from 'vitest';
import { ElectrumWalletDataProvider } from './electrumProvider';
import type { ElectrumClient } from './electrumTypes';
import { BITCOIN_BLAKE2B_MAINNET, RAVENCOIN_MAINNET } from './chainParams';
import { addressToScript, scriptToAddress } from './keys';
import { txid as txidOf } from './txBuilder';
import { bytesToHex } from '@noble/hashes/utils';

const REFUSAL = 'Electrum error: verbose transactions are currently unsupported (code -32603)';

// Published example addresses (BIP173 and the Bitcoin wiki).
const MINE = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const PAYER = '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2';

const le = (n: number, bytes: number) =>
  Array.from({ length: bytes }, (_, i) => (Math.floor(n / 256 ** i) % 256).toString(16).padStart(2, '0')).join('');
const reversed = (hex: string) => hex.match(/../g)!.reverse().join('');
const script = (address: string) => bytesToHex(addressToScript(address));

function raw(inputs: { txid: string; vout: number }[], outputs: { sats: number; to: string }[]): string {
  return [
    le(2, 4),
    le(inputs.length, 1),
    ...inputs.map((i) => reversed(i.txid) + le(i.vout, 4) + '00' + 'ffffffff'),
    le(outputs.length, 1),
    ...outputs.map((o) => le(o.sats, 8) + le(script(o.to).length / 2, 1) + script(o.to)),
    le(0, 4),
  ].join('');
}

// The payer's own coin, their payment to us, and our spend of it.
const funding = raw([{ txid: '0'.repeat(64), vout: 0xffffffff }], [{ sats: 5000, to: PAYER }]);
const receive = raw([{ txid: txidOf(funding), vout: 0 }], [{ sats: 1000, to: MINE }, { sats: 3900, to: PAYER }]);
const spend = raw([{ txid: txidOf(receive), vout: 0 }], [{ sats: 600, to: PAYER }, { sats: 300, to: MINE }]);
// A block's reward paid to us: its input names no transaction.
const reward = raw([{ txid: '0'.repeat(64), vout: 0xffffffff }], [{ sats: 5000, to: MINE }]);
const BYTES = new Map([funding, receive, spend, reward].map((hex) => [txidOf(hex), hex]));

const TIMES: Record<number, number> = { 855332: 1722762002, 855555: 1722893000 };
const header = (height: number) => '0'.repeat(136) + le(TIMES[height] ?? 0, 4) + '0'.repeat(16); // 0: no time

function providerOn(answer: (txid: string, verbose: boolean) => string, network = BITCOIN_BLAKE2B_MAINNET) {
  const asked: string[] = [];
  const client = {
    isConnected: () => true,
    connect: async () => {},
    request: async (method: string, params: unknown[]) => {
      asked.push(method);
      if (method === 'blockchain.block.header') return header(params[0] as number);
      return answer(params[0] as string, params[1] === true);
    },
  } as unknown as ElectrumClient;
  return { asked, provider: new ElectrumWalletDataProvider(client, { network }) };
}

const noVerbose = (txid: string, verbose: boolean) => {
  if (verbose) throw new Error(REFUSAL);
  const bytes = BYTES.get(txid);
  if (!bytes) throw new Error('Electrum error: missing transaction (code -32603)');
  return bytes;
};

describe('a server with no verbose transaction', () => {
  it('has its payments read from the bytes, each at the time of its own block', async () => {
    const { provider } = providerOn(noVerbose);
    // Newest first, as the cache asks: the receive is then already in hand,
    // read as the spend's coin, when it is asked for itself.
    const out = await provider.classifyTxHash(MINE, txidOf(spend), 855555);
    const into = await provider.classifyTxHash(MINE, txidOf(receive), 855332);

    expect(out).toMatchObject({
      asset: 'XBT', direction: 'out', amount: 0.000007, feeEvr: 0.000001,
      counterparty: PAYER, timestamp: 1722893000_000, status: 'confirmed',
    });
    expect(into).toMatchObject({
      asset: 'XBT', direction: 'in', amount: 0.00001, counterparty: PAYER, timestamp: 1722762002_000,
    });
  });

  it('has an unconfirmed payment read with no block asked for', async () => {
    const { provider, asked } = providerOn(noVerbose);
    const row = await provider.classifyTxHash(MINE, txidOf(receive), 0);
    expect(row).toMatchObject({ direction: 'in', amount: 0.00001, status: 'pending' });
    expect(asked).not.toContain('blockchain.block.header');
  });

  it('is not believed when the bytes are of another transaction', async () => {
    const { provider } = providerOn((_txid, verbose) => {
      if (verbose) throw new Error(REFUSAL);
      return funding;
    });
    await expect(provider.classifyTxHash(MINE, txidOf(receive), 855332)).rejects.toThrow('another transaction');
  });

  it('is told apart from a server that refuses for another reason', async () => {
    const { provider, asked } = providerOn(() => {
      throw new Error('Electrum error: missing transaction (code -32603)');
    });
    await expect(provider.classifyTxHash(MINE, txidOf(receive), 855332)).rejects.toThrow('missing transaction');
    expect(asked).toHaveLength(1);
  });

  it('is not read from the bytes on a chain with assets, whose amounts they are not read for', async () => {
    const { provider, asked } = providerOn(noVerbose, RAVENCOIN_MAINNET);
    await expect(provider.classifyTxHash(MINE, txidOf(receive), 855332)).rejects.toThrow(REFUSAL);
    expect(asked).toHaveLength(1);
  });

  it('dates no payment now when its block gives no time', async () => {
    const { provider } = providerOn(noVerbose);
    await expect(provider.classifyTxHash(MINE, txidOf(receive), 900000)).rejects.toThrow('the server gave no block time');
  });

  it('looks up no transaction for the input of a block reward', async () => {
    const { provider } = providerOn(noVerbose);
    const row = await provider.classifyTxHash(MINE, txidOf(reward), 855332);
    expect(row).toMatchObject({ direction: 'in', amount: 0.00005 });
  });
});

describe('scriptToAddress', () => {
  it('names the address of each standard output, and nothing else', () => {
    const published: [string, string][] = [
      ['76a91477bff20c60e522dfaa3350c39b030a5d004e839a88ac', PAYER],
      ['a914b472a266d0bd89c13706a4132ccfb16f7c3b9fcb87', '3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy'],
      ['0014751e76e8199196d454941c45d1b3a323f1433bd6', MINE],
      [
        '00201863143c14c5166804bd19203356da136c985678cd4d27a1b8c6329604903262',
        'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3',
      ],
      [
        '512079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798',
        'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0',
      ],
    ];
    for (const [hex, address] of published) expect(scriptToAddress(hex, BITCOIN_BLAKE2B_MAINNET)).toBe(address);
    expect(scriptToAddress('6a0568656c6c6f', BITCOIN_BLAKE2B_MAINNET)).toBeUndefined();
  });
});
