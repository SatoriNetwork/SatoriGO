// A fake Base for the sweep's tests: SatoriToken and SatoriAirdrop as far as the sweep touches them,
// with the reverts of the real ones, and a node that can be behind, slow to mine or wrong. A permit is
// checked against the domain separator read from the token on Base, never one computed by the wallet.
import * as secp256k1 from '@noble/secp256k1';
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from '@noble/hashes/utils';
import { MULTICALL3, SATORI_REWARD_CONTRACTS, decodeSignedTx, publicKeyToEvmAddress, recoverTxPublicKey } from '../services/chain/evm';
import { answerAggregate3 } from '../services/chain/evm/testing/multicall3';
import { SATORI_BASE_TOKEN } from '../services/assetNotes';

/** DOMAIN_SEPARATOR() of 0xd0a5bFF2789230b0fb1Bd989fc7CE7084c947E17 on Base, read 2026-12-23. */
const DOMAIN_SEPARATOR = '151fc158fd83db778d21740b9d22f4a1e8e456748539875ddd72f77ffac7aa8b';
const PERMIT_TYPE = 'Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)';
const TOKEN = SATORI_BASE_TOKEN.toLowerCase();
const AIRDROP = SATORI_REWARD_CONTRACTS.airdrop.toLowerCase();
const DAY = 86_400n;
/** What the token's hook adds for each side that has staked or predicted, at the dearest read on Base: one that delegates. */
const HOOK_GAS = 140_000n;

const word = (v: bigint | number) => BigInt(v).toString(16).padStart(64, '0');
const wordsOf = (data: string): string[] => data.slice(10).match(/.{64}/g) ?? [];
const addr = (w: string) => `0x${w.slice(24)}`;
const num = (w: string) => BigInt(`0x${w}`);
const hashOf = (raw: string) => `0x${bytesToHex(keccak_256(hexToBytes(raw.slice(2))))}`;

interface Ledger {
  owed: Map<string, bigint>;
  held: Map<string, bigint>;
  allowed: Map<string, bigint>;
  nonces: Map<string, bigint>;
  lockedUntil: Map<string, bigint>;
}
const copy = (l: Ledger): Ledger => ({
  owed: new Map(l.owed),
  held: new Map(l.held),
  allowed: new Map(l.allowed),
  nonces: new Map(l.nonces),
  lockedUntil: new Map(l.lockedUntil),
});

export type SweepTx =
  | { kind: 'claim'; from: string; users: string[] }
  | { kind: 'permit'; from: string; owner: string; spender: string; value: bigint; deadline: bigint; nonce: bigint }
  | { kind: 'move'; from: string; owner: string; to: string; value: bigint }
  | { kind: 'other'; from: string };

export class SatoriChain {
  /** Accounts that have staked or predicted: a claim or a move to one costs more, and a move from one. */
  told = new Set<string>();
  /** The token runs its hook for them, and says they have not. */
  toldUnsaid = false;
  now: Ledger = { owed: new Map(), held: new Map(), allowed: new Map(), nonces: new Map(), lockedUntil: new Map() };
  private before: Ledger = copy(this.now);
  eth = 10n ** 18n;
  baseFee = 5_000_000n;
  /** The L1 part of each transaction's fee. */
  l1Fee = 1_000n;
  /** The contracts the Satori server names. */
  server: 'ours' | 'others' | 'silent' = 'ours';
  /** The chain's clock, which need not be the phone's. */
  time = BigInt(Math.floor(Date.now() / 1000)) + 7_200n;
  /** Every transaction mined, in order, and what it cost. */
  mined: SweepTx[] = [];
  spent = 0n;
  private receipts = new Map<string, Record<string, string>>();
  private waiting: string[] = [];
  /** Takes transactions and mines none until mine(). */
  holdsBack = false;
  /** After each transaction, this many reads are answered as of before it. */
  behind = 0;
  /** Reads that another node, not behind, answers before those. */
  freshFirst = 0;
  private fresh = 0;
  private stale = 0;
  /** The next transaction is mined and reverts. */
  revertNext = false;
  /** The next transaction is mined, and refused all the same in the answer. */
  refuseAfterMining: string | null = null;
  /** A read that fails inside the request. */
  spoil: (address: string, selector: string) => boolean = () => false;
  /** Selectors the token was read with. */
  asked = new Set<string>();
  /** Told after each transaction mined. */
  onMined: (tx: SweepTx, count: number) => void = () => {};

