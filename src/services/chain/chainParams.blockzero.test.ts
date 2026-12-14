// Block Zero (BLOZ) chain registration: parameter provenance, address and key
// derivation, address validation against every other chain, the fee policy
// and the pool wiring.
//
// The expected address and WIF are built here from @scure/bip39, @scure/bip32,
// @noble/hashes and @scure/base driven directly (not through keys.ts), with the
// public BIP39 test phrase at m/84'/1112297306'/0'/c/i.

import { describe, expect, it } from 'vitest';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import { base58check, bech32 } from '@scure/base';
import { sha256 } from '@noble/hashes/sha256';
import { ripemd160 } from '@noble/hashes/ripemd160';
import {
  decodeSegwitAddress,
  decodeWif,
  deriveAddress,
  isP2pkhAddress,
  isSpendableAddress,
  isValidAddress,
  mnemonicToSeed,
  pubkeyToAddress,
  pubkeyToP2pkhAddress,
  wifVersionByte,
} from './keys';
import {
  BITCOIN_MAINNET,
  BITCOINGOLD_MAINNET,
  BITCOIN_BLAKE2B_MAINNET,
  BLOCKZERO_MAINNET,
  CHAIN_FEE_POLICIES,
  DOGECOIN_MAINNET,
  EVRMORE_MAINNET,
  EVRMORE_TESTNET,
  LITECOIN_MAINNET,
  NEOXA_MAINNET,
  RAVENCOIN_MAINNET,
  WOJAKCOIN_MAINNET,
  XFER_MAINNET,
  chainsShareDerivation,
  derivationPath,
  feePolicyFor,
  isNewChain,
  isYoungChain,
  networkFor,
  supportsAssets,
  supportsSegwit,
  supportsTaproot,
  type EvrmoreNetwork,
} from './chainParams';
import {
  buildBlozElectrumPool,
  electrumServersStorageKey,
  electrumWssUrl,
  gatewayElectrumUrl,
} from './network';

const b58c = base58check(sha256);

const TEST_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const PATH_0 = "m/84'/1112297306'/0'/0/0";

const OTHERS: readonly EvrmoreNetwork[] = [
  EVRMORE_MAINNET,
  EVRMORE_TESTNET,
  RAVENCOIN_MAINNET,
  BITCOINGOLD_MAINNET,
  LITECOIN_MAINNET,
  WOJAKCOIN_MAINNET,
  BITCOIN_MAINNET,
  DOGECOIN_MAINNET,
  NEOXA_MAINNET,
  BITCOIN_BLAKE2B_MAINNET,
  XFER_MAINNET,
];

/** The expected key at a path, built without keys.ts. */
function independentKey(path: string): { address: string; wif: string; h160: Uint8Array } {
  const root = HDKey.fromMasterSeed(mnemonicToSeedSync(TEST_MNEMONIC));
  const node = root.derive(path);
  const pub = node.publicKey as Uint8Array;
  const priv = node.privateKey as Uint8Array;
  const h160 = ripemd160(sha256(pub));
  const address = bech32.encode('bz', [0, ...bech32.toWords(h160)]);
  const wif = b58c.encode(Uint8Array.from([153, ...priv, 0x01]));
  return { address, wif, h160 };
}

