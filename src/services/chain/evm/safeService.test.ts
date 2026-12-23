// Safe's service against a stand-in on this machine: its real answers (the
// shapes read from it on 2026-12-22, with made-up owners) and then whatever a
// hostile one could answer. Keys here are the numbers 1 to 6, made for these
// tests.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { hexToBytes } from '@noble/hashes/utils';
import { personalSignBytes, privateKeyToEvmKey } from './keys';
import { safeTokenPayment, safeTxHash, verifiedSignatures, ZERO_ADDRESS, type SafeTx } from './safe';
import { signSafeTx } from '../../../test/fakeSafe';
import { addSafeSignature, proposeSafeTx, safesOwnedBy, waitingOnSafe, type SafeServiceOptions } from './safeService';

const SAFE = '0x117b315296A93b5e8Fd9381964DFd2A18f777362';
const OTHER_SAFE = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
const PAYEE = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
const TOKEN = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const KEYS = [1, 2, 3, 4, 5, 6].map((n) => {
  const key = new Uint8Array(32);
  key[31] = n;
  return key;
});
const OWNERS = KEYS.map((k) => privateKeyToEvmKey(k).address);
/** Above 2^53, where a number stops being exact. */
const BIG = 123456789012345678901n;

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

let server: Server;
let base: string;
let seen: Seen[] = [];
let answer: (res: ServerResponse) => void;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString() });
      // One connection a request: a test that keeps the loop busy would otherwise reuse a dead one.
      res.setHeader('connection', 'close');
      answer(res);
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(() => {
  seen = [];
});

const opts = (more: SafeServiceOptions = {}): SafeServiceOptions => ({ baseUrl: base, ...more });

