// The Satori page's requests as the app answers them (pageBridge.ts): what is
// answered at once, what waits for the person, and what their answer does.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStorageAdapter, getStorage, setStorageForTests } from '../storage';
import { EVM_CHAINS, evmChainIdHex } from '../chain/evm';
import { handleEvmDappRequest } from '../../background/evmDapp';
import { createPageBridge, type PageBridge } from './pageBridge';

const rpcCall = vi.fn();

// The real engine, with the read provider faked (no network in unit tests).
vi.mock('#worker-evm', async () => {
  const real = await import('../chain/evm');
  return { loadWorkerEvm: async () => ({ ...real, createEvmProvider: () => ({ rpc: { call: rpcCall } }) }) };
});

const ORIGIN = 'https://app.satorinet.io';
const ADDR = '0x1111111111111111111111111111111111111111';
const ADDR2 = '0x2222222222222222222222222222222222222222';
const OTHER = EVM_CHAINS.find((c) => c.key !== 'base')!;

let send: ReturnType<typeof vi.fn>;
let bridge: PageBridge;
/** The wallet as it is open in the app, and what it was asked to derive. */
let unlocked: boolean;
let open: string;
const PAIR = { alias: 'a1'.repeat(32), nostr: 'b2'.repeat(32) };
const derive = vi.fn(() => PAIR);
const wallet = () => ({ unlocked, service: { getAddress: () => open, satoriDerivedKeys: derive } });

const ask = (id: string, method: string, params?: unknown) => bridge.request({ id, method, params }, ORIGIN);
const connections = () => getStorage().get<unknown[]>('dappEvmApprovedOrigins');
const connect = (walletId: string, chainKey = 'base') =>
  getStorage().set('dappEvmApprovedOrigins', [{ origin: ORIGIN, walletId, chainKey }]);

beforeEach(async () => {
  setStorageForTests(new MemoryStorageAdapter());
  await getStorage().set('liveWallets', {
    version: 1,
    activeId: 'evm1',
    wallets: [
      { id: 'evm1', address: ADDR, family: 'evm' },
      { id: 'evm2', address: ADDR2, family: 'evm' },
    ],
  });
  rpcCall.mockReset();
  send = vi.fn();
  unlocked = true;
  open = ADDR;
  derive.mockClear();
  bridge = createPageBridge({ send, wallet });
});