describe('Block Zero parameters (Rexemre/blockzero-core v1.0.0-rc40 chainparams.cpp)', () => {
  it('carries the verified constants', () => {
    const net = BLOCKZERO_MAINNET;
    expect(net.id).toBe('mainnet');
    expect(net.chainId).toBe('blockzero-mainnet');
    expect(net.pubKeyHash).toBe(25);
    expect(net.scriptHash).toBe(85);
    expect(net.scriptHashLegacy).toBeUndefined();
    expect(net.wif).toBe(153);
    expect(net.coinType).toBe(1112297306);
    expect(net.bip32).toEqual({ public: 0x0488b21e, private: 0x0488ade4 });
    expect(net.messageStart).toBe(0xb1);
    expect(net.defaultPort).toBe(8210);
    expect(net.messageMagic).toBe('Bitcoin Signed Message:\n');
    expect(net.ticker).toBe('BLOZ');
    expect(net.decimals).toBe(8);
    expect(net.displayName).toBe('Block Zero');
    expect(net.homepage).toBe('https://bloz.org');
    expect(net.bech32Hrp).toBe('bz');
    expect(net.addressFormat).toBe('p2wpkh');
    expect(net.targetBlockSeconds).toBe(600);
  });

  it('has segwit and taproot, and no asset protocol', () => {
    expect(supportsSegwit(BLOCKZERO_MAINNET)).toBe(true);
    expect(supportsTaproot(BLOCKZERO_MAINNET)).toBe(true);
    expect(supportsAssets(BLOCKZERO_MAINNET)).toBe(false);
  });

  it('its coin type is the ASCII bytes of "BLOZ" and stays below the hardened bit', () => {
    expect(BLOCKZERO_MAINNET.coinType).toBe(0x424c4f5a);
    expect(BLOCKZERO_MAINNET.coinType).toBeLessThan(2 ** 31);
  });

  it('resolves by chain id and never falls through to Evrmore', () => {
    expect(networkFor('blockzero-mainnet')).toBe(BLOCKZERO_MAINNET);
    expect(networkFor('blockzero-mainnet')).not.toBe(EVRMORE_MAINNET);
  });

  it('is young and new', () => {
    expect(isYoungChain(BLOCKZERO_MAINNET)).toBe(true);
    expect(isNewChain(BLOCKZERO_MAINNET)).toBe(true);
  });

  it('shares its address bytes, WIF byte, hrp and coin type with no other chain here', () => {
    for (const other of OTHERS) {
      for (const b of [25, 85]) {
        expect(other.pubKeyHash).not.toBe(b);
        expect(other.scriptHash).not.toBe(b);
        expect(other.scriptHashLegacy ?? -1).not.toBe(b);
      }
      expect(other.wif).not.toBe(153);
      expect(other.bech32Hrp ?? '').not.toBe('bz');
      expect(other.coinType).not.toBe(1112297306);
      expect(chainsShareDerivation('blockzero-mainnet', other.chainId)).toBe(false);
      expect(chainsShareDerivation(other.chainId, 'blockzero-mainnet')).toBe(false);
    }
  });
});

