// Gap-limit receive-address discovery (KNOWN_LIMITATIONS item 15).
//
// The wallet only ever derived the addresses it created itself, so a SEED
// IMPORTED from another wallet could have funds on indices this one never
// looked at — the usual reason an imported wallet shows a smaller balance than
// the user expects. discoverUsedAddresses() walks the receive chain asking the
// server which addresses have history and raises `addressCount` to cover the
// highest used one.
//
// That count is the whole money path: allKeys() derives exactly `addressCount`
// keys, and balance reads, UTXO gathering and coin selection all iterate those
// keys (see the existing "buildEvrSend spends UTXOs gathered across ALL derived
// addresses" test). So these tests pin the count, and the count is what makes
// the funds both visible and spendable.
//
// The server is mocked at the ElectrumClient level, exactly like liveWallet.test.ts:
// only blockchain.scripthash.get_history is answered, keyed back to the receive
// index it belongs to, so each test scripts the chain one index at a time.

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  GAP_LIMIT,
  LiveWalletService,
  MAX_RECEIVE_ADDRESSES,
  MAX_SCAN_INDEX,
} from './liveWallet';
import { MemoryStorageAdapter, setStorageForTests } from '../storage';
import { ELECTRUM_METHODS } from './network';
import { addressToElectrumScripthash, deriveAddress, mnemonicToSeed } from './keys';
import { EVRMORE_MAINNET } from './chainParams';
import type { ElectrumClient } from './electrumTypes';

const VECTOR_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

/** Receive index -> address, and its Electrum scripthash back to that index, for
 *  every index the scan can possibly reach. Computed once: the scan asks by
 *  scripthash, so this is how a scripted answer finds its index. */
const addressByIndex: string[] = [];
const indexByScripthash = new Map<string, number>();
/** The same for the CHANGE chain (m/44'/coin'/0'/1/i), which the scan walks
 *  after the receive chain. */
const changeAddressByIndex: string[] = [];
const changeIndexByScripthash = new Map<string, number>();
/** Account 2's receive chain, asked once about a used wallet and always empty
 *  here (further accounts: liveWallet.widerScan.test.ts). */
const nextAccount = new Set<string>();

beforeAll(async () => {
  const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
  for (let i = 0; i < MAX_RECEIVE_ADDRESSES; i++) {
    const { address } = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, i);
    addressByIndex.push(address);
    indexByScripthash.set(addressToElectrumScripthash(address), i);
    const change = deriveAddress(seed, EVRMORE_MAINNET, 0, 1, i).address;
    changeAddressByIndex.push(change);
    changeIndexByScripthash.set(addressToElectrumScripthash(change), i);
    if (i < GAP_LIMIT) {
      nextAccount.add(addressToElectrumScripthash(deriveAddress(seed, EVRMORE_MAINNET, 1, 0, i).address));
    }
  }
});

beforeEach(() => {
  setStorageForTests(new MemoryStorageAdapter());
});

/** What the scripted server says about one receive index.
 *  'used'      — history exists,
 *  'empty'     — provably no history,
 *  'fail'      — transport died (the provider turns this into NetworkOfflineError),
 *  'too-large' — a JSON-RPC ERROR REPLY refusing the address for having too much
 *                history (AddressHistoryRefusedError with tooLarge). */
type Answer = 'used' | 'empty' | 'fail' | 'too-large';

/** An ElectrumClient that ONLY serves get_history, per the script, and records
 *  every index it was asked about (so a test can prove what was NOT asked). */
