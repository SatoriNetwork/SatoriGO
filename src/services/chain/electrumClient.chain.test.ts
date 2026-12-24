import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { checkElectrumServer, ELECTRUM_NOT_CONNECTED, WssElectrumClient } from './electrumClient';
import { ELECTRUM_METHODS, gatewayElectrumEndpoint, setElectrumServers, type ElectrumEndpoint } from './network';
import { networkFor, type ChainId } from './chainParams';
import { headerAfter } from '../../test/electrumChain';

// A server is read from, and sent through, only once it has shown it holds the wallet's chain.

// Each chain's first block, as its own source writes it and its servers hold it (asked of them 2026-12-24).
const BTC = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';
const GENESIS: Partial<Record<ChainId, string>> = {
  'evrmore-mainnet': '0000007b11d0481b2420a7c656ef76775d54ab5b29ee7ea250bc768535693b05',
  'evrmore-testnet': '00000044bc03f8460e64bc07b080f4929b1cb96fda46b8bd806e57bfb9db82f4',
  'ravencoin-mainnet': '0000006b444bc2f2ffe627be9d9e7e7a0730000870ef6eb6da46c8eae389df90',
  'bitcoin-mainnet': BTC,
  'bitcoinblake2b-mainnet': BTC,
  'litecoin-mainnet': '12a765e31ffd4059bada1e25190f6e98c99d9714d334efa41a195a7e7e04bfe2',
  'dogecoin-mainnet': '1a91e3dace36e2be3bf030a65679fe821aa1d6ef92e7c9902eb318182c355691',
  'bitcoingold-mainnet': '0000000d1c5a497963a46c0348cb4346779c52d9e1d7cc8b5efb1be0a4a0f964',
  'wojakcoin-mainnet': '000000004536a4f8fa9d88f0001ca9f9825f8d9fd3ba6383a2f030c0427bf085',
  'neoxa-mainnet': '0000000a50fdaaf22f1c98b8c61559e15ab2269249aa1fb20683180703cdbf07',
  'xfer-mainnet': '7c790cdb7a233c020cb71346082709a185eb6577643a327349112d425a712beb',
  'blockzero-mainnet': '44c1a8c852b3eda21966e1ddb6b0807e22488dffe8a270bf24bf1fa2d66c13bd',
};
/** Block 961632, where Bitcoin and Bitcoin BLAKE2b part. */
const SPLIT: Partial<Record<ChainId, string>> = {
  'bitcoin-mainnet': '00000000000000000000d1e01392faa65ceeaed307f0a3159144b84146ff24ba',
  'bitcoinblake2b-mainnet': '0000000000000000000169eb6f811ddbd0daf343af7b62180cdb13e7c78dbc16',
};
const CHAINS = Object.keys(GENESIS) as ChainId[];

/** 'dead' never opens; 'error' answers the chain question with an error; 'mute' not at all. */
type Kind = ChainId | 'dead' | 'error' | 'mute';
let servers: Record<string, Kind> = {};
/** Every method each server was asked, in order. */
let asked: Record<string, string[]> = {};
/** While true, the chain question waits for `release()`. */
let hold = false;
let held: Array<() => void> = [];
/** Reads a server closes the socket on, once each. */
let dropOn = '';

class Server {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: ((e: unknown) => void) | null = null;
  private readonly host: string;
  constructor(url: string) {
    this.host = new URL(url).host.split(':')[0] + new URL(url).pathname.replace(/\/$/, '');
    setTimeout(() => {
      if (servers[this.host] === 'dead') {
        this.readyState = 3;
        this.onerror?.({});
        return;
      }
      this.readyState = 1;
      this.onopen?.({});
    });
  }
  send(data: string): void {
    const { id, method, params } = JSON.parse(data);
    (asked[this.host] ??= []).push(method);
    const kind = servers[this.host];
    const reply = (body: object) => setTimeout(() => this.onmessage?.({ data: JSON.stringify({ id, ...body }) }));
    if (method === dropOn) {
      dropOn = '';
      setTimeout(() => this.onclose?.({}));
    } else if (method === 'server.version') reply({ result: ['ElectrumX', '1.6'] });
    else if (method === 'server.features') reply({ result: { genesis_hash: '0'.repeat(64) } });
    else if (method === 'blockchain.block.header') {
      if (kind === 'mute') return;
      if (kind === 'error') return void reply({ error: { code: 1, message: 'unknown method' } });
      const chain = kind as ChainId;
      const before = params[0] === 1 ? GENESIS[chain]! : (SPLIT[chain] ?? GENESIS[chain]!);
      const answer = () => reply({ result: headerAfter(before) });
      if (hold) held.push(answer);
      else answer();
    } else if (method === 'blockchain.headers.subscribe') reply({ result: { height: 5 } });
    else reply({ result: [] });
  }
  close(): void {
    this.readyState = 3;
  }
}
const impl = Server as unknown as typeof WebSocket;

const at = (host: string): ElectrumEndpoint => ({ host, wssPort: 50004, sslPort: 50002, network: 'mainnet' });
const client = (chainId: ChainId, pool: ElectrumEndpoint[]) =>
  new WssElectrumClient(pool, { chainId, WebSocketImpl: impl, connectTimeoutMs: 300, requestTimeoutMs: 300 });

/** Every method that reads the wallet's coins or sends them. */
const COINS = [ELECTRUM_METHODS.getBalance, ELECTRUM_METHODS.getHistory, ELECTRUM_METHODS.listUnspent, ELECTRUM_METHODS.txBroadcast];

