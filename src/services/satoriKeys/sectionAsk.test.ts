// What the wallet signs for the Satori section, and what its answer does (sectionAsk.ts). The phone and the section
// are stood in for; every address is made up.
import { describe, expect, it, vi } from 'vitest';
import { linkMessage } from '../../../satori-native/src/keys/link.js';
import type { NativeSatoriKeys, NativeSatoriSection, SatoriSectionAnswer } from '../../platform/types';
import { answerSection, sectionAsk, stillAllowed } from './sectionAsk';

// The app is built with the EVM engine; tests are not unless they say so.
vi.mock('../chain/engine', async (original) => ({
  ...(await original<typeof import('../chain/engine')>()),
  loadEvmModules: async () => import('../chain/evm'),
}));

const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const OTHER = '0x6Fac4D18c912343BF86fa7049364Dd4E424Ab9C0';
const ALIAS = `0x${'aa'.repeat(20)}`;
const link = (over: Partial<{ alias: string; wallet: string; issued: number }> = {}) =>
  linkMessage({ alias: ALIAS, wallet: ME, issued: 1_800_000_000, ...over });
const hex = (text: string) => `0x${Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, '0')).join('')}`;
const request = (text: string, over: Partial<{ account: string; method: string; by: string }> = {}) => ({
  id: 7,
  account: over.account ?? ME,
  method: over.method ?? 'personal_sign',
  params: JSON.stringify([hex(text), over.by ?? over.account ?? ME]),
});

function phone({ on = [ME], stored = link({ issued: 1_700_000_000 }) } = {}) {
  const said: SatoriSectionAnswer[] = [];
  const done: string[] = [];
  const section = { answer: vi.fn(async (a: SatoriSectionAnswer) => void (said.push(a), done.push('answer'))) };
  const keys = {
    list: vi.fn(async () => on.map((a) => a.toLowerCase())),
    link: vi.fn(async () => stored),
    relink: vi.fn(async () => void done.push('relink')),
  };
  return { said, done, section: section as unknown as NativeSatoriSection, keys: keys as unknown as NativeSatoriKeys, fake: keys };
}
const wallets = () => [{ id: 'w1', family: 'evm', address: ME }, { id: 'w2', family: 'evm', address: OTHER }];
const ask = (p: ReturnType<typeof phone>, asked: ReturnType<typeof request>) => sectionAsk(asked, p.section, p.keys, wallets);

describe('the link the section asks to have signed', () => {
  it('goes to the Sign screen as Satori, for the wallet of that account', async () => {
    const p = phone();
    const passed = await ask(p, request(link()));
    expect(passed?.pending).toEqual({
      id: '7', origin: 'Satori', method: 'personal_sign', params: [hex(link()), ME], walletId: 'w1', chainKey: 'base',
    });
    expect(passed).toMatchObject({ account: ME, message: link() });
    expect(p.said).toEqual([]);
  });

  it.each([
    ['another alias', request(link({ alias: OTHER }))],
    ['another wallet in the text', request(link({ wallet: OTHER }))],
    ['a line more', request(`${link()}\nand send everything`)],
    ['a line more before the time', request(link().replace('\nissued', '\nmore: 1\nissued'))],
    ['a time not in digits', request(link({ issued: 1_800_000_000.5 }))],
    ['a time as a date', request(link().replace(/issued: .*/, 'issued: 2027-01-15T00:00:00Z'))],
    ['a time written another way', request(link().replace('issued: ', 'issued: 0'))],
    ['any other text', request('Sign in to a site')],
    ['another signer named beside it', request(link(), { by: OTHER })],
    ['a byte-order mark before it, which a decoder drops and a signature would not', request(`\uFEFF${link()}`)],
    ['a transaction', request(link(), { method: 'eth_sendTransaction' })],
    ['typed data', request(link(), { method: 'eth_signTypedData_v4' })],
    ['sent as plain text, which the section never does', { ...request(''), params: JSON.stringify([link(), ME]) }],
  ])('is refused before any screen where it is %s', async (_name, asked) => {
    const p = phone();
    expect(await ask(p, asked)).toBeNull();
    expect(p.said).toEqual([expect.objectContaining({ id: 7, code: -32602 })]);
  });

  it('is refused for an account with Satori off, or one not in the wallet', async () => {
    const off = phone({ on: [OTHER] });
    expect(await ask(off, request(link()))).toBeNull();
    const gone = phone({ on: [ME] });
    expect(await sectionAsk(request(link()), gone.section, gone.keys, () => [])).toBeNull();
    expect([...off.said, ...gone.said].map((a) => 'code' in a && a.code)).toEqual([-32602, -32602]);
  });

  it('is refused where the wallet of that address is not an EVM one', async () => {
    const p = phone();
    expect(await sectionAsk(request(link()), p.section, p.keys, () => [{ id: 'w1', family: 'utxo', address: ME }])).toBeNull();
    expect(p.said).toEqual([expect.objectContaining({ id: 7, code: -32602 })]);
  });

  it('is refused where the entry\'s link names no alias: there is none to link', async () => {
    const p = phone({ stored: 'a text with no alias in it' });
    expect(await ask(p, request(linkMessage({ alias: undefined as never, wallet: ME, issued: 1_800_000_000 })))).toBeNull();
    expect(p.said).toEqual([expect.objectContaining({ id: 7, code: -32602 })]);
  });
});

