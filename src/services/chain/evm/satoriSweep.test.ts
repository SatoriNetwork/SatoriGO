// The sweep's calldata, the key at an Evrmore path, and the one signature that key ever makes.

import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as secp256k1 from '@noble/secp256k1';
import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { bytesToHex } from '@noble/hashes/utils';

vi.mock('../engine', async (original) => ({
  ...(await original<typeof import('../engine')>()),
  loadEvmModules: async () => import('./index'),
}));

import * as typed from './typedData';
import { SATORI_BASE_TOKEN } from '../../assetNotes';
import { MemoryStorageAdapter, setStorageForTests } from '../../storage';
import type { ElectrumClient } from '../electrumTypes';
import { LiveWalletService } from '../liveWallet';
import { selector } from './erc20';
import { evrmoreAddressesAsEvm, evrmoreKeyAsEvmAt, publicKeyToEvmAddress } from './keys';
import {
  SATORI_SWEEP_SELECTORS,
  encodeClaimAirdropForMany,
  encodePermitNonces,
  encodeSatoriPermit,
  encodeTransferFrom,
  satoriPermitTypedData,
  type SatoriPermit,
} from './satoriSweep';

const A = `0x${'a1'.repeat(20)}`;
const B = `0x${'b2'.repeat(20)}`;
const word = (hex: string) => hex.padStart(64, '0');

describe('calldata', () => {
  it('names the functions the contracts have', () => {
    expect(SATORI_SWEEP_SELECTORS).toEqual({
      claimAirdropForMany: selector('claimAirdropForMany(address[])'),
      permit: selector('permit(address,address,uint256,uint256,uint8,bytes32,bytes32)'),
      transferFrom: selector('transferFrom(address,address,uint256)'),
      nonces: selector('nonces(address)'),
      hasParticipated: selector('hasParticipated(address)'),
      getCurrentBlockTimestamp: selector('getCurrentBlockTimestamp()'),
    });
  });

  it('puts every argument in its place', () => {
    const [a, b] = [word(A.slice(2)), word(B.slice(2))];
    expect(bytesToHex(encodeClaimAirdropForMany([A, B]))).toBe(`e4174832${word('20')}${word('2')}${a}${b}`);
    expect(bytesToHex(encodeTransferFrom(A, B, 255n))).toBe(`23b872dd${a}${b}${word('ff')}`);
    expect(encodePermitNonces(A)).toBe(`0x7ecebe00${a}`);
    const permit = { owner: A, value: 5n, nonce: 9n, deadline: 16n };
    const [r, s] = ['c3'.repeat(32), 'd4'.repeat(32)];
    expect(bytesToHex(encodeSatoriPermit(B, permit, `0x${r}${s}1c`))).toBe(`d505accf${a}${b}${word('5')}${word('10')}${word('1c')}${r}${s}`);
    expect(() => encodeSatoriPermit(B, permit, `0x${r}${s}`)).toThrow(/signature/);
  });

  it("signs for the token's own domain, as the token on Base has it", () => {
    const { types, domain } = satoriPermitTypedData(B, { owner: A, value: 1n, nonce: 0n, deadline: 1n });
    expect(domain).toEqual({ name: 'Satori', version: '1', chainId: 8453, verifyingContract: SATORI_BASE_TOKEN });
    // DOMAIN_SEPARATOR() read from the token on Base, 2026-12-23.
    expect(bytesToHex(typed.hashStruct('EIP712Domain', domain, types))).toBe('151fc158fd83db778d21740b9d22f4a1e8e456748539875ddd72f77ffac7aa8b');
  });
});

