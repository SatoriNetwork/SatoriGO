// The wallet's check of the section's requests (sectionAsk.ts) on what the section's logic really sends: every button's
// request, as viem builds it on Base, kept in satori-native/test/fixtures/sectionAsks.json. The section's own tests hold
// that file to its logic (satori-native/src/asks.test.js and app.test.js), so a change on either side that would block a
// button fails. Both keys in the file were made for the test.
import { describe, expect, it, vi } from 'vitest';
import kept from '../../../satori-native/test/fixtures/sectionAsks.json';
import { linkMessage } from '../../../satori-native/src/keys/link.js';
import type { NativeSatoriKeys, NativeSatoriSection, SatoriSectionAnswer } from '../../platform/types';
import * as evm from '../chain/evm';
import { sectionAsk } from './sectionAsk';

// The app is built with the EVM engine; tests are not unless they say so.
vi.mock('../chain/engine', async (original) => ({
  ...(await original<typeof import('../chain/engine')>()),
  loadEvmModules: async () => import('../chain/evm'),
}));

interface Asked {
  account: string;
  method: string;
  params: unknown[];
  /** viem's digest of typed data. */
  digest?: string;
}

/** The address of a key in the file, as the wallet writes it (turnOn.ts signs the link with these). */
const addressOf = (key: string) => evm.privateKeyToEvmKey(Uint8Array.from(Buffer.from(key.slice(2), 'hex'))).address;
const ME = addressOf(kept.keys.wallet);
const stored = linkMessage({ alias: addressOf(kept.keys.alias), wallet: ME, issued: 1_700_000_000 });
const keys = { list: async () => [ME.toLowerCase()], link: async () => stored } as unknown as NativeSatoriKeys;
const wallets = () => [{ id: 'w1', family: 'evm', address: ME }];

const buttons = Object.entries(kept.asks as Record<string, Asked[]>);

describe('every request the section sends', () => {
  it('covers the buttons', () => {
    const names = buttons.map(([name]) => name);
    for (const name of ['link', 'stake', 'unstake', 'vote', 'vote by approve', 'claim', 'game by hand', 'take back', 'grace',
      'payout', 'safe propose', 'safe sign', 'safe execute']) expect(names).toContain(name);
    for (const kind of ['role ', 'admin ', 'dev fee ']) expect(names.some((n) => n.startsWith(kind))).toBe(true);
  });

  it.each(buttons)('%s: passes the check for its account, and the Sign screen reads it', async (_name, asks) => {
    for (const { account, method, params, digest } of asks) {
      const said: SatoriSectionAnswer[] = [];
      const section = { answer: async (a: SatoriSectionAnswer) => void said.push(a) } as unknown as NativeSatoriSection;
      const passed = await sectionAsk({ id: 7, account, method, params: JSON.stringify(params) }, section, keys, wallets);
      expect(said).toEqual([]);
      expect(passed?.account).toBe(ME);
      if (method === 'eth_sendTransaction') {
        // the screen refuses calldata under a token call's selector that is not that call
        const { data } = params[0] as { data: string };
        expect(() => evm.decodeDappCall(Uint8Array.from(Buffer.from(data.slice(2), 'hex')))).not.toThrow();
      }
      // the screen signs what the contract will check the signature against
      if (digest) expect(`0x${Buffer.from(evm.typedDataDigest(evm.parseTypedData(params[1]))).toString('hex')}`).toBe(digest);
    }
  });
});