function scanClient(
  answer: (index: number) => Answer,
  changeAnswer: (index: number) => Answer = () => 'empty',
): ElectrumClient & { asked: number[]; askedChange: number[] } {
  const asked: number[] = [];
  const askedChange: number[] = [];
  return {
    asked,
    askedChange,
    connect: async () => {},
    isConnected: () => true,
    endpoint: () => 'wss://fake',
    close: () => {},
    request: async (method: string, params: unknown[] = []) => {
      if (method !== ELECTRUM_METHODS.getHistory) throw new Error(`unexpected method ${method}`);
      if (nextAccount.has(params[0] as string)) return [] as never;
      const changeIndex = changeIndexByScripthash.get(params[0] as string);
      const index = changeIndex ?? indexByScripthash.get(params[0] as string);
      if (index === undefined) throw new Error('scripthash outside the scanned range');
      if (changeIndex !== undefined) askedChange.push(index);
      else asked.push(index);
      switch (changeIndex !== undefined ? changeAnswer(index) : answer(index)) {
        case 'used':
          return [{ tx_hash: 'a'.repeat(64), height: 1 }] as never;
        case 'empty':
          return [] as never;
        case 'too-large':
          // The exact shape electrumClient.dispatch() produces for a JSON-RPC
          // error reply; electrumProvider turns it into AddressHistoryRefusedError.
          throw new Error('Electrum error: history too large (code 1)');
        case 'fail':
        default:
          throw new Error('socket closed mid-request');
      }
    },
  };
}

/** An imported, unlocked seed wallet talking to `client`. */
async function importedWallet(client: ElectrumClient): Promise<LiveWalletService> {
  const svc = new LiveWalletService(client);
  await svc.import(VECTOR_MNEMONIC, 'pw');
  return svc;
}

describe('discoverUsedAddresses — bounds', () => {
  it('leaves room for a full gap scan, and ties the scan ceiling to the cap', () => {
    // A cap equal to the gap limit could not hold the RESULT of a gap scan: the
    // highest index a 20-address gap can prove is 19, which already needs 20
    // addresses, leaving nothing for a manually added one.
    expect(GAP_LIMIT).toBe(20);
    expect(MAX_RECEIVE_ADDRESSES).toBe(500);
    expect(MAX_RECEIVE_ADDRESSES).toBeGreaterThan(GAP_LIMIT);
    // A used address above the cap could never be derived, so discovering one
    // would persist a count the wallet clamps away — hiding the very funds the
    // scan exists to find. The two bounds must not drift apart.
    expect(MAX_SCAN_INDEX).toBe(MAX_RECEIVE_ADDRESSES - 1);
  });
});

describe('discoverUsedAddresses — what it finds', () => {
  it('covers a GAP INSIDE the used range: 0 and 5 used, 1-4 empty -> 6 addresses', async () => {
    // The case the whole feature exists for: another wallet used index 5, this
    // one had only ever derived index 0, so 1-4 must be derived too (BIP44
    // requires 0..N-1 to all exist — a scan may never skip an index).
    const client = scanClient((i) => (i === 0 || i === 5 ? 'used' : 'empty'));
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses();

    expect(res.highestUsedIndex).toBe(5);
    expect(res.addressCountBefore).toBe(1);
    expect(res.addressCountAfter).toBe(6);
    expect(res.failedReads).toBe(0);
    expect(res.complete).toBe(true);
    // 0..5, then GAP_LIMIT empties after the last used one.
    expect(res.scanned).toBe(6 + GAP_LIMIT);

    // The count IS the money path: these are the keys allKeys() now derives, so
    // balances, UTXO gathering and coin selection all cover them.
    const list = await svc.listAddresses();
    expect(list.map((a) => a.address)).toEqual(addressByIndex.slice(0, 6));

    // And it is persisted: a fresh service + unlock still has all six.
    const svc2 = new LiveWalletService(scanClient(() => 'empty'));
    expect(await svc2.unlock('pw')).toBe(true);
    expect((await svc2.listAddresses()).length).toBe(6);
  });

  it('leaves a wallet with nothing beyond index 0 exactly as it was', async () => {
    const client = scanClient((i) => (i === 0 ? 'used' : 'empty'));
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses();

    expect(res.highestUsedIndex).toBe(0);
    expect(res.addressCountBefore).toBe(1);
    expect(res.addressCountAfter).toBe(1);
    expect(res.complete).toBe(true);
    expect((await svc.listAddresses()).length).toBe(1);
  });

  it('counts the used addresses past the ones it showed, never the empty ones between', async () => {
    const at = (used: number[]) => (i: number): Answer => (used.includes(i) ? 'used' : 'empty');
    const svc = await importedWallet(scanClient(at([0, 2, 4]), at([1])));

    // Six addresses more are shown; receive 2 and 4 and change 1 are the used ones.
    expect(await svc.discoverUsedAddresses()).toMatchObject({
      addressCountAfter: 5,
      changeCountAfter: 2,
      usedFurther: 3,
    });
    // The same history again: none of it is further now.
    expect((await svc.discoverUsedAddresses()).usedFurther).toBe(0);
  });

  it('leaves a wallet with NO history at all at one address', async () => {
    const client = scanClient(() => 'empty');
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses();

    expect(res.highestUsedIndex).toBe(-1);
    expect(res.addressCountAfter).toBe(1); // never below the one address that exists
    expect(res.scanned).toBe(GAP_LIMIT);
    expect((await svc.listAddresses()).length).toBe(1);
  });

  it('counts a "history too large" REFUSAL as used, not as empty', async () => {
    // The server answering "I will not serve this address's history because
    // there is too much of it" is the server stating that history EXISTS.
    // Treating that as empty would hide the most heavily used address of all.
    const client = scanClient((i) => (i === 0 ? 'used' : i === 1 ? 'too-large' : 'empty'));
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses();

    expect(res.highestUsedIndex).toBe(1);
    expect(res.addressCountAfter).toBe(2);
    expect(res.failedReads).toBe(0); // it was answered, just not with a list
  });
});