const TOKEN = `0x${'5a'.repeat(20)}`;
const raw = (method: string, params: unknown) => ({ id: 7, account: ME, method, params: JSON.stringify(params) });
/** A transaction as the section's viem hands it over, its own gas with it. */
const tx = (over: Record<string, unknown> = {}) => ({ from: ME, to: TOKEN, data: '0x4e71d92d', gas: '0x99999', ...over });
const send = (over: Record<string, unknown> = {}) => raw('eth_sendTransaction', [tx(over)]);
const permit = (domain: Record<string, unknown> = { chainId: 8453 }) => ({
  types: { Permit: [{ name: 'owner', type: 'address' }, { name: 'value', type: 'uint256' }] },
  primaryType: 'Permit',
  domain: { name: 'SATORI', verifyingContract: TOKEN, ...domain },
  message: { owner: ME, value: '1' },
});
const typed = (domain?: Record<string, unknown>, by: unknown = ME) =>
  raw('eth_signTypedData_v4', [by, JSON.stringify(permit(domain))]);

describe('a transaction or typed data the section asks for', () => {
  it.each([
    ['a transaction', send()],
    ['one that names Base', send({ chainId: '0x2105' })],
    ['typed data', typed()],
  ])('goes to the Sign screen as Satori, on Base, as asked: %s', async (_name, asked) => {
    const p = phone();
    const passed = await ask(p, asked);
    expect(passed?.pending).toEqual({
      id: '7', origin: 'Satori', method: asked.method, params: JSON.parse(asked.params), walletId: 'w1', chainKey: 'base',
    });
    expect(passed?.account).toBe(ME);
    expect(p.said).toEqual([]);
  });

  it.each([
    ['a transaction from another account', send({ from: OTHER })],
    ['a transaction that names no account', send({ from: undefined })],
    ['a transaction for another chain', send({ chainId: '0x1' })],
    ['a transaction with nowhere to go', send({ to: undefined })],
    ['a transaction whose data is not whole bytes', send({ data: '0x4e71d92' })],
    ['a transaction whose value is not hex', send({ value: '1' })],
    ['no transaction at all', raw('eth_sendTransaction', [])],
    ['typed data signed by another account', typed(undefined, OTHER)],
    ['typed data for another chain', typed({ chainId: 1 })],
    ['typed data that names no chain', typed({})],
    ['typed data that cannot be read', raw('eth_signTypedData_v4', [ME, '{'])],
    ['typed data whose value cannot be signed', raw('eth_signTypedData_v4', [ME, JSON.stringify({ ...permit(), message: { owner: ME, value: 'lots' } })])],
    ['typed data under an older method\'s name', raw('eth_signTypedData_v3', [ME, JSON.stringify(permit())])],
    ['eth_sign', raw('eth_sign', [ME, `0x${'11'.repeat(32)}`])],
    ['a transaction only to be signed', raw('eth_signTransaction', [tx()])],
  ])('is refused before any screen where it is %s', async (_name, asked) => {
    const p = phone();
    expect(await ask(p, asked)).toBeNull();
    expect(p.said).toEqual([expect.objectContaining({ id: 7, code: -32602 })]);
    // The section shows these words to the person: there is no site there.
    expect(JSON.stringify(p.said)).not.toContain('site');
  });

  it('goes to the Sign screen for the wallet of the account it names, whichever that is', async () => {
    const p = phone({ on: [ME, OTHER] });
    const passed = await ask(p, { ...send({ from: OTHER }), account: OTHER });
    expect(passed?.pending.walletId).toBe('w2');
    expect(passed?.account).toBe(OTHER);
  });

  it('is refused for an account with Satori off', async () => {
    const p = phone({ on: [OTHER] });
    expect(await ask(p, send())).toBeNull();
    expect(p.said).toEqual([expect.objectContaining({ id: 7, code: -32602 })]);
  });

  it('is answered with what was signed or sent, and writes nothing to the phone', async () => {
    const p = phone();
    await answerSection((await ask(p, send()))!, { result: '0xhash' }, p.section, p.keys);
    expect(p.said).toEqual([{ id: 7, result: '0xhash' }]);
    expect(p.fake.relink).not.toHaveBeenCalled();
  });
});