describe('the Satori page, before the person has connected it', () => {
  it('is told the chain and no account at once, and nothing waits', async () => {
    await ask('a', 'eth_chainId');
    await ask('b', 'eth_accounts');
    expect(send.mock.calls).toEqual([[{ id: 'a', result: '0x2105' }], [{ id: 'b', result: [] }]]);
    expect(bridge.pending()).toBeNull();
  });

  it('asking for the account waits for the person: nothing is answered yet', async () => {
    const seen = vi.fn();
    bridge.subscribe(seen);
    await ask('c', 'eth_requestAccounts');
    expect(send).not.toHaveBeenCalled();
    expect(bridge.pending()).toEqual({ id: 'c', origin: ORIGIN, method: 'eth_requestAccounts', params: undefined, chainKey: 'base' });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('a signature is refused: there is no account to sign with', async () => {
    await ask('s', 'personal_sign', ['0x6869', ADDR]);
    expect(send).toHaveBeenCalledWith({ id: 's', error: expect.objectContaining({ code: 4100 }) });
    expect(bridge.pending()).toBeNull();
  });
});

describe('the answer to a connection', () => {
  beforeEach(() => ask('c', 'eth_requestAccounts'));

  it('yes: the account the person picked is bound, the page gets it, and the next ask is answered at once', async () => {
    const seen = vi.fn();
    bridge.subscribe(seen);
    await bridge.settle('c', { result: [ADDR2], approveOrigin: ORIGIN, walletId: 'evm2' });
    expect(await connections()).toEqual([{ origin: ORIGIN, walletId: 'evm2', chainKey: 'base' }]);
    expect(send.mock.calls).toEqual([[{ id: 'c', result: [ADDR2] }]]);
    expect(bridge.pending()).toBeNull();
    expect(seen).toHaveBeenCalledTimes(1);

    await ask('d', 'eth_requestAccounts');
    expect(send).toHaveBeenLastCalledWith({ id: 'd', result: [ADDR2] });
    expect(bridge.pending()).toBeNull();
  });

  it('no: the page is told the person refused, and nothing is bound', async () => {
    await bridge.settle('c', { error: 'user-rejected' });
    expect(send.mock.calls).toEqual([[{ id: 'c', error: { code: 4001, message: 'User rejected the request.' } }]]);
    expect(await connections()).toBeFalsy();
    expect(bridge.pending()).toBeNull();
  });

  it('a yes that names another site binds nothing', async () => {
    await bridge.settle('c', { result: [ADDR], approveOrigin: 'https://other.example', walletId: 'evm1' });
    expect(await connections()).toBeFalsy();
  });

  it('an answer is taken once, and only for the request that waits', async () => {
    await bridge.settle('nope', { result: [ADDR], approveOrigin: ORIGIN, walletId: 'evm1' });
    expect(send).not.toHaveBeenCalled();
    expect(bridge.pending()?.id).toBe('c');

    await bridge.settle('c', { error: 'user-rejected' });
    await bridge.settle('c', { result: [ADDR], approveOrigin: ORIGIN, walletId: 'evm1' });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await connections()).toBeFalsy();
  });

  it('a no that names the site binds nothing', async () => {
    await bridge.settle('c', { error: 'user-rejected', approveOrigin: ORIGIN, walletId: 'evm1' });
    expect(send).toHaveBeenCalledWith({ id: 'c', error: expect.objectContaining({ code: 4001 }) });
    expect(await connections()).toBeFalsy();
  });

  it('a second ask while one waits is refused, and the first still waits', async () => {
    await ask('c2', 'eth_requestAccounts');
    expect(send.mock.calls).toEqual([[{ id: 'c2', error: expect.objectContaining({ code: -32002 }) }]]);
    expect(bridge.pending()?.id).toBe('c');
  });

  it('what needs no answer from the person is still answered while one waits', async () => {
    await ask('e', 'eth_chainId');
    expect(send).toHaveBeenCalledWith({ id: 'e', result: '0x2105' });
  });
});

describe('the chain a connection is made on', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is the one the page asked from, whatever it is by the time of the yes', async () => {
    // Where an unconnected site is, as the wallet keeps it for the session.
    const at = { chain: OTHER.key };
    const get = async (key: string) => ({ [key]: at.chain });
    vi.stubGlobal('chrome', { storage: { session: { get } } });
    await ask('c', 'eth_requestAccounts');
    at.chain = 'base';
    await bridge.settle('c', { result: [ADDR], approveOrigin: ORIGIN, walletId: 'evm1' });
    expect(await connections()).toEqual([{ origin: ORIGIN, walletId: 'evm1', chainKey: OTHER.key }]);
  });
});

describe('the connected page', () => {
  beforeEach(() => connect('evm1'));

  it('a signature waits for the person, for the connected account, and its answer goes to the page', async () => {
    await ask('s', 'personal_sign', ['0x6869', ADDR]);
    expect(send).not.toHaveBeenCalled();
    expect(bridge.pending()).toEqual({
      id: 's',
      origin: ORIGIN,
      method: 'personal_sign',
      params: ['0x6869', ADDR],
      walletId: 'evm1',
      chainKey: 'base',
    });
    await bridge.settle('s', { result: '0xsigned' });
    expect(send.mock.calls).toEqual([[{ id: 's', result: '0xsigned' }]]);
    expect(await connections()).toEqual([{ origin: ORIGIN, walletId: 'evm1', chainKey: 'base' }]);
  });

  it('a change of network waits, and a yes moves the page to the chain it asked for when it asked', async () => {
    await ask('n', 'wallet_switchEthereumChain', [{ chainId: evmChainIdHex(OTHER) }]);
    expect(send).not.toHaveBeenCalled();
    expect(bridge.pending()).toMatchObject({ id: 'n', walletId: 'evm1', chainKey: OTHER.key });
    await bridge.settle('n', { result: 'ignored' });
    expect(send.mock.calls).toEqual([[{ id: 'n', result: null }]]);
    expect(await connections()).toEqual([{ origin: ORIGIN, walletId: 'evm1', chainKey: OTHER.key }]);
  });

  it('a change of network refused leaves the page where it was', async () => {
    await ask('n', 'wallet_switchEthereumChain', [{ chainId: evmChainIdHex(OTHER) }]);
    await bridge.settle('n', { error: 'user-rejected' });
    expect(send.mock.calls).toEqual([[{ id: 'n', error: expect.objectContaining({ code: 4001 }) }]]);
    expect(await connections()).toEqual([{ origin: ORIGIN, walletId: 'evm1', chainKey: 'base' }]);
  });

  it('a change of network approved after the page was disconnected is an error, not a move', async () => {
    await ask('n', 'wallet_switchEthereumChain', [{ chainId: evmChainIdHex(OTHER) }]);
    await getStorage().set('dappEvmApprovedOrigins', []);
    await bridge.settle('n', { result: null });
    expect(send.mock.calls).toEqual([[{ id: 'n', error: expect.objectContaining({ code: -32603 }) }]]);
    expect(await connections()).toEqual([]);
  });

  it('a read goes to the chain and its answer to the page', async () => {
    rpcCall.mockResolvedValue('0x10');
    await ask('r', 'eth_blockNumber');
    expect(send).toHaveBeenCalledWith({ id: 'r', result: '0x10' });
  });
});

