import { describe, it, expect, vi, beforeEach } from 'vitest';

const hoisted = vi.hoisted(() => {
  class NebAddressError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  }
  class NebBuildError extends Error {
    code: string;
    constructor(code: string) {
      super(code);
      this.code = code;
    }
  }
  return {
    NebAddressError,
    NebBuildError,
    decodeNebAddress: vi.fn(),
    buildNebTx: vi.fn(),
    verifyNebTx: vi.fn(),
    readNebAccount: vi.fn(),
    loadNebSends: vi.fn(),
    recordNebSend: vi.fn(),
    settleNebSends: vi.fn(),
    zeroNebAccount: vi.fn(),
  };
});

vi.mock('../services/chain/neb', () => ({
  NebAddressError: hoisted.NebAddressError,
  NebBuildError: hoisted.NebBuildError,
  decodeNebAddress: hoisted.decodeNebAddress,
  nebAddressOfLockHex: () => null,
  buildNebTx: hoisted.buildNebTx,
  verifyNebTx: hoisted.verifyNebTx,
  readNebAccount: hoisted.readNebAccount,
  loadNebSends: hoisted.loadNebSends,
  recordNebSend: hoisted.recordNebSend,
  settleNebSends: hoisted.settleNebSends,
  zeroNebAccount: hoisted.zeroNebAccount,
  pendingNebSend: (records: Array<{ status: string }>) => records.find((r) => r.status === 'pending') ?? null,
  NEB_MAX_INPUTS: 255,
  parseNeb: (t: string) => {
    if (!/^\d+(\.\d{1,8})?$/.test(t)) throw new Error('Enter a valid amount.');
    const [w, f = ''] = t.split('.');
    return BigInt(w) * 100_000_000n + BigInt(f.padEnd(8, '0'));
  },
  formatNeb: (b: bigint) => {
    const s = b.toString().padStart(9, '0');
    const frac = s.slice(-8).replace(/0+$/, '');
    return frac ? `${s.slice(0, -8)}.${frac}` : s.slice(0, -8);
  },
}));

import { buildNebSendPlan, broadcastNebPlan, NebSendError, type NebSendPlan } from './nebSend';

const LOCK = 'ab'.repeat(32);
const TO = 'neb1recipient';
const utxo = (txid: string, index: number, amount = 1_000_000_000n) => ({ txid, index, amount, lockType: 1, height: 1, coinbase: false });
const signed = (over: Record<string, unknown> = {}) => ({
  hex: 'deadbeef',
  txid: 'txid1',
  fee: 10_000n,
  amount: 100_000_000n,
  change: 0n,
  inputs: [utxo('aa', 0), utxo('bb', 1)],
  sizeBytes: 218,
  ...over,
});

function makeAccount() {
  return { secret: new Uint8Array(32), publicKey: new Uint8Array(32), lockData: new Uint8Array(32).fill(0xab), lockHex: LOCK, address: 'neb1own' };
}
function makeRpc(over: Record<string, unknown> = {}) {
  return {
    info: vi.fn(async () => ({ keylocks: false, chainId: 'x' })),
    lockState: vi.fn(async () => ({ state: 'open' })),
    mempool: vi.fn(async () => []),
    send: vi.fn(async () => 'txid1'),
    utxos: vi.fn(),
    history: vi.fn(),
    ...over,
  };
}
function deps(rpc = makeRpc(), accountFn = vi.fn(() => makeAccount())) {
  return { deps: { rpc: rpc as never, walletId: 'w1', account: accountFn as never }, rpc, accountFn };
}
const snap = (over: Record<string, unknown> = {}) => ({
  info: {},
  spendable: [utxo('aa', 0), utxo('bb', 1)],
  maturing: [],
  spendableTotal: 2_000_000_000n,
  maturingTotal: 0n,
  lock: { state: 'open' },
  ...over,
});
const input = { to: TO, amount: '1', sweep: false };

beforeEach(() => {
  for (const k of ['decodeNebAddress', 'buildNebTx', 'verifyNebTx', 'readNebAccount', 'loadNebSends', 'recordNebSend', 'settleNebSends', 'zeroNebAccount'] as const) {
    hoisted[k].mockReset();
  }
  hoisted.decodeNebAddress.mockReturnValue({ lockType: 1, lockData: new Uint8Array(32).fill(0xcd) });
  hoisted.readNebAccount.mockResolvedValue(snap());
  hoisted.settleNebSends.mockResolvedValue([]);
  hoisted.loadNebSends.mockResolvedValue([]);
  hoisted.recordNebSend.mockResolvedValue([]);
  hoisted.buildNebTx.mockReturnValue(signed());
  hoisted.verifyNebTx.mockReturnValue({ txid: 'txid1', fee: 10_000n });
});