describe('the key at an Evrmore path', () => {
  const seed = mnemonicToSeedSync(generateMnemonic(wordlist));

  it.each([
    [0, 0, 0],
    [0, 1, 3],
    [2, 0, 41],
  ] as const)('is the key of that address: account %i, chain %i, index %i', (account, change, index) => {
    const [{ path, address }] = evrmoreAddressesAsEvm(seed, account, change, index, 1);
    const key = evrmoreKeyAsEvmAt(seed, path);
    expect(bytesToHex(key.privateKey)).toBe(bytesToHex(HDKey.fromMasterSeed(seed).derive(path).privateKey!));
    expect(key.address).toBe(address);
  });

  it.each(["m/44'/60'/0'/0/0", "m/44'/175'/0'/2/0", "m/44'/175'/0'/0", '', "m/44'/175'/0'/0/0/1"])('is no other key: %s', (path) => {
    expect(() => evrmoreKeyAsEvmAt(seed, path)).toThrow(/not the path/);
  });
});

describe('signSatoriPermit', () => {
  const words = generateMnemonic(wordlist);
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(words));
  const path = "m/44'/175'/0'/1/2";
  const owner = publicKeyToEvmAddress(root.derive(path).publicKey!);
  const permit: SatoriPermit = { owner, value: 7n, nonce: 3n, deadline: 99n };
  const storage = new MemoryStorageAdapter();
  let svc: LiveWalletService;

  beforeAll(async () => {
    setStorageForTests(storage);
    const offline = { connect: async () => {}, isConnected: () => false, endpoint: () => '', close: () => {}, request: async () => Promise.reject(new Error('offline')), setPoolChain: () => {} };
    svc = new LiveWalletService(offline as unknown as ElectrumClient);
    await svc.import(words, 'password123', 'mainnet', 'Base', '', { family: 'evm', evmChainKey: 'base' });
  });

  it("is that key's signature, and lets the open account and no other take it", () => {
    const signature = svc.signSatoriPermit(path, permit);
    const signer = (spender: string) =>
      publicKeyToEvmAddress(
        secp256k1.Signature.fromCompact(signature.slice(2, 130))
          .addRecoveryBit(parseInt(signature.slice(130), 16) - 27)
          .recoverPublicKey(typed.typedDataDigest(satoriPermitTypedData(spender, permit)))
          .toRawBytes(false),
      );
    expect(signer(svc.getAddress()!)).toBe(owner);
    expect(signer(B)).not.toBe(owner);
  });

  it('is refused when the key at that path is not the one reviewed', () => {
    const sign = vi.spyOn(typed, 'signTypedData');
    expect(() => svc.signSatoriPermit(path, { ...permit, owner: A })).toThrow(/Nothing was signed/);
    expect(sign).not.toHaveBeenCalled();
  });

  it('leaves the key nowhere: wiped, not stored, not logged', async () => {
    const secret = root.derive(path).privateKey!;
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    const nodes: HDKey[] = [];
    const deriveChild = HDKey.prototype.deriveChild;
    vi.spyOn(HDKey.prototype, 'deriveChild').mockImplementation(function (this: HDKey, i: number) {
      const node = deriveChild.call(this, i);
      nodes.push(node);
      return node;
    });
    const real = typed.signTypedData;
    const used: { key: Uint8Array; hex: string }[] = [];
    vi.spyOn(typed, 'signTypedData').mockImplementation((data, key) => {
      used.push({ key, hex: bytesToHex(key) });
      return real(data, key);
    });
    svc.signSatoriPermit(path, permit);
    expect(used.map((u) => u.hex)).toEqual([bytesToHex(secret)]);
    expect([...used[0].key].every((byte) => byte === 0)).toBe(true);
    // The open account's own nodes come from one call of derive(); ours are the last five.
    for (const node of nodes.slice(-5)) expect(node.privateKey).toBeNull();
    const hex = bytesToHex(secret);
    expect(JSON.stringify(await storage.get('liveWallets'))).not.toContain(hex);
    for (const log of logs) for (const call of log.mock.calls) expect(JSON.stringify(call)).not.toContain(hex);
    vi.restoreAllMocks();
  });

  it('is not made once the wallet is locked', () => {
    svc.lock();
    expect(() => svc.signSatoriPermit(path, permit)).toThrow(/locked/);
  });
});