describe('what is not a request', () => {
  it('is dropped: no id to answer, or no method to run', async () => {
    await bridge.request({ method: 'eth_chainId' }, ORIGIN);
    await bridge.request({ id: 7, method: 'eth_chainId' }, ORIGIN);
    await bridge.request({ id: 'x' }, ORIGIN);
    await bridge.request(null, ORIGIN);
    await bridge.request('eth_chainId', ORIGIN);
    expect(send).not.toHaveBeenCalled();
  });

  it('a request that breaks inside is answered with an error, never left hanging', async () => {
    const broken = new MemoryStorageAdapter();
    broken.get = async () => {
      throw new Error('storage is gone');
    };
    setStorageForTests(broken);
    await ask('r', 'eth_accounts');
    expect(send.mock.calls).toEqual([[{ id: 'r', error: { code: -32603, message: 'storage is gone' } }]]);
  });
});

// The one ask that is the app's own: the Satori site's two keys for the account it is
// connected to (satori src/keys/derive.js), which the site asks for when it connects.
describe("the Satori site's keys", () => {
  const keys = (params: unknown = [ADDR], origin = ORIGIN) =>
    bridge.request({ id: 'k', method: 'satori_derivedKeys', params }, origin);

  it('are given at once for the connected account, open and unlocked: nothing waits', async () => {
    await connect('evm1');
    await keys();
    expect(send.mock.calls).toEqual([[{ id: 'k', result: PAIR }]]);
    expect(bridge.pending()).toBeNull();
  });

  it('are given however the address is written', async () => {
    const lettered = '0x52908400098527886E0F7030069857D2E4169EE7';
    await getStorage().set('liveWallets', { version: 1, activeId: 'w', wallets: [{ id: 'w', address: lettered, family: 'evm' }] });
    await connect('w');
    open = lettered;
    await keys([lettered.toLowerCase()]);
    expect(send).toHaveBeenCalledWith({ id: 'k', result: PAIR });
  });

  // Each of these fails one condition and meets the others. The error is one the site
  // does not take for "this wallet has no such thing" (4200, -32601): it would then
  // make random keys, which do not come back.
  const refused = async (ask: () => Promise<void>) => {
    await ask();
    expect(send.mock.calls).toEqual([[{ id: 'k', error: { code: 4100, message: expect.any(String) } }]]);
    expect(derive).not.toHaveBeenCalled();
  };

  it('are for the Satori site alone, whatever another site is connected to', async () => {
    const other = 'https://app.satorinet.io.example';
    await getStorage().set('dappEvmApprovedOrigins', [{ origin: other, walletId: 'evm1', chainKey: 'base' }]);
    await refused(() => keys([ADDR], other));
  });

  it('are for the account connected to the site, not another that is open', async () => {
    await connect('evm2');
    await refused(() => keys([ADDR]));
  });

  it('are not given to a site with no account connected', () => refused(() => keys()));

  it('are not given for an ask that names no account', async () => {
    await connect('evm1');
    await refused(() => keys([]));
  });

  it('are for the open account: not for the connected one while another is open', async () => {
    await connect('evm2');
    await refused(() => keys([ADDR2]));
    expect(send.mock.calls[0][0].error.message).toMatch(/^Open the account/);
  });

  it('are not given while the wallet is locked', async () => {
    await connect('evm1');
    unlocked = false;
    await refused(() => keys());
    expect(send.mock.calls[0][0].error.message).toMatch(/^Unlock/);
  });

  it('are not kept, stored or logged', async () => {
    await connect('evm1');
    const written = vi.spyOn(MemoryStorageAdapter.prototype, 'set');
    const logged = (['log', 'info', 'warn', 'error', 'debug', 'trace'] as const).map((level) => vi.spyOn(console, level));
    try {
      await keys();
      expect(send).toHaveBeenCalledWith({ id: 'k', result: PAIR });
      expect(written).not.toHaveBeenCalled();
      for (const spy of logged) expect(spy).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("are unknown to the extension's handler, connected or not", async () => {
    await connect('evm1');
    const r = await handleEvmDappRequest(
      { type: 'evm-dapp', id: 'k', method: 'satori_derivedKeys', params: [ADDR], origin: ORIGIN },
      { defer: vi.fn(), pushEvent: vi.fn() },
    );
    expect(r).toEqual({ error: { code: 4200, message: expect.stringContaining('satori_derivedKeys') } });
  });
});

describe('the site may have been disconnected in Settings', () => {
  const disconnect = () => getStorage().set('dappEvmApprovedOrigins', []);
  const GONE = { event: 'accountsChanged', data: [] };
  const refused = { id: 's', error: { code: 4100, message: 'This site is no longer connected.' } };

  it('with an account still, the page is told nothing', async () => {
    await connect('evm1');
    await bridge.disconnected(false);
    expect(send).not.toHaveBeenCalled();
  });

  it('with none, it is told so as the extension tells a site', async () => {
    await connect('evm1');
    await disconnect();
    await bridge.disconnected(false);
    expect(send.mock.calls).toEqual([[GONE]]);
  });

  it('a signature that waited is refused first, and is never shown after', async () => {
    await connect('evm1');
    await ask('s', 'personal_sign', ['0x6869', ADDR]);
    await disconnect();
    await bridge.disconnected(false);
    expect(send.mock.calls).toEqual([[refused], [GONE]]);
    expect(bridge.pending()).toBeNull();
  });

  it('a send that is out is left to its own screen to answer', async () => {
    await connect('evm1');
    await ask('t', 'eth_sendTransaction', [{ from: ADDR, to: ADDR2, value: '0x1' }]);
    await disconnect();
    await bridge.disconnected(true);
    expect(send.mock.calls).toEqual([[GONE]]);
    expect(bridge.pending()?.id).toBe('t');
  });

  it('the ask to connect again, already waiting, stays', async () => {
    await ask('c', 'eth_requestAccounts');
    await bridge.disconnected(false);
    expect(send.mock.calls).toEqual([[GONE]]);
    expect(bridge.pending()?.id).toBe('c');
  });
});

describe('the page is closed, for a run made out of sight', () => {
  const send1 = [{ from: ADDR, to: ADDR2, value: '0x1' }];

  it('what waits for the person goes with it: nothing is answered, and an answer given late counts for nothing', async () => {
    await ask('c', 'eth_requestAccounts');
    const seen = vi.fn();
    bridge.subscribe(seen);
    bridge.closed(false);
    expect(bridge.pending()).toBeNull();
    expect(seen).toHaveBeenCalledTimes(1);
    await bridge.settle('c', { result: [ADDR], approveOrigin: ORIGIN, walletId: 'evm1' });
    expect(send).not.toHaveBeenCalled();
    expect(await connections()).toBeUndefined();
  });

  it('a send already out is left to its own screen', async () => {
    await connect('evm1');
    await ask('t', 'eth_sendTransaction', send1);
    bridge.closed(true);
    expect(bridge.pending()?.id).toBe('t');
  });

  it('what it asked that was still being read is not put to the person after', async () => {
    const asked = ask('c', 'eth_requestAccounts');
    bridge.closed(false);
    await asked;
    expect(bridge.pending()).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it('the page made after it asks as any page does', async () => {
    await ask('c', 'eth_requestAccounts');
    bridge.closed(false);
    await ask('n', 'eth_requestAccounts');
    expect(bridge.pending()?.id).toBe('n');
  });
});