describe('discoverUsedAddresses — termination', () => {
  it('stops after GAP_LIMIT consecutive empty addresses', async () => {
    const client = scanClient((i) => (i === 0 ? 'used' : 'empty'));
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses();

    // Index 0 plus exactly GAP_LIMIT empties, and not one request more.
    expect(res.scanned).toBe(GAP_LIMIT + 1);
    expect(client.asked).toEqual(Array.from({ length: GAP_LIMIT + 1 }, (_, i) => i));
  });

  it('stops at the hard ceiling when a server claims EVERY address is used', async () => {
    // A hostile or broken server that never lets the gap counter build must not
    // be able to make this loop without end.
    const client = scanClient(() => 'used');
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses();

    expect(res.scanned).toBe(MAX_SCAN_INDEX + 1);
    expect(client.asked.length).toBe(MAX_SCAN_INDEX + 1);
    expect(res.highestUsedIndex).toBe(MAX_SCAN_INDEX);
    expect(res.addressCountAfter).toBe(MAX_RECEIVE_ADDRESSES); // capped, never above
    // The ceiling is not proof there is nothing further: a lower bound only.
    expect(res.complete).toBe(false);
    expect((await svc.listAddresses()).length).toBe(MAX_RECEIVE_ADDRESSES);
  });

  it('gives up after a run of failed reads instead of walking to the ceiling', async () => {
    // Every read fails (offline). The gap can never build, so only the
    // consecutive-failure bound can end this.
    const client = scanClient(() => 'fail');
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses();

    expect(res.scanned).toBeLessThan(GAP_LIMIT);
    expect(res.failedReads).toBe(res.scanned);
    expect(res.highestUsedIndex).toBe(-1);
    expect(res.addressCountAfter).toBe(1);
    expect(res.complete).toBe(false);
  });
});

