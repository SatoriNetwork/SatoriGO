// Why a wallet cannot be added on a network (cannotAdd.ts): the rule, and that enableChain answers by it.
import { describe, expect, it, vi } from 'vitest';
import { fresh } from '../test/wordsStore';
import type { WalletFamily } from '../services/chain/engine';
import type { WalletSummary } from '../services/chain/liveWallet';
import { whyCannotAdd } from './cannotAdd';
import { liveService } from './liveStore';

vi.mock('../services/chain/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chain/engine')>();
  return {
    ...actual,
    loadEvmModules: async () => await import('../services/chain/evm'),
    loadMoneroModules: async () => ({ ...(await import('../services/chain/monero')), deleteMoneroCache: async () => {}, deleteAllMoneroCaches: async () => {} }),
  };
});
vi.mock('../services/gateway', () => ({
  GATEWAY_URL: 'https://gw.test',
  HAS_GATEWAY: true,
  GATEWAY_CLIENT_TOKEN: 'sgw_test',
  gatewayUrl: () => 'https://gw.test',
  gatewayHeaders: () => ({}),
}));

const WORDS_ONLY = 'This wallet was imported from 25 Monero words, which work on Monero only.';
const NEB_ONLY = 'This wallet was imported from a NEB key, which works on NEB only.';
const phraseOnly = (name: string) => `${name} can only be added to a wallet made from a recovery phrase.`;
const NEB_PHRASE = `${phraseOnly('NEB')} To use a NEB key, import it as a new wallet.`;

const NETWORKS: { family: WalletFamily; displayName: string }[] = [
  { family: 'utxo', displayName: 'Bitcoin' },
  { family: 'evm', displayName: 'Base' },
  { family: 'monero', displayName: 'Monero' },
  { family: 'zcash', displayName: 'Zcash' },
  { family: 'substrate', displayName: 'Bittensor' },
  { family: 'neb', displayName: 'NEB' },
];
const why = (wallet: Partial<WalletSummary>) => NETWORKS.map((to) => whyCannotAdd(wallet as WalletSummary, to));

describe('the rule, by what the wallet was made of', () => {
  it.each(NETWORKS)('a recovery phrase showing $displayName can be added anywhere', ({ family }) => {
    expect(why({ kind: 'seed', family, ...(family === 'monero' ? { moneroKeySource: 'phrase' as const } : {}) })).toEqual(NETWORKS.map(() => null));
  });

  it('25 Monero words work on Monero only', () => {
    expect(why({ kind: 'seed', family: 'monero', moneroKeySource: 'words' })).toEqual([WORDS_ONLY, WORDS_ONLY, null, WORDS_ONLY, WORDS_ONLY, WORDS_ONLY]);
  });

  it('a NEB key works on NEB only', () => {
    expect(why({ kind: 'pk', family: 'neb' })).toEqual([NEB_ONLY, NEB_ONLY, NEB_ONLY, NEB_ONLY, NEB_ONLY, null]);
  });

  it.each(['utxo', 'evm'] as const)('a single %s key is added on coins and EVM, and nowhere else', (family) => {
    expect(why({ kind: 'pk', family })).toEqual([null, null, phraseOnly('Monero'), phraseOnly('Zcash'), phraseOnly('Bittensor'), NEB_PHRASE]);
  });
});

/** A spend key and its 25 words, as liveWallet.seedId.test.ts has them: never to be funded. */
const WORDS_25 =
  'subtly emerge cucumber wield jester neutral echo guide problems hiding necklace tapestry offend tell erase ugly envy turnip click iguana pebbles idols listen nail cucumber';
/** The curve's first key, never to be funded. */
const KEY = '0'.repeat(63) + '1';

describe('enableChain answers by it, and makes nothing', () => {
  type S = Awaited<ReturnType<typeof fresh>>;
  const inHand: [string, (s: S) => Promise<unknown>, string, string][] = [
    ['25 Monero words', async (s) => { const added = await liveService().importMoneroWallet(WORDS_25, 3_700_000, undefined, 'its own password'); await s().openAddedMoneroWallet(added.id); }, 'evm:base', WORDS_ONLY],
    ['a NEB key', (s) => s().importNebKeyWallet(KEY, ''), 'mainnet', NEB_ONLY],
    ['a single key', (s) => s().importPrivateKeyWallet(KEY, '', 'Key', 'mainnet'), 'zec:mainnet', phraseOnly('Zcash')],
  ];

  it.each(inHand)('%s', async (_what, make, chain, sentence) => {
    const s = await fresh();
    await make(s);
    await s().loadWallets();
    expect(await s().enableChain(chain, '')).toEqual({ ok: false, error: sentence });
    await s().loadWallets();
    expect(s().wallets).toHaveLength(1);
  }, 60_000);
});