  owe = (a: string, v: bigint) => this.now.owed.set(a.toLowerCase(), v);
  hold = (a: string, v: bigint) => this.now.held.set(a.toLowerCase(), v);
  lock = (a: string, rounds: bigint) => this.now.lockedUntil.set(a.toLowerCase(), this.time / DAY + rounds);
  held = (a: string) => this.now.held.get(a.toLowerCase()) ?? 0n;
  owed = (a: string) => this.now.owed.get(a.toLowerCase()) ?? 0n;
  allowance = (owner: string, spender: string) => this.now.allowed.get(`${owner}>${spender}`.toLowerCase()) ?? 0n;
  of = <K extends SweepTx['kind']>(kind: K) => this.mined.filter((t): t is Extract<SweepTx, { kind: K }> => t.kind === kind);

  /** Runs a call on `l`; throws the revert. */
  private run(l: Ledger, from: string, to: string, data: string): { tx: SweepTx; gas: bigint } {
    const selector = data.slice(0, 10);
    const w = wordsOf(data);
    if (to === AIRDROP && selector === '0xe4174832') {
      const users = w.slice(2, 2 + Number(num(w[1]))).map(addr);
      const hooks = users.filter((u) => this.told.has(u) && (l.owed.get(u) ?? 0n) > 0n).length;
      for (const u of users) {
        l.held.set(u, (l.held.get(u) ?? 0n) + (l.owed.get(u) ?? 0n));
        l.owed.set(u, 0n);
      }
      return { tx: { kind: 'claim', from, users }, gas: 40_000n + 57_000n * BigInt(users.length) + HOOK_GAS * BigInt(hooks) };
    }
    if (to === TOKEN && selector === '0xd505accf') {
      const [owner, spender] = [addr(w[0]), addr(w[1])];
      const [value, deadline] = [num(w[2]), num(w[3])];
      if (this.time > deadline) throw new Error('ERC2612ExpiredSignature');
      const nonce = l.nonces.get(owner) ?? 0n;
      const struct = keccak_256(hexToBytes(bytesToHex(keccak_256(utf8ToBytes(PERMIT_TYPE))) + w[0] + w[1] + w[2] + word(nonce) + w[3]));
      const digest = keccak_256(concatBytes(new Uint8Array([0x19, 0x01]), hexToBytes(DOMAIN_SEPARATOR), struct));
      const signer = secp256k1.Signature.fromCompact(w[5] + w[6]).addRecoveryBit(Number(num(w[4])) - 27).recoverPublicKey(digest);
      if (publicKeyToEvmAddress(signer.toRawBytes(false)).toLowerCase() !== owner) throw new Error('ERC2612InvalidSigner');
      l.nonces.set(owner, nonce + 1n);
      l.allowed.set(`${owner}>${spender}`, value);
      return { tx: { kind: 'permit', from, owner, spender, value, deadline, nonce }, gas: 76_000n };
    }
    if (to === TOKEN && selector === '0x23b872dd') {
      const [owner, dest, value] = [addr(w[0]), addr(w[1]), num(w[2])];
      const allowed = l.allowed.get(`${owner}>${from}`) ?? 0n;
      if (allowed < value) throw new Error('ERC20InsufficientAllowance');
      const until = l.lockedUntil.get(owner) ?? 0n;
      if (until !== 0n && until >= this.time / DAY) throw new Error('Locked()');
      if ((l.held.get(owner) ?? 0n) < value) throw new Error('ERC20InsufficientBalance');
      l.allowed.set(`${owner}>${from}`, allowed - value);
      l.held.set(owner, l.held.get(owner)! - value);
      l.held.set(dest, (l.held.get(dest) ?? 0n) + value);
      return { tx: { kind: 'move', from, owner, to: dest, value }, gas: 64_000n + HOOK_GAS * BigInt([owner, dest].filter((a) => this.told.has(a)).length) };
    }
    return { tx: { kind: 'other', from }, gas: 25_000n };
  }

  private mineOne(raw: string): void {
    const { tx } = decodeSignedTx(raw);
    const from = publicKeyToEvmAddress(recoverTxPublicKey(raw)).toLowerCase();
    const next = copy(this.now);
    let status: '0x1' | '0x0' = '0x0';
    let done: SweepTx = { kind: 'other', from };
    let gas = 30_000n;
    try {
      if (this.revertNext) throw new Error('reverted');
      ({ tx: done, gas } = this.run(next, from, tx.to.toLowerCase(), `0x${bytesToHex(tx.data)}`));
      if (gas > tx.gasLimit) throw new Error('out of gas');
      status = '0x1';
    } catch {
      /* mined, and reverted */
    }
    this.revertNext = false;
    const cost = gas * this.baseFee + this.l1Fee;
    this.eth -= cost;
    this.spent += cost;
    if (status === '0x1') {
      this.before = this.now;
      this.now = next;
      this.stale = this.behind;
      this.fresh = this.freshFirst;
    }
    const hex = (v: bigint) => `0x${v.toString(16)}`;
    this.receipts.set(hashOf(raw), { status, gasUsed: hex(gas), effectiveGasPrice: hex(this.baseFee), l1Fee: hex(this.l1Fee) });
    this.time += 2n;
    this.mined.push(done);
    this.onMined(done, this.mined.length);
  }

