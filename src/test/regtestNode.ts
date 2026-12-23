// A real Evrmore node, driven through its own command line, for the tests that have this code's
// transactions judged by one. EVR_CLI says how to reach it; a test skips itself when CLI is empty:
//   EVR_CLI="/path/to/evrmore-cli -regtest -datadir=... -rpcport=..." npx vitest run <test>
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

export const CLI = (process.env.EVR_CLI ?? '').split(' ').filter(Boolean);

const argsOf = (args: unknown[]) => [...CLI.slice(1), ...args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a)))];
function said<T>(out: string): T {
  try {
    return JSON.parse(out.trim()) as T;
  } catch {
    return out.trim() as T;
  }
}
export function node<T = string>(...args: unknown[]): T {
  return said(execFileSync(CLI[0], argsOf(args), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
}
/** The same without holding the thread, for what answers while sockets are open. */
export async function nodeLater<T = string>(...args: unknown[]): Promise<T> {
  return said((await promisify(execFile)(CLI[0], argsOf(args), { encoding: 'utf8' })).stdout);
}
export const mine = (blocks = 1) => node('generatetoaddress', blocks, node('getnewaddress'));
export const tip = () => node<{ blocks: number; mediantime: number }>('getblockchaininfo');

/** Sends it if the node's mempool takes it, and mines it; the node's reason if not. */
export function send(rawHex: string): string {
  const [result] = node<{ allowed: boolean; 'reject-reason'?: string }[]>('testmempoolaccept', [rawHex]);
  if (!result.allowed) return result['reject-reason'] ?? 'refused';
  node('sendrawtransaction', rawHex);
  mine();
  return 'accepted';
}
export const judge = (rawHex: string) => !!node<{ allowed: boolean }[]>('testmempoolaccept', [rawHex])[0].allowed;

export interface Row {
  txid: string;
  outputIndex: number;
  satoshis: number;
  script: string;
  height: number;
}
export const rows = (address: string, assetName?: string) =>
  node<Row[]>('getaddressutxos', { addresses: [address], ...(assetName ? { assetName } : {}) });