async function failure(p: Promise<unknown>): Promise<NebSendError> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(NebSendError);
    return e as NebSendError;
  }
  throw new Error('expected a NebSendError');
}

describe('buildNebSendPlan', () => {
  it('builds a plan with exact figures and zeroes every account copy', async () => {
    const { deps: d, accountFn } = deps();
    const plan = await buildNebSendPlan(d, input);
    expect(plan).toMatchObject({ to: TO, amountNeb: '1', feeNeb: '0.0001', totalNeb: '1.0001', warnings: [] });
    expect(hoisted.buildNebTx.mock.calls[0][0]).toMatchObject({ amount: 100_000_000n, sweep: false });
    expect(hoisted.zeroNebAccount).toHaveBeenCalledTimes(accountFn.mock.calls.length);
  });

  it('recipient: a bad address is refused with a message that says what is wrong', async () => {
    hoisted.decodeNebAddress.mockImplementation(() => {
      throw new hoisted.NebAddressError('prefix');
    });
    const { deps: d, rpc } = deps();
    const e = await failure(buildNebSendPlan(d, input));
    expect(e.code).toBe('recipient');
    expect(e.message).toMatch(/not a NEB address/);
    expect(rpc.info).not.toHaveBeenCalled();
    hoisted.decodeNebAddress.mockImplementation(() => {
      throw new hoisted.NebAddressError('checksum');
    });
    expect((await failure(buildNebSendPlan(d, input))).message).toMatch(/typo/);
  });

  it('pq-not-yet: a type 3 address before keylocks', async () => {
    hoisted.decodeNebAddress.mockReturnValue({ lockType: 3, lockData: new Uint8Array(32) });
    const e = await failure(buildNebSendPlan(deps().deps, input));
    expect(e.code).toBe('pq-not-yet');
    expect(e.message).toBe('The network does not accept this address type yet.');
  });

  it('a type 3 address is accepted once keylocks is on', async () => {
    hoisted.decodeNebAddress.mockReturnValue({ lockType: 3, lockData: new Uint8Array(32) });
    const rpc = makeRpc({ info: vi.fn(async () => ({ keylocks: true })) });
    await buildNebSendPlan(deps(rpc).deps, input);
    expect(hoisted.buildNebTx).toHaveBeenCalled();
  });

  it('lock-state: a closed lock refuses', async () => {
    const rpc = makeRpc({ lockState: vi.fn(async () => ({ state: 'closed', height: 5 })) });
    const e = await failure(buildNebSendPlan(deps(rpc).deps, input));
    expect(e.code).toBe('lock-state');
    expect(hoisted.buildNebTx).not.toHaveBeenCalled();
  });

  it('lock-state: a key attached by other software refuses', async () => {
    const rpc = makeRpc({ lockState: vi.fn(async () => ({ state: 'key', key: 'k' })) });
    expect((await failure(buildNebSendPlan(deps(rpc).deps, input))).code).toBe('lock-state');
  });

  it('lock-state: the fresh read disagreeing also refuses', async () => {
    hoisted.readNebAccount.mockResolvedValue(snap({ lock: { state: 'closed', height: 1 } }));
    expect((await failure(buildNebSendPlan(deps().deps, input))).code).toBe('lock-state');
  });

  it('pending: an earlier send that is not settled blocks', async () => {
    hoisted.settleNebSends.mockResolvedValue([{ txid: 'old', status: 'pending', spent: ['aa:0'] }]);
    const e = await failure(buildNebSendPlan(deps().deps, input));
    expect(e.code).toBe('pending');
    expect(e.message).toBe('Waiting for your last payment to confirm.');
    expect(hoisted.buildNebTx).not.toHaveBeenCalled();
  });

  it('a settled log (confirmed or dropped) does not block, and pending outpoints are never selected', async () => {
    hoisted.settleNebSends.mockResolvedValue([{ txid: 'old', status: 'confirmed', spent: ['aa:0'] }]);
    await buildNebSendPlan(deps().deps, input);
    expect(hoisted.buildNebTx.mock.calls[0][0].utxos).toHaveLength(2);
  });

  it('amount: unparsable, zero and dust are refused', async () => {
    expect((await failure(buildNebSendPlan(deps().deps, { ...input, amount: 'abc' }))).code).toBe('amount');
    expect((await failure(buildNebSendPlan(deps().deps, { ...input, amount: '0' }))).code).toBe('amount');
    hoisted.buildNebTx.mockImplementation(() => {
      throw new hoisted.NebBuildError('dust');
    });
    expect((await failure(buildNebSendPlan(deps().deps, input))).code).toBe('amount');
    expect(hoisted.zeroNebAccount).toHaveBeenCalled();
  });

  it('insufficient stays insufficient', async () => {
    hoisted.buildNebTx.mockImplementation(() => {
      throw new hoisted.NebBuildError('insufficient');
    });
    const e = await failure(buildNebSendPlan(deps().deps, input));
    expect(e.code).toBe('insufficient');
    expect(e.message).toMatch(/Not enough NEB/);
  });

  it('build: fee-cap, too-many-inputs, self-check and unknown errors map to build', async () => {
    for (const code of ['fee-cap', 'too-many-inputs', 'self-check']) {
      hoisted.buildNebTx.mockImplementation(() => {
        throw new hoisted.NebBuildError(code);
      });
      expect((await failure(buildNebSendPlan(deps().deps, input))).code).toBe('build');
    }
    hoisted.buildNebTx.mockImplementation(() => {
      throw new Error('weird');
    });
    expect((await failure(buildNebSendPlan(deps().deps, input))).code).toBe('build');
  });

  it('network: a failing info call says nothing was sent', async () => {
    const rpc = makeRpc({ info: vi.fn(async () => { throw new Error('fetch failed'); }) });
    const e = await failure(buildNebSendPlan(deps(rpc).deps, input));
    expect(e.code).toBe('network');
    expect(e.message).toMatch(/Nothing was sent/);
  });

  it('network: a failing read is a network error', async () => {
    hoisted.readNebAccount.mockRejectedValue(new Error('x'));
    expect((await failure(buildNebSendPlan(deps().deps, input))).code).toBe('network');
  });

  it('locked: an account that cannot be produced', async () => {
    const accountFn = vi.fn(() => { throw new Error('locked'); });
    const e = await failure(buildNebSendPlan(deps(makeRpc(), accountFn).deps, input));
    expect(e.code).toBe('locked');
  });

  it('warns about more than 255 outputs on a sweep, about maturing coins, and a send to self', async () => {
    hoisted.readNebAccount.mockResolvedValue(
      snap({ spendable: Array.from({ length: 256 }, (_, i) => utxo('t', i)), maturingTotal: 250_000_000n }),
    );
    hoisted.decodeNebAddress.mockReturnValue({ lockType: 1, lockData: new Uint8Array(32).fill(0xab) });
    const plan = await buildNebSendPlan(deps().deps, { to: TO, amount: '', sweep: true });
    expect(hoisted.buildNebTx.mock.calls[0][0]).toMatchObject({ sweep: true, amount: 0n });
    expect(plan.warnings).toHaveLength(3);
    expect(plan.warnings[0]).toMatch(/255/);
    expect(plan.warnings[0]).toMatch(/after this payment confirms/);
    expect(plan.warnings[1]).toBe('2.5 NEB is still maturing (mining rewards) and is not included.');
    expect(plan.warnings[2]).toMatch(/same wallet/);
  });

  it('no 255 warning for a sweep of 255 or fewer outputs', async () => {
    const plan = await buildNebSendPlan(deps().deps, { to: TO, amount: '', sweep: true });
    expect(plan.warnings).toEqual([]);
  });
});