// A server that answers lone requests about one a second answers many sent
// together in one: what the gap rule already obliges goes out at once.
describe('discoverUsedAddresses: what is asked at once', () => {
  /** scanClient, noting which receive indexes were in flight together. */
  function inRounds(answer: (index: number) => Answer) {
    const client = scanClient(answer);
    const rounds: number[][] = [];
    let answered = true;
    const request = client.request.bind(client);
    client.request = (async (method: string, params?: unknown[]) => {
      const before = client.asked.length;
      const reply = request(method, params);
      reply.catch(() => {});
      if (client.asked.length > before) {
        if (answered) rounds.push([]);
        answered = false;
        rounds[rounds.length - 1].push(client.asked[before]);
        await new Promise((r) => setTimeout(r, 0));
        answered = true;
      }
      return reply;
    }) as typeof client.request;
    return { client, rounds };
  }

  const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

  it.each([
    ['nothing used', [], [], [span(0, 19)]],
    ['a use at the first index', [0], [], [span(0, 19), [20]]],
    ['a use inside the first batch', [5], [], [span(0, 19), span(20, 25)]],
    ['a use at the last index of a batch', [19], [], [span(0, 19), span(20, 39)]],
    ['a failed read in the middle', [], [5], [span(0, 19), [20]]],
    ['a failed read at the last index of a batch', [], [19], [span(0, 19), [20]]],
  ] as [string, number[], number[], number[][]][])('%s', async (_, used, failed, expected) => {
    const { client, rounds } = inRounds((i) => (used.includes(i) ? 'used' : failed.includes(i) ? 'fail' : 'empty'));
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses({ accounts: false });

    expect(rounds).toEqual(expected);
    expect(res.scanned).toBe(expected.flat().length);
    expect(res.failedReads).toBe(failed.length);
    expect(res.highestUsedIndex).toBe(used.length ? Math.max(...used) : -1);
  });

  it('never past the ceiling', async () => {
    // A use every 19th keeps the batches off the round number the ceiling is.
    const { client, rounds } = inRounds((i) => (i % 19 === 0 ? 'used' : 'empty'));
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses({ accounts: false });

    expect(rounds.flat()).toEqual(span(0, MAX_SCAN_INDEX));
    expect(res.scanned).toBe(MAX_SCAN_INDEX + 1);
    expect(res.complete).toBe(false);
  });
});

describe('discoverUsedAddresses — safety', () => {
  it('does NOT treat a failed read as empty (a failure must not end the scan early)', async () => {
    // Index 20 fails. If a failure counted as empty it would complete a run of
    // GAP_LIMIT empties (indices 1..20) and the scan would stop right there,
    // never seeing the funds at index 21.
    const client = scanClient((i) => (i === 0 || i === 21 ? 'used' : i === 20 ? 'fail' : 'empty'));
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses();

    expect(client.asked).toContain(21);
    expect(res.highestUsedIndex).toBe(21);
    expect(res.addressCountAfter).toBe(22);
    expect(res.failedReads).toBe(1);
    // One unread address means the answer is a lower bound, not the truth.
    expect(res.complete).toBe(false);
  });

  it('NEVER lowers the count, so a manually added address is never dropped', async () => {
    const client = scanClient(() => 'empty');
    const svc = await importedWallet(client);
    for (let i = 0; i < 4; i++) await svc.addReceiveAddress();
    expect((await svc.listAddresses()).length).toBe(5);

    const res = await svc.discoverUsedAddresses();

    expect(res.addressCountBefore).toBe(5);
    expect(res.addressCountAfter).toBe(5);
    expect((await svc.listAddresses()).length).toBe(5);
  });

  it('leaves a pk wallet untouched and asks the server nothing', async () => {
    // A single imported private key IS one address: there is no derivation tree
    // to walk, so the scan must cost nothing and change nothing.
    const seed = await mnemonicToSeed(VECTOR_MNEMONIC);
    const wif = deriveAddress(seed, EVRMORE_MAINNET, 0, 0, 0).wif;
    const client = scanClient(() => 'used');
    const svc = new LiveWalletService(client);
    await svc.importPrivateKey(wif, 'pw');

    const res = await svc.discoverUsedAddresses();

    expect(res.scanned).toBe(0);
    expect(res.addressCountBefore).toBe(1);
    expect(res.addressCountAfter).toBe(1);
    expect(res.complete).toBe(true);
    expect(client.asked).toEqual([]);
    expect((await svc.listAddresses()).length).toBe(1);
  });

  it('fails cleanly when the wallet is LOCKED, before touching the network', async () => {
    const client = scanClient(() => 'used');
    await importedWallet(client);

    const locked = new LiveWalletService(scanClient(() => 'used'));
    expect(locked.isUnlocked()).toBe(false);
    await expect(locked.discoverUsedAddresses()).rejects.toThrow('Live wallet is locked');
    expect(client.asked).toEqual([]);
  });

  it('reports progress for every index it examines', async () => {
    const client = scanClient((i) => (i === 0 ? 'used' : 'empty'));
    const svc = await importedWallet(client);
    const seen: { scanned: number; highestUsedIndex: number }[] = [];

    const res = await svc.discoverUsedAddresses({ onProgress: (p) => seen.push({ ...p }) });

    // One report per index on BOTH chains, then account 2's receive chain; the
    // counter runs across them.
    const all = res.scanned + res.changeScanned + GAP_LIMIT;
    expect(seen.length).toBe(all);
    expect(seen[0]).toEqual({ scanned: 1, highestUsedIndex: 0 });
    expect(seen[seen.length - 1]).toEqual({ scanned: all, highestUsedIndex: 0 });
  });
});