async function nothingGoesTo(c: WssElectrumClient, host: string): Promise<void> {
  await expect(c.connect()).rejects.toThrow(/All Electrum servers failed/);
  for (const method of COINS) await expect(c.request(method, ['00'])).rejects.toThrow(ELECTRUM_NOT_CONNECTED);
  expect((asked[host] ?? []).filter((m) => (COINS as string[]).includes(m))).toEqual([]);
}

beforeEach(() => {
  servers = {};
  asked = {};
  hold = false;
  held = [];
  dropOn = '';
});

describe("a server of the wallet's own chain", () => {
  it.each(CHAINS)('is read and sent through: %s', async (chain) => {
    servers = { 'own.example': chain };
    const c = client(chain, [at('own.example')]);
    await c.connect();
    for (const method of COINS) await expect(c.request(method, ['00'])).resolves.toEqual([]);
    c.close();
  });
});

describe('a server of another chain', () => {
  const PAIRS: Array<[ChainId, ChainId]> = [
    ['ravencoin-mainnet', 'evrmore-mainnet'],
    ['evrmore-mainnet', 'ravencoin-mainnet'],
    ['bitcoin-mainnet', 'bitcoinblake2b-mainnet'],
    ['bitcoinblake2b-mainnet', 'bitcoin-mainnet'],
    ...CHAINS.filter((c) => c !== 'evrmore-mainnet' && c !== 'ravencoin-mainnet').map((c): [ChainId, ChainId] => [c, 'evrmore-mainnet']),
  ];
  it.each(PAIRS)('%s is never asked for coins of, or sent through, a %s server', async (wallet, other) => {
    servers = { 'other.example': other };
    await nothingGoesTo(client(wallet, [at('other.example')]), 'other.example');
  });

  it('is passed over for the next one in the list', async () => {
    servers = { 'evr.example': 'evrmore-mainnet', 'rvn.example': 'ravencoin-mainnet' };
    const c = client('ravencoin-mainnet', [at('evr.example'), at('rvn.example')]);
    await c.connect();
    expect(c.endpoint()).toBe('wss://rvn.example:50004');
    c.close();
  });

  it('with the gateway cut, is what is left and is still not used', async () => {
    const bridge = gatewayElectrumEndpoint('rvn', 'https://gw.example', 't')!;
    servers = { 'gw.example/electrum/rvn': 'dead', 'evr.example': 'evrmore-mainnet' };
    await nothingGoesTo(client('ravencoin-mainnet', [bridge, at('evr.example')]), 'evr.example');
  });

  it('gets no read while the question is still out', async () => {
    servers = { 'evr.example': 'evrmore-mainnet' };
    hold = true;
    const c = client('ravencoin-mainnet', [at('evr.example')]);
    const first = c.connect();
    const failed = expect(first).rejects.toThrow(/All Electrum servers failed/);
    while (held.length === 0) await new Promise((r) => setTimeout(r, 1));
    // The socket is open: a second reader must neither be told it is connected nor get a request out.
    expect(c.isConnected()).toBe(false);
    const second = expect(c.connect().then(() => c.request(ELECTRUM_METHODS.getBalance, ['00']))).rejects.toThrow();
    await expect(c.request(ELECTRUM_METHODS.getHistory, ['00'])).rejects.toThrow(ELECTRUM_NOT_CONNECTED);
    held.forEach((answer) => answer());
    await failed;
    await second;
    expect(asked['evr.example']).toEqual([ELECTRUM_METHODS.version, ELECTRUM_METHODS.blockHeader]);
  });
});

describe('a server that does not answer the question', () => {
  // As Electrum's own client: one that answers with an error, or not at all, is not used.
  it.each(['error', 'mute'] as const)('is not used: %s', async (kind) => {
    servers = { 'quiet.example': kind };
    await nothingGoesTo(client('ravencoin-mainnet', [at('quiet.example')]), 'quiet.example');
  });
});

describe('a read asked again alone', () => {
  afterEach(() => setElectrumServers(null, 'ravencoin-mainnet'));

  it('is checked against the chain the client was turned to', async () => {
    servers = { 'rvn.example': 'ravencoin-mainnet', 'network.satorigo.app/electrum/rvn': 'dead' };
    setElectrumServers([at('rvn.example')], 'ravencoin-mainnet');
    const c = new WssElectrumClient(undefined, { chainId: 'evrmore-mainnet', WebSocketImpl: impl, connectTimeoutMs: 300 });
    c.setPoolChain('ravencoin-mainnet');
    await c.connect();
    // The server closes on the first ask, so it is asked again on a connection of its own.
    dropOn = ELECTRUM_METHODS.getHistory;
    await expect(c.request(ELECTRUM_METHODS.getHistory, ['00'])).resolves.toEqual([]);
    c.close();
  });
});

describe("a server's health check", () => {
  it('says a server of another chain is one, and never online', async () => {
    servers = { 'evr.example': 'evrmore-mainnet' };
    const real = globalThis.WebSocket;
    globalThis.WebSocket = impl;
    try {
      expect(await checkElectrumServer('wss://evr.example:50004', { chainId: 'ravencoin-mainnet' })).toEqual({
        online: false,
        otherChain: true,
      });
      expect(await checkElectrumServer('wss://evr.example:50004', { chainId: 'mainnet' })).toMatchObject({
        online: true,
        height: 5,
      });
    } finally {
      globalThis.WebSocket = real;
    }
  });
});

it("every chain's hash is the one its own source writes", () => {
  for (const chain of CHAINS) {
    expect([chain, networkFor(chain).genesisHash]).toEqual([chain, GENESIS[chain]]);
    expect([chain, networkFor(chain).splitBlock?.hash]).toEqual([chain, SPLIT[chain]]);
  }
});