describe('broadcastNebPlan', () => {
  const plan = (): NebSendPlan => ({ signed: signed() as never, to: TO, amountNeb: '1', feeNeb: '0.0001', totalNeb: '1.0001', warnings: [] });

  it('verifies once more, sends, records a pending send with outpoints and decimal strings', async () => {
    const { deps: d, rpc } = deps();
    const r = await broadcastNebPlan(d, plan());
    expect(r).toEqual({ txid: 'txid1' });
    const spent = hoisted.verifyNebTx.mock.calls[0][1];
    expect(spent).toHaveLength(2);
    expect(spent[0]).toMatchObject({ amount: 1_000_000_000n, lockType: 1 });
    expect(rpc.send).toHaveBeenCalledWith('deadbeef');
    const rec = hoisted.recordNebSend.mock.calls[0][1];
    expect(rec).toMatchObject({ txid: 'txid1', to: TO, amount: '100000000', fee: '10000', spent: ['aa:0', 'bb:1'], status: 'pending' });
    expect(hoisted.zeroNebAccount).toHaveBeenCalled();
  });

  it('build: a failing self-check or a changed txid sends nothing', async () => {
    hoisted.verifyNebTx.mockImplementation(() => { throw new Error('bad sig'); });
    const { deps: d, rpc } = deps();
    expect((await failure(broadcastNebPlan(d, plan()))).code).toBe('build');
    hoisted.verifyNebTx.mockReturnValue({ txid: 'other', fee: 10_000n });
    expect((await failure(broadcastNebPlan(d, plan()))).code).toBe('build');
    expect(rpc.send).not.toHaveBeenCalled();
    expect(hoisted.recordNebSend).not.toHaveBeenCalled();
  });

  it('pending: refuses while another send is pending (double click)', async () => {
    hoisted.loadNebSends.mockResolvedValue([{ status: 'pending' }]);
    const { deps: d, rpc } = deps();
    expect((await failure(broadcastNebPlan(d, plan()))).code).toBe('pending');
    expect(rpc.send).not.toHaveBeenCalled();
  });

  it('network: info failing before the send says nothing was sent', async () => {
    const rpc = makeRpc({ info: vi.fn(async () => { throw new Error('down'); }) });
    const e = await failure(broadcastNebPlan(deps(rpc).deps, plan()));
    expect(e.code).toBe('network');
    expect(hoisted.recordNebSend).not.toHaveBeenCalled();
  });

  it('txid-mismatch: records the send FIRST (it is out), then throws', async () => {
    const rpc = makeRpc({ send: vi.fn(async () => 'different') });
    const e = await failure(broadcastNebPlan(deps(rpc).deps, plan()));
    expect(e.code).toBe('txid-mismatch');
    expect(hoisted.recordNebSend).toHaveBeenCalledTimes(1);
    expect(hoisted.recordNebSend.mock.calls[0][1].txid).toBe('txid1');
  });

  it('HTTP 504 after the request left: recorded pending and NOT reported as not sent', async () => {
    const rpc = makeRpc({ send: vi.fn(async () => { throw Object.assign(new Error('gateway timeout'), { kind: 'http', status: 504 }); }) });
    const e = await failure(broadcastNebPlan(deps(rpc).deps, plan()));
    expect(e.code).toBe('network');
    expect(e.message).toMatch(/may have gone out/);
    expect(e.message).not.toMatch(/nothing was sent/i);
    expect(hoisted.recordNebSend).toHaveBeenCalledTimes(1);
    expect(hoisted.recordNebSend.mock.calls[0][1].status).toBe('pending');
  });

  it('a dropped connection and an unknown error are treated the same way', async () => {
    for (const err of [Object.assign(new Error('x'), { kind: 'network', status: 0 }), new Error('mystery')]) {
      hoisted.recordNebSend.mockClear();
      const rpc = makeRpc({ send: vi.fn(async () => { throw err; }) });
      const e = await failure(broadcastNebPlan(deps(rpc).deps, plan()));
      expect(e.message).toMatch(/may have gone out/);
      expect(hoisted.recordNebSend).toHaveBeenCalledTimes(1);
    }
  });

  it('a node refusal is "not sent" and records nothing', async () => {
    const rpc = makeRpc({ send: vi.fn(async () => { throw Object.assign(new Error('fee too low'), { kind: 'rpc', code: -1, status: 200 }); }) });
    const e = await failure(broadcastNebPlan(deps(rpc).deps, plan()));
    expect(e.code).toBe('build');
    expect(e.message).toMatch(/refused/);
    expect(e.message).toMatch(/Nothing was sent/);
    expect(hoisted.recordNebSend).not.toHaveBeenCalled();
  });

  it('an "already known" refusal means it is out: recorded pending', async () => {
    const rpc = makeRpc({ send: vi.fn(async () => { throw Object.assign(new Error('transaction already known'), { kind: 'rpc' }); }) });
    await failure(broadcastNebPlan(deps(rpc).deps, plan()));
    expect(hoisted.recordNebSend).toHaveBeenCalledTimes(1);
  });

  it('a failing local write does not hide a successful send', async () => {
    hoisted.recordNebSend.mockRejectedValue(new Error('quota'));
    expect(await broadcastNebPlan(deps().deps, plan())).toEqual({ txid: 'txid1' });
  });
});