describe('discoverUsedAddresses — the CHANGE chain (a seed used in a Core-style wallet)', () => {
  it('finds used change addresses and lists them after the receive ones, marked', async () => {
    // Another wallet of this phrase paid from index 0 and left change on
    // internal addresses 0 and 2 (1 was skipped by a failed send).
    const client = scanClient(
      (i) => (i === 0 ? 'used' : 'empty'),
      (i) => (i === 0 || i === 2 ? 'used' : 'empty'),
    );
    const svc = await importedWallet(client);

    const res = await svc.discoverUsedAddresses();

    expect(res.addressCountAfter).toBe(1);
    expect(res.changeCountBefore).toBe(0);
    expect(res.changeCountAfter).toBe(3);
    expect(res.changeScanned).toBe(3 + GAP_LIMIT);
    expect(res.complete).toBe(true);

    const list = await svc.listAddresses();
    expect(list).toEqual([
      { index: 0, address: addressByIndex[0] },
      { index: 0, address: changeAddressByIndex[0], change: true },
      { index: 1, address: changeAddressByIndex[1], change: true },
      { index: 2, address: changeAddressByIndex[2], change: true },
    ]);
    // Receiving never moves: the primary address is still receive index 0.
    expect(svc.getAddress(0)).toBe(addressByIndex[0]);

    // Persisted, like the receive count.
    const again = new LiveWalletService(scanClient(() => 'empty'));
    await again.unlock('pw');
    expect((await again.listAddresses()).filter((a) => a.change).length).toBe(3);
  });

  it('leaves a wallet that was only ever used here with no change addresses', async () => {
    const client = scanClient((i) => (i === 0 ? 'used' : 'empty'));
    const svc = await importedWallet(client);
    const res = await svc.discoverUsedAddresses();
    expect(res.changeCountAfter).toBe(0);
    expect(res.changeScanned).toBe(GAP_LIMIT);
    expect((await svc.listAddresses()).some((a) => a.change)).toBe(false);
  });

  it('never lowers a change count already found, and reports a failed change read as incomplete', async () => {
    const first = scanClient(() => 'empty', (i) => (i === 4 ? 'used' : 'empty'));
    const svc = await importedWallet(first);
    expect((await svc.discoverUsedAddresses()).changeCountAfter).toBe(5);

    // Second run: the server now fails on a change index. Nothing is lowered,
    // and the answer is flagged as a lower bound.
    const second = new LiveWalletService(scanClient(() => 'empty', (i) => (i === 1 ? 'fail' : 'empty')));
    await second.unlock('pw');
    const res = await second.discoverUsedAddresses();
    expect(res.changeCountBefore).toBe(5);
    expect(res.changeCountAfter).toBe(5);
    expect(res.failedReads).toBe(1);
    expect(res.complete).toBe(false);
  });

  it('skips the change chain when the receive scan lost its connection', async () => {
    const client = scanClient(() => 'fail');
    const svc = await importedWallet(client);
    const res = await svc.discoverUsedAddresses();
    expect(res.changeScanned).toBe(0);
    expect(client.askedChange).toEqual([]);
    expect(res.complete).toBe(false);
  });
});