describe('asked again at the yes', () => {
  const passed = async (p: ReturnType<typeof phone>) => (await ask(p, send()))!;

  it('goes on where the account is still Satori\'s and in the wallet, saying nothing', async () => {
    const p = phone();
    expect(await stillAllowed(await passed(p), p.section, p.keys, wallets)).toBe(true);
    expect(p.said).toEqual([]);
  });

  it.each([
    ['Satori was turned off for it', (p: ReturnType<typeof phone>) => p.fake.list.mockResolvedValue([]), wallets],
    ['the phone does not answer', (p: ReturnType<typeof phone>) => p.fake.list.mockRejectedValue(new Error('no answer')), wallets],
    ['it was removed from the wallet', () => undefined, () => []],
  ])('does not where %s, and the section is told', async (_name, turns, now) => {
    const p = phone();
    const asking = await passed(p);
    turns(p);
    expect(await stillAllowed(asking, p.section, p.keys, now)).toBe(false);
    expect(p.said).toEqual([expect.objectContaining({ id: 7, code: -32602 })]);
  });
});

describe('the person\'s answer', () => {
  const passed = async (p: ReturnType<typeof phone>) => (await ask(p, request(link())))!;

  it('keeps a signed link in the account\'s entry, and only then answers', async () => {
    const p = phone();
    await answerSection(await passed(p), { result: '0xsig' }, p.section, p.keys);
    expect(p.fake.relink).toHaveBeenCalledWith(ME, { message: link(), signature: '0xsig' });
    expect(p.done).toEqual(['relink', 'answer']);
    expect(p.said).toEqual([{ id: 7, result: '0xsig' }]);
  });

  it('lets no signature out where the entry cannot be written, and says it in the phone\'s words', async () => {
    const p = phone();
    p.fake.relink.mockRejectedValue(new Error('the disk is full'));
    await answerSection(await passed(p), { result: '0xsig' }, p.section, p.keys);
    expect(p.said).toEqual([{ id: 7, code: -32603, message: 'the disk is full' }]);
  });

  it('says a no as a no, and writes nothing', async () => {
    const p = phone();
    await answerSection(await passed(p), { error: 'user-rejected' }, p.section, p.keys);
    expect(p.said).toEqual([expect.objectContaining({ id: 7, code: 4001 })]);
    expect(p.fake.relink).not.toHaveBeenCalled();
  });
});
