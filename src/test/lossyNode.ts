// A test's fake EVM node, made to lose things as a phone's network does.
//
// It wraps the test's own `fetch` stand-in. While `lost` is on, a transaction handed over is TAKEN by the
// node and its answer never arrives; while `offline` is on, nothing arrives at all, in either direction.
// It also answers what a wallet asks to learn what became of a transaction: the same bytes handed over
// again ("already known", as a real node says), and the transaction by its hash. Everything else is the
// wrapped fake's to answer.
import { keccak_256 } from '@noble/hashes/sha3';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';

interface Req {
  id: number;
  method: string;
  params: unknown[];
}

export interface LossyNode {
  fetch: typeof fetch;
  /** A hand-over is lost: true, the node takes the transaction and its answer never arrives; 'before', the
   *  transaction never reaches the node. */
  lost: boolean | 'before';
  /** No request reaches the node. */
  offline: boolean;
  /** The node refuses the next transaction it is handed, with these words. */
  refuseNext: string | null;
  /** Every DISTINCT signed transaction the node took, in order: one entry is one payment. */
  taken: string[];
  /** The node keeps back its answer to the next `method` until released; `asked` resolves once it has the
   *  request. */
  holdNext(method: string): { asked: Promise<void>; release: () => void };
}

const hashOf = (raw: string) => `0x${bytesToHex(keccak_256(hexToBytes(raw.slice(2))))}`;

export function lossyNode(inner: (url: string | URL | Request, init?: RequestInit) => Promise<Response>): LossyNode {
  let held: { method: string; arrived: () => void; gate: Promise<void> } | null = null;
  const node: LossyNode = {
    lost: false,
    offline: false,
    refuseNext: null,
    taken: [],
    holdNext(method) {
      let arrived!: () => void;
      let release!: () => void;
      const asked = new Promise<void>((resolve) => (arrived = resolve));
      const gate = new Promise<void>((resolve) => (release = resolve));
      held = { method, arrived, gate };
      return { asked, release };
    },
    fetch: (async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      if (init?.method !== 'POST' || typeof init.body !== 'string') return inner(url, init);
      let body: Req | Req[];
      try {
        body = JSON.parse(init.body) as Req | Req[];
      } catch {
        return inner(url, init);
      }
      const reqs = Array.isArray(body) ? body : [body];
      if (!reqs.every((r) => r && typeof r.method === 'string')) return inner(url, init);
      if (node.offline) throw new TypeError('Failed to fetch');
      const hands = reqs.some((r) => r.method === 'eth_sendRawTransaction');
      if (node.lost === 'before' && hands) throw new TypeError('Failed to fetch');
      const one = async (req: Req): Promise<unknown> => {
        const fail = (message: string) => ({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message } });
        if (req.method === 'eth_sendRawTransaction') {
          const raw = String(req.params[0]);
          if (node.taken.includes(raw)) return fail('already known');
          if (node.refuseNext !== null) {
            const words = node.refuseNext;
            node.refuseNext = null;
            return fail(words);
          }
          node.taken.push(raw);
        }
        if (req.method === 'eth_getTransactionByHash') {
          const hash = String(req.params[0]).toLowerCase();
          return { jsonrpc: '2.0', id: req.id, result: node.taken.some((raw) => hashOf(raw) === hash) ? { hash } : null };
        }
        return (await inner(url, { ...init, body: JSON.stringify(req) })).json();
      };
      const answers: unknown[] = [];
      for (const req of reqs) answers.push(await one(req));
      if (held && reqs.some((r) => r.method === held?.method)) {
        const { arrived, gate } = held;
        held = null;
        arrived();
        await gate;
      }
      if (node.lost && hands) throw new TypeError('Failed to fetch');
      return new Response(JSON.stringify(Array.isArray(body) ? answers : answers[0]), { status: 200 });
    }) as typeof fetch,
  };
  return node;
}
