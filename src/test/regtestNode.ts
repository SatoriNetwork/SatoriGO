// A real Evrmore node, driven through its own command line, for the tests that have this code's
// transactions judged by one. EVR_CLI says how to reach it; a test skips itself when CLI is empty:
//   EVR_CLI="/path/to/evrmore-cli -regtest -datadir=... -rpcport=..." npx vitest run <test>
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';

export const CLI = (process.env.EVR_CLI ?? '').split(' ').filter(Boolean);

/** The most of one argument a command line takes is 128 KB, and a transaction as large as a node relays is 200 KB of
 *  hex: with such a one, what follows the method goes in by the command's own -stdin, a line each. */
function called(args: unknown[]): { args: string[]; input?: string } {
  const [method, ...rest] = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a)));
  return rest.some((a) => a.length > 100_000)
    ? { args: [...CLI.slice(1), '-stdin', method], input: rest.join('\n') }
    : { args: [...CLI.slice(1), method, ...rest] };
}
function said<T>(out: string): T {
  try {
    return JSON.parse(out.trim()) as T;
  } catch {
    return out.trim() as T;
  }
}
export function node<T = string>(...args: unknown[]): T {
  const { args: line, input } = called(args);
  return said(execFileSync(CLI[0], line, { encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }));
}
/** The same without holding the thread, for what answers while sockets are open. */
export async function nodeLater<T = string>(...args: unknown[]): Promise<T> {
  const { args: line, input } = called(args);
  const answer = promisify(execFile)(CLI[0], line, { encoding: 'utf8' });
  if (input !== undefined) answer.child.stdin?.end(input);
  return said((await answer).stdout);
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