const says = (status: number, body: unknown, headers: Record<string, string> = {}) => {
  answer = (res) => {
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
};

const page = (results: unknown[], extra: Record<string, unknown> = {}) => ({
  count: results.length,
  next: null,
  previous: null,
  results,
  ...extra,
});

/** A row as the Queue Service sends it. */
function row(tx: SafeTx, signers: number, extra: Record<string, unknown> = {}) {
  const orNull = (a: string) => (a === ZERO_ADDRESS ? null : a);
  return {
    safeTxHash: safeTxHash(8453, SAFE, tx),
    chainId: '8453',
    safe: SAFE,
    nonce: String(tx.nonce),
    proposer: OWNERS[0],
    proposedVia: 'OWNER',
    proposedBy: null,
    to: tx.to,
    value: String(tx.value),
    data: tx.data === '0x' ? null : tx.data,
    operation: tx.operation,
    safeTxGas: String(tx.safeTxGas),
    baseGas: String(tx.baseGas),
    gasPrice: String(tx.gasPrice),
    gasToken: orNull(tx.gasToken),
    refundReceiver: orNull(tx.refundReceiver),
    failed: null,
    notes: null,
    originName: null,
    originUrl: null,
    txHash: null,
    executor: null,
    created: '2026-12-22T01:23:29.196871Z',
    modified: '2026-12-22T01:23:29.196871Z',
    confirmations: KEYS.slice(0, signers).map((k, i) => ({
      owner: OWNERS[i],
      signature: signSafeTx(8453, SAFE, tx, k),
      signatureType: 'EOA',
      created: '2026-12-22T01:23:29.196871Z',
      modified: '2026-12-22T01:23:29.196871Z',
    })),
    ...extra,
  };
}

const PAYMENT = safeTokenPayment(TOKEN, PAYEE, 1_500_000n, 7n);
const COIN: SafeTx = { ...PAYMENT, to: PAYEE, value: BIG, data: '0x', nonce: 8n };

const ownedRow = (address: string) => ({
  address,
  owners: [OWNERS[0], OWNERS[1]],
  threshold: 2,
  nonce: 7,
  masterCopy: '0xEdd160fEBBD92E350D4D398fb636302fccd67C7e',
  fallbackHandler: '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4',
  guard: null,
  moduleGuard: null,
  enabledModules: [],
});

async function ok<T extends { ok: boolean }>(work: Promise<T>): Promise<Extract<T, { ok: true }>> {
  const got = await work;
  expect(got).toMatchObject({ ok: true });
  return got as Extract<T, { ok: true }>;
}

/** One answer to the write, another to the read of the list that may follow it. */
const saysBoth = (write: [number, unknown], read: [number, unknown]) => {
  answer = (res) => {
    const [status, body] = seen[seen.length - 1].method === 'POST' ? write : read;
    says(status, body);
    answer(res);
    saysBoth(write, read);
  };
};

const owned = () => safesOwnedBy('base', OWNERS[0], opts());
const waiting = () => waitingOnSafe('base', SAFE, opts());
const propose = (more: SafeServiceOptions = {}) =>
  proposeSafeTx('base', SAFE, COIN, signSafeTx(8453, SAFE, COIN, KEYS[0]), opts(more));
const add = () => addSafeSignature('base', SAFE, COIN, signSafeTx(8453, SAFE, COIN, KEYS[1]), opts());
const ALL = { owned, waiting, propose: () => propose(), add };

describe('the Safes an address owns', () => {
  it('asks the chain’s Transaction Service once, with the checksummed address and no cookies', async () => {
    says(200, page([ownedRow(SAFE), ownedRow(OTHER_SAFE.toLowerCase())]));
    const got = await ok(safesOwnedBy('bsc', OWNERS[0].toLowerCase(), opts()));
    expect(got).toEqual({ ok: true, safes: [SAFE, OTHER_SAFE], leftOut: 0, more: false });
    expect(seen.map((s) => [s.method, s.url])).toEqual([['GET', `/tx-service/bnb/api/v2/owners/${OWNERS[0]}/safes/?limit=100`]]);
    expect(seen[0].headers.cookie).toBeUndefined();
  });

  it('keeps the good rows, says how many it left out, and lists a Safe once', async () => {
    says(200, page([null, 'x', {}, { address: 5 }, { address: '0x12' }, ownedRow(SAFE), ownedRow(SAFE.toLowerCase())]));
    expect(await ok(owned())).toEqual({ ok: true, safes: [SAFE], leftOut: 5, more: false });
  });

  it('says the service did not answer, and that a shared wallet can still be added by its address, none in particular', async () => {
    says(503, { detail: 'x' });
    expect(await owned()).toEqual({
      ok: false,
      why: 'unreachable',
      message: "Safe's service did not answer. You can still add a shared wallet by its address.",
    });
  });

  it.each([
    ['a wrong checksum', 'base', OWNERS[0].replace('E', 'e').replace('F', 'f')],
    ['no address', 'base', 'me'],
    ['a chain without Safe', 'epix', OWNERS[0]],
    ['no chain of ours', 'constructor', OWNERS[0]],
  ])('asks nothing for %s', async (_what, chain, address) => {
    expect(await safesOwnedBy(chain, address, opts())).toMatchObject({ ok: false, why: 'input' });
    expect(seen).toEqual([]);
  });
});

describe('what waits on a Safe', () => {
  it('says when the service did not answer that the others’ payments may be missing, and how to get one', async () => {
    says(503, { detail: 'x' });
    expect(await waiting()).toEqual({
      ok: false,
      why: 'unreachable',
      message:
        'Safe\'s service did not answer. Payments the other owners made may be missing here. To get one, ask them for its text or QR code, and add it with "Add a payment from text or QR".',
    });
  });

  it('asks for this Safe on this chain', async () => {
    says(200, page([]));
    expect(await ok(waitingOnSafe('base', SAFE.toLowerCase(), opts()))).toEqual({ ok: true, waiting: [], leftOut: 0, more: false });
    expect(seen.map((s) => [s.method, s.url])).toEqual([
      ['GET', `/queue/api/v1/multisig-transactions/queue?safes=${SAFE}%3A8453&nonceOrder=asc&limit=50`],
    ]);
  });

  it('gives each payment exact, with its hash and signatures to be judged', async () => {
    says(200, page([row(PAYMENT, 2), row(COIN, 1)]));
    const got = await ok(waiting());
    expect(got.waiting.map((w) => w.tx)).toEqual([PAYMENT, COIN]);
    expect(got.waiting[1].tx.value).toBe(BIG);
    expect(got.waiting.map((w) => w.hashDiffers)).toEqual([false, false]);
    for (const w of got.waiting) expect(w.hash).toBe(safeTxHash(8453, SAFE, w.tx));
    expect(verifiedSignatures(got.waiting[0].hash, got.waiting[0].signatures, OWNERS).map((s) => s.owner)).toEqual(OWNERS.slice(0, 2));
  });

  it('works the hash out itself, and flags one that differs', async () => {
    says(
      200,
      page([
        row(PAYMENT, 1, { safeTxHash: `0x${'11'.repeat(32)}` }),
        // A row that says it is another Safe's on another chain is still read as ours, and does not match.
        row(COIN, 0, { safe: OTHER_SAFE, chainId: '1', safeTxHash: safeTxHash(1, OTHER_SAFE, COIN) }),
        row({ ...COIN, nonce: 9n }, 0, { safeTxHash: undefined }),
      ]),
    );
    const got = await ok(waiting());
    expect(got.waiting.map((w) => [w.hash, w.hashDiffers])).toEqual([
      [safeTxHash(8453, SAFE, PAYMENT), true],
      [safeTxHash(8453, SAFE, COIN), true],
      [safeTxHash(8453, SAFE, { ...COIN, nonce: 9n }), true],
    ]);
  });

  it.each<[string, Record<string, unknown>]>([
    ['a value as a number', { value: 5 }],
    ['a value as a float', { value: 1.5 }],
    ['a value with a point', { value: '1.0' }],
    ['a value in exponent form', { value: '1e18' }],
    ['a value in hex', { value: '0x10' }],
    ['a value with a space', { value: ' 1' }],
    ['a value with a leading zero', { value: '01' }],
    ['an empty value', { value: '' }],
    ['a negative value', { value: '-1' }],
    ['a value past 256 bits', { value: String(1n << 256n) }],
    ['a value a million digits long', { value: '9'.repeat(1_000_000) }],
    ['no value', { value: undefined }],
    ['a null value', { value: null }],
    ['no nonce', { nonce: undefined }],
    ['a nonce as a number', { nonce: 7 }],
    ['a negative safeTxGas', { safeTxGas: '-1' }],
    ['a baseGas as a number', { baseGas: 0 }],
    ['no gasPrice', { gasPrice: undefined }],
    ['operation 2', { operation: 2 }],
    ['operation as text', { operation: '0' }],
    ['no operation', { operation: undefined }],
    ['no to', { to: undefined }],
    ['a short to', { to: '0x1234' }],
    ['a to with a wrong checksum', { to: '0x70997970c51812dc3A010C7d01b50e0d17dc79C8' }],
    ['data of half a byte', { data: '0xabc' }],
    ['data without 0x', { data: 'abcd' }],
    ['data as a list', { data: [1, 2] }],
    ['no data', { data: undefined }],
    ['a gasToken as a number', { gasToken: 0 }],
    ['a refundReceiver as an object', { refundReceiver: {} }],
  ])('leaves out a row with %s, says so, and keeps the rest', async (_what, wrong) => {
    says(200, page([row(PAYMENT, 1, wrong), row(COIN, 1)]));
    const got = await ok(waiting());
    expect(got.waiting.map((w) => w.tx)).toEqual([COIN]);
    expect(got.leftOut).toBe(1);
  });

  it('reads a payment with the most data the service takes, and no more', async () => {
    const most = { ...COIN, data: `0x${'ab'.repeat(128 * 1024)}` };
    says(200, page([row(most, 0), row({ ...most, data: `${most.data}ab`, nonce: 9n }, 0)]));
    const got = await ok(waiting());
    expect(got.waiting.map((w) => [w.tx.data.length, w.hashDiffers])).toEqual([[most.data.length, false]]);
    expect(got.leftOut).toBe(1);
  });

  it('reads a null to as the zero address, the one the Safe would hash', async () => {
    says(200, page([row({ ...COIN, to: ZERO_ADDRESS }, 0, { to: null })]));
    expect((await ok(waiting())).waiting[0]).toMatchObject({ tx: { to: ZERO_ADDRESS }, hashDiffers: false });
  });

  it('gives only the signatures it can judge, each once and at most 50 a payment, and counts the others', async () => {
    const real = signSafeTx(8453, SAFE, PAYMENT, KEYS[0]);
    const owner = OWNERS[2].slice(2).padStart(64, '0');
    // A contract owner's, as the service writes it (v 0, then its own bytes), and the bare 65.
    const contract = `0x${owner}${'41'.padStart(64, '0')}00${'20'.padStart(64, '0')}${'ab'.repeat(32)}`;
    const bare = `0x${owner}${'41'.padStart(64, '0')}00`;
    // An approval on chain: the chain is asked for those, so it is not "unread".
    const approval = `0x${owner}${'0'.repeat(64)}01`;
    const listed = (...signatures: unknown[]) => signatures.map((signature) => ({ signature }));
    const many = Array.from({ length: 80 }, (_, i) => `0x${i.toString(16).padStart(128, '0')}1b`);
    says(
      200,
      page([
        row(PAYMENT, 0, { confirmations: listed(real, real, contract, contract.toUpperCase().replace('0X', '0x'), bare, approval) }),
        // Two rows of one payment: no more than 50 are read of a row, and of both together 50 are judged.
        row(COIN, 0, { confirmations: listed(...many.slice(0, 40)) }),
        row(COIN, 0, { confirmations: listed(...many.slice(40)) }),
        row({ ...COIN, nonce: 9n }, 0, { confirmations: [null, 5, 'x', {}, { signature: 5 }, { signature: '0x12' }] }),
        row({ ...COIN, nonce: 10n }, 0, { confirmations: 'lots' }),
        row({ ...COIN, nonce: 11n }, 0, { confirmations: null }),
      ]),
    );
    const got = await ok(waiting());
    expect(got.waiting.map((w) => [w.signatures.length, w.unread])).toEqual([
      [1, 2],
      [50, 30],
      [0, 6],
      [0, 0],
      [0, 0],
    ]);
    expect(got.waiting[0].signatures).toEqual([real]);
    expect(got.leftOut).toBe(0);
  });

  it('keeps a signature made the eth_sign way, as hardware wallets sign', async () => {
    const hash = safeTxHash(8453, SAFE, COIN);
    // The same owner's key over the hash with the message prefix, v raised by 4 as the Safe reads it.
    const plain = personalSignBytes(hexToBytes(hash.slice(2)), KEYS[0]);
    const signature = `${plain.slice(0, 130)}${(Number.parseInt(plain.slice(130), 16) + 4).toString(16)}`;
    says(200, page([row(COIN, 0, { confirmations: [{ signature }] })]));
    const [got] = (await ok(waiting())).waiting;
    expect(got).toMatchObject({ signatures: [signature], unread: 0 });
    expect(verifiedSignatures(hash, got.signatures, OWNERS).map((s) => s.owner)).toEqual([OWNERS[0]]);
  });

  it('flags a payment listed twice when either row names another hash', async () => {
    const wrong = row(PAYMENT, 1, { safeTxHash: `0x${'11'.repeat(32)}` });
    const right = row(PAYMENT, 2);
    for (const rows of [[wrong, right], [right, wrong]]) {
      says(200, page(rows));
      expect((await ok(waiting())).waiting.map((w) => w.hashDiffers)).toEqual([true]);
    }
  });

  it('makes one payment of two rows that sign the same', async () => {
    const second = row(PAYMENT, 2);
    says(200, page([row(PAYMENT, 1), { ...second, confirmations: second.confirmations.slice(1) }]));
    const got = await ok(waiting());
    expect(got.waiting).toHaveLength(1);
    expect(got.waiting[0].signatures).toHaveLength(2);
    expect(got.leftOut).toBe(0);
  });

  it('reads no more than 50 of 10,000 rows, and says the rest are there', async () => {
    // Good rows past the fiftieth, then empty ones: 10,000 full rows cost every run of the suite seconds.
    const one = row(COIN, 0);
    says(200, page(Array.from({ length: 10_000 }, (_, i) => (i < 60 ? { ...one, nonce: String(i) } : {}))));
    const got = await ok(waiting());
    expect(got.waiting).toHaveLength(50);
    expect(got).toMatchObject({ leftOut: 9950, more: true });
  });

  it('does not follow a next page, to this host or another; it says there is more', async () => {
    says(200, page([row(COIN, 0)], { count: 90, next: 'https://elsewhere.invalid/queue?offset=50' }));
    expect(await ok(waiting())).toMatchObject({ more: true });
    expect(seen).toHaveLength(1);
  });
});

describe('proposing a payment', () => {
  it('sends the fields and the signature once, amounts as whole numbers', async () => {
    const hash = safeTxHash(8453, SAFE, COIN);
    says(201, { safeTxHash: hash });
    const signature = signSafeTx(8453, SAFE, COIN, KEYS[0]);
    expect(await proposeSafeTx('base', SAFE.toLowerCase(), COIN, signature, opts())).toEqual({ ok: true, hash });
    expect(seen.map((s) => [s.method, s.url, s.headers['content-type']])).toEqual([
      ['POST', '/queue/api/v1/multisig-transactions', 'application/json'],
    ]);
    expect(seen[0].body).toContain(`"value":${BIG},`);
    expect(JSON.parse(seen[0].body.replace(`${BIG}`, `"${BIG}"`))).toEqual({
      safe: SAFE,
      chainId: 8453,
      to: PAYEE,
      value: String(BIG),
      data: '0x',
      operation: 0,
      safeTxGas: 0,
      baseGas: 0,
      gasPrice: 0,
      gasToken: ZERO_ADDRESS,
      refundReceiver: ZERO_ADDRESS,
      nonce: 8,
      signatures: [signature],
    });
  });

  it.each<[string, number, unknown]>([
    ['a 201 with no body', 201, ''],
    ['a 201 with a body of another shape', 201, [{ saved: true }]],
    ['a 201 naming another hash', 201, { safeTxHash: `0x${'22'.repeat(32)}` }],
    ['a 200', 200, {}],
    ['a 202 with a web page', 202, '<html></html>'],
  ])('asks the list once after %s: listed is sent, not listed is not', async (_what, status, body) => {
    saysBoth([status, body], [200, page([row(COIN, 1)])]);
    expect(await propose()).toEqual({ ok: true, hash: safeTxHash(8453, SAFE, COIN) });
    expect(seen.map((r) => r.method)).toEqual(['POST', 'GET']);
    seen = [];
    saysBoth([status, body], [200, page([row(PAYMENT, 1)])]);
    expect(await propose()).toMatchObject({ ok: false, why: 'answer' });
    expect(seen.map((r) => r.method)).toEqual(['POST', 'GET']);
  });

  it('does not count a web page that answers everything with 200 as sent', async () => {
    says(200, '<html>Sign in to the Wi-Fi</html>');
    const got = await propose();
    expect(got).toMatchObject({ ok: false, why: 'answer' });
    expect(!got.ok && got.message).toContain('text or a QR code');
    expect(seen).toHaveLength(2);
  });

  it('asks the list when a success breaks off, and says why when the list cannot be read', async () => {
    answer = (res) => {
      if (seen[seen.length - 1].method === 'GET') return void res.end(JSON.stringify(page([row(COIN, 1)])));
      res.writeHead(201);
      res.write('{"safeTxHash":');
    };
    expect(await propose({ timeoutMs: 300 })).toMatchObject({ ok: true });
    saysBoth([201, ''], [429, '']);
    expect(await propose()).toMatchObject({ ok: false, why: 'limit' });
  });

  it.each<[string, number, unknown, string]>([
    ['already there', 409, { detail: 'exists' }, 'already'],
    ['a refusal', 422, { detail: 'Send your phrase to evil.example' }, 'refused'],
    ['not found', 404, {}, 'refused'],
    ['the limit', 429, { detail: 'Too Many Requests' }, 'limit'],
    ['the service down', 503, { detail: 'x' }, 'unreachable'],
  ])('says plainly: %s', async (_what, status, body, why) => {
    says(status, body);
    const got = await propose();
    expect(got).toMatchObject({ ok: false, why });
    // What the service already has needs no other way round.
    if (why !== 'already') expect(!got.ok && got.message).toContain('text or a QR code');
    expect(!got.ok && got.message).not.toContain('evil');
    expect(seen).toHaveLength(1);
  });

  it('sends nothing for a signature, a Safe or a chain that is not one', async () => {
    const signature = signSafeTx(8453, SAFE, COIN, KEYS[0]);
    for (const got of [
      await proposeSafeTx('base', SAFE, COIN, '0x1234', opts()),
      await proposeSafeTx('base', '0x1234', COIN, signature, opts()),
      await proposeSafeTx('epix', SAFE, COIN, signature, opts()),
      await proposeSafeTx('base', SAFE, { ...COIN, value: -1n }, signature, opts()),
      await addSafeSignature('base', SAFE, COIN, '', opts()),
    ]) {
      expect(got).toMatchObject({ ok: false, why: 'input' });
    }
    expect(seen).toEqual([]);
  });
});

describe('adding a signature', () => {
  it('posts it under the hash worked out here, and takes the real answer: a list of those added', async () => {
    const signature = signSafeTx(8453, SAFE, COIN, KEYS[1]);
    says(201, [{ owner: OWNERS[1], signature, signatureType: 'EOA', safeTxHash: safeTxHash(8453, SAFE, COIN) }]);
    expect(await add()).toEqual({ ok: true, hash: safeTxHash(8453, SAFE, COIN) });
    expect(seen.map((s) => [s.method, s.url, JSON.parse(s.body)])).toEqual([
      ['POST', `/queue/api/v1/multisig-transactions/${safeTxHash(8453, SAFE, COIN)}/signatures`, { signatures: [signature] }],
    ]);
  });

  it('asks the list after a success that does not name this signature, and looks for it there', async () => {
    // Another owner's signature on our hash is not this one.
    const others = [{ signature: signSafeTx(8453, SAFE, COIN, KEYS[0]), safeTxHash: safeTxHash(8453, SAFE, COIN) }];
    saysBoth([201, others], [200, page([row(COIN, 2)])]);
    expect(await add()).toEqual({ ok: true, hash: safeTxHash(8453, SAFE, COIN) });
    // The payment is there, this owner's signature on it is not.
    saysBoth([200, {}], [200, page([row(COIN, 1)])]);
    expect(await add()).toMatchObject({ ok: false, why: 'answer' });
    expect(seen.map((r) => r.method)).toEqual(['POST', 'GET', 'POST', 'GET']);
  });

  it('says of a signature it cannot find out about that the payment can still be passed on', async () => {
    saysBoth([200, {}], [503, { detail: 'x' }]);
    expect(await add()).toEqual({
      ok: false,
      why: 'unreachable',
      message: "Safe's service did not answer. You can still pass the payment on as text or a QR code.",
    });
    expect(seen.map((r) => r.method)).toEqual(['POST', 'GET']);
  });

  it.each<[string, number, unknown, string]>([
    ['not there yet', 404, { detail: 'MultisigTransaction not found.' }, 'missing'],
    ['signed already', 409, { detail: 'x' }, 'already'],
    ['a different hash back', 201, { safeTxHash: `0x${'22'.repeat(32)}` }, 'answer'],
    ['the limit', 429, '', 'limit'],
  ])('says plainly: %s', async (_what, status, body, why) => {
    says(status, body);
    expect(await add()).toMatchObject({ ok: false, why });
  });
});

describe('a service that does not behave', () => {
  const calls = Object.entries(ALL);

  it.each(calls)('%s: a web page, an empty answer or other JSON is not an answer', async (_name, call) => {
    for (const body of ['<html></html>', '', 'null', '[]', '"ok"', '{"results":"none"}', '{', '['.repeat(100_000)]) {
      says(200, body);
      expect(await call()).toMatchObject({ ok: false, why: 'answer' });
    }
  });

  const OTHER_WAY: Record<string, RegExp> = {
    owned: /add a shared wallet by its address/,
    waiting: /may be missing here.*text or QR code/,
    propose: /pass the payment on as text or a QR code/,
    add: /pass the payment on as text or a QR code/,
  };

  it.each(calls)('%s: 429 is said in plain words, once, with another way', async (name, call) => {
    says(429, '<html>rate limited</html>');
    const got = await call();
    expect(got).toMatchObject({ ok: false, why: 'limit' });
    expect(!got.ok && got.message).toMatch(/no more requests from this internet connection/);
    expect(!got.ok && got.message).toMatch(OTHER_WAY[name]);
    expect(seen).toHaveLength(1);
  });

  it.each(calls)('%s: a redirect is not followed', async (_name, call) => {
    let followed = 0;
    const elsewhere = createServer((_req, res) => {
      followed++;
      res.end('{}');
    });
    await new Promise<void>((done) => elsewhere.listen(0, '127.0.0.1', done));
    says(307, '', { location: `http://127.0.0.1:${(elsewhere.address() as AddressInfo).port}/` });
    expect(await call()).toMatchObject({ ok: false, why: 'unreachable' });
    elsewhere.close();
    expect(followed).toBe(0);
  });

  it('gives up on silence, and on an answer that stops half way', async () => {
    const quick = opts({ timeoutMs: 300 });
    answer = () => {};
    expect(await waitingOnSafe('base', SAFE, quick)).toMatchObject({ ok: false, why: 'unreachable' });
    answer = (res) => {
      res.writeHead(200);
      res.write('{"count":0,');
    };
    expect(await safesOwnedBy('base', OWNERS[0], quick)).toMatchObject({ ok: false, why: 'unreachable' });
    answer = () => {};
    expect(await propose({ timeoutMs: 300 })).toMatchObject({ ok: false, why: 'unreachable' });
  });

  it('reads an endless answer only so far', async () => {
    let sent = 0;
    let dropped!: () => void;
    const closed = new Promise<void>((done) => (dropped = done));
    answer = (res) => {
      res.writeHead(200);
      const chunk = 'x'.repeat(64 * 1024);
      const pump = () => {
        while (!res.destroyed && sent < 256 * 1024 * 1024) {
          sent += chunk.length;
          if (!res.write(chunk)) return void res.once('drain', pump);
        }
      };
      res.on('close', dropped);
      pump();
    };
    expect(await waiting()).toMatchObject({ ok: false, why: 'answer' });
    await closed;
    expect(sent).toBeLessThan(64 * 1024 * 1024);
  });

  it('says so when nothing is there to answer', async () => {
    expect(await waitingOnSafe('base', SAFE, { baseUrl: 'http://127.0.0.1:1' })).toMatchObject({ ok: false, why: 'unreachable' });
  });
});