describe('Block Zero addresses and keys', () => {
  it('uses BIP84 with coin type 1112297306', () => {
    expect(derivationPath(BLOCKZERO_MAINNET, 0, 0, 0)).toBe(PATH_0);
    expect(derivationPath(BLOCKZERO_MAINNET, 0, 1, 7)).toBe("m/84'/1112297306'/0'/1/7");
  });

  it('derives the independently computed receive address and WIF', async () => {
    const expected = independentKey(PATH_0);
    expect(expected.address.startsWith('bz1q')).toBe(true);
    const seed = await mnemonicToSeed(TEST_MNEMONIC);
    const first = deriveAddress(seed, BLOCKZERO_MAINNET, 0, 0, 0);
    expect(first.address).toBe(expected.address);
    expect(first.wif).toBe(expected.wif);
    expect(wifVersionByte(first.wif)).toBe(153);
    const { privateKey, compressed } = decodeWif(first.wif);
    expect(compressed).toBe(true);
    expect(privateKey).toEqual(first.privateKey);
    expect(pubkeyToAddress(first.publicKey, BLOCKZERO_MAINNET)).toBe(first.address);
    const decoded = decodeSegwitAddress(first.address);
    expect(decoded?.hrp).toBe('bz');
    expect(Array.from(decoded?.program ?? [])).toEqual(Array.from(expected.h160));
  });

  it('derives the next receive and the first change address the same way', async () => {
    const seed = await mnemonicToSeed(TEST_MNEMONIC);
    expect(deriveAddress(seed, BLOCKZERO_MAINNET, 0, 0, 1).address).toBe(
      independentKey("m/84'/1112297306'/0'/0/1").address,
    );
    expect(deriveAddress(seed, BLOCKZERO_MAINNET, 0, 1, 0).address).toBe(
      independentKey("m/84'/1112297306'/0'/1/0").address,
    );
  });

  it('accepts its own P2WPKH and P2PKH forms, and can pay both', () => {
    const { address, h160 } = independentKey(PATH_0);
    const legacy = b58c.encode(Uint8Array.from([25, ...h160]));
    expect(legacy.startsWith('B')).toBe(true);
    for (const addr of [address, legacy]) {
      expect(isValidAddress(addr, BLOCKZERO_MAINNET)).toBe(true);
      expect(isSpendableAddress(addr, BLOCKZERO_MAINNET)).toBe(true);
    }
    expect(isP2pkhAddress(legacy, BLOCKZERO_MAINNET)).toBe(true);
  });

  it('recognises its P2SH form but never pays it', () => {
    const { h160 } = independentKey(PATH_0);
    const p2sh = b58c.encode(Uint8Array.from([85, ...h160]));
    expect(p2sh.startsWith('b')).toBe(true);
    expect(isValidAddress(p2sh, BLOCKZERO_MAINNET)).toBe(true);
    expect(isSpendableAddress(p2sh, BLOCKZERO_MAINNET)).toBe(false);
  });

  it('is refused by every other chain, and refuses theirs', async () => {
    const seed = await mnemonicToSeed(TEST_MNEMONIC);
    const own = deriveAddress(seed, BLOCKZERO_MAINNET, 0, 0, 0);
    const ownLegacy = pubkeyToP2pkhAddress(own.publicKey, BLOCKZERO_MAINNET);
    for (const other of OTHERS) {
      expect(isValidAddress(own.address, other)).toBe(false);
      expect(isSpendableAddress(own.address, other)).toBe(false);
      expect(isValidAddress(ownLegacy, other)).toBe(false);
      expect(isSpendableAddress(ownLegacy, other)).toBe(false);
      const foreign = deriveAddress(seed, other, 0, 0, 0);
      expect(isValidAddress(foreign.address, BLOCKZERO_MAINNET)).toBe(false);
      expect(isSpendableAddress(foreign.address, BLOCKZERO_MAINNET)).toBe(false);
      const foreignLegacy = pubkeyToP2pkhAddress(foreign.publicKey, other);
      expect(isValidAddress(foreignLegacy, BLOCKZERO_MAINNET)).toBe(false);
    }
  });
});

describe('Block Zero fee policy', () => {
  it('takes the Bitcoin-shaped policy and stays bounded', () => {
    const policy = feePolicyFor(BLOCKZERO_MAINNET);
    expect(policy).toBe(CHAIN_FEE_POLICIES['blockzero-mainnet']);
    expect(policy.floorSatPerByte).toBe(1n);
    expect(policy.defaultSatPerByte).toBeGreaterThan(policy.floorSatPerByte);
    expect(policy.ceilingSatPerByte).toBe(500n);
    expect(policy.maxTxFeeSats).toBe(2_000_000n);
  });
});

describe('Block Zero Electrum pool: the gateway bridge alone', () => {
  it('is empty without a gateway and one bridge entry with one', () => {
    expect(buildBlozElectrumPool('', '')).toEqual([]);
    const pool = buildBlozElectrumPool('https://gw.example', 'tok');
    expect(pool).toHaveLength(1);
    expect(pool[0].gateway).toBe(true);
    expect(electrumWssUrl(pool[0])).toBe('wss://gw.example/electrum/bloz');
    expect(gatewayElectrumUrl('bloz', 'https://gw.example')).toBe('wss://gw.example/electrum/bloz');
  });

  it('keeps its saved servers in its own storage slot', () => {
    expect(electrumServersStorageKey('blockzero-mainnet')).toBe('electrumServers:blockzero-mainnet');
    expect(electrumServersStorageKey('blockzero-mainnet')).not.toBe(electrumServersStorageKey('bitcoingold-mainnet'));
    expect(electrumServersStorageKey('blockzero-mainnet')).not.toBe(electrumServersStorageKey());
  });
});