  mine(): void {
    for (const raw of this.waiting.splice(0)) this.mineOne(raw);
  }

  private read(l: Ledger, to: string, data: string): string | null {
    const selector = data.slice(0, 10);
    const w = wordsOf(data);
    const a = w[0] ? addr(w[0]) : '';
    if (to === TOKEN) this.asked.add(selector);
    if (this.spoil(a, selector)) return null;
    const ok = (v: bigint | undefined) => `0x${word(v ?? 0n)}`;
    if (to === MULTICALL3.toLowerCase() && selector === '0x0f28c97d') return ok(this.time);
    if (to === AIRDROP && selector === '0x77d58e32') return ok(l.owed.get(a));
    if (to === TOKEN && selector === '0x70a08231') return ok(l.held.get(a));
    if (to === TOKEN && selector === '0xdd62ed3e') return ok(l.allowed.get(`${a}>${addr(w[1])}`));
    if (to === TOKEN && selector === '0x7ecebe00') return ok(l.nonces.get(a));
    if (to === TOKEN && selector === '0xb4fb3ee3') return ok(this.told.has(a) && !this.toldUnsaid ? 1n : 0n);
    if (to === TOKEN && selector === '0x481d7b10') return ok(l.lockedUntil.get(a));
    if (selector === '0x60d8fdd8') return `0x${word(0)}${word(1)}`;
    return ok(0n);
  }

  private answer(method: string, params: unknown[]): unknown {
    const hex = (v: bigint | number) => `0x${BigInt(v).toString(16)}`;
    const { from = '', to = '', data = '0x' } = (params[0] ?? {}) as { from?: string; to?: string; data?: string };
    switch (method) {
      case 'eth_chainId':
        return '0x2105';
      case 'eth_blockNumber':
        return hex(256 + this.mined.length);
      case 'eth_getBalance':
        return hex(this.eth);
      case 'eth_getTransactionCount':
        return hex(this.mined.length + (params[1] === 'pending' ? this.waiting.length : 0));
      case 'eth_gasPrice':
        return hex(this.baseFee);
      case 'eth_feeHistory':
        return { baseFeePerGas: Array(6).fill(hex(this.baseFee)), reward: Array(5).fill(['0x1', '0x1', '0x1']) };
      case 'eth_estimateGas':
        return hex(this.run(copy(this.now), from.toLowerCase(), to.toLowerCase(), data).gas);
      case 'eth_sendRawTransaction': {
        const raw = String(params[0]);
        this.waiting.push(raw);
        if (!this.holdsBack) this.mine();
        if (this.refuseAfterMining) {
          const words = this.refuseAfterMining;
          this.refuseAfterMining = null;
          throw new Error(words);
        }
        return hashOf(raw);
      }
      case 'eth_getTransactionReceipt': {
        const receipt = this.receipts.get(String(params[0]).toLowerCase());
        return receipt ? { ...receipt, transactionHash: params[0] } : null;
      }
      case 'eth_call': {
        if (to.toLowerCase() === '0x420000000000000000000000000000000000000f') return `0x${word(this.l1Fee)}`;
        const late = this.fresh === 0 && this.stale > 0;
        const l = late ? this.before : this.now;
        if (this.fresh > 0) this.fresh--;
        else if (late) this.stale--;
        const result =
          to.toLowerCase() === MULTICALL3.toLowerCase() && data.startsWith('0x82ad56cb')
            ? answerAggregate3(data, (t, d) => this.read(l, t.toLowerCase(), d))
            : this.read(l, to.toLowerCase(), data);
        if (result === null) throw new Error('execution reverted');
        return result;
      }
      default:
        throw new Error('not here');
    }
  }

  fetch = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    if (String(url).includes('/api/v1/base/config')) {
      if (this.server === 'silent') throw new TypeError('Failed to fetch');
      const airdrop = this.server === 'others' ? `0x${'22'.repeat(20)}` : SATORI_REWARD_CONTRACTS.airdrop;
      return new Response(JSON.stringify({ ...SATORI_REWARD_CONTRACTS, airdrop }), { status: 200 });
    }
    if (init?.method !== 'POST') return new Response('{}', { status: 404 });
    const one = ({ id, method, params }: { id: number; method: string; params: unknown[] }) => {
      try {
        return { jsonrpc: '2.0', id, result: this.answer(method, params) };
      } catch (err) {
        return { jsonrpc: '2.0', id, error: { code: 3, message: (err as Error).message } };
      }
    };
    const body = JSON.parse(String(init.body));
    return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { status: 200 });
  };
}
