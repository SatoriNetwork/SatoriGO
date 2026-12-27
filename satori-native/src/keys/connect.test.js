// What the chain module signs with, when a wallet is given to it: the site's test of it, with its own stand-in wallet.
import { expect, test } from 'vitest';
import { connectedWallet, SATORI_GO } from './connect.js';

const ADDRESS = `0x${'a'.repeat(40)}`;

test('connectedWallet: what the chain module signs with; its account asked for before each signature', async () => {
  const calls = [];
  let accounts = [ADDRESS];
  const provider = { request: async ({ method }) => { calls.push(method); return method === 'eth_requestAccounts' ? accounts : 'done'; } };
  const w = connectedWallet({ address: ADDRESS, name: 'TestWallet', provider });
  expect(w).toMatchObject({ evmAddress: expect.stringMatching(/^0x[0-9a-fA-F]{40}$/), name: 'TestWallet', connected: true, locked: false });
  await w.provider.request({ method: 'eth_chainId' });
  expect(calls).toEqual(['eth_chainId']); // a read: nothing asked first
  expect(await w.provider.request({ method: 'personal_sign', params: ['0x00', ADDRESS] })).toBe('done');
  expect(calls).toEqual(['eth_chainId', 'eth_requestAccounts', 'personal_sign']);
  accounts = [`0x${'b'.repeat(40)}`];
  await expect(w.provider.request({ method: 'eth_sendTransaction', params: [] }))
    .rejects.toThrow(`TestWallet is on another account: choose ${ADDRESS} in it, then try again.`);
  expect(SATORI_GO).toBe('io.satorinet.go');
});
