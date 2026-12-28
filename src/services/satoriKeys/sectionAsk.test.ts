// What the wallet signs for the Satori section, and what its answer does (sectionAsk.ts). The phone and the section
// are stood in for; every address is made up.
import { describe, expect, it, vi } from 'vitest';
import { linkMessage } from '../../../satori-native/src/keys/link.js';
import type { NativeSatoriKeys, NativeSatoriSection, SatoriSectionAnswer } from '../../platform/types';
import { answerSection, sectionAsk } from './sectionAsk';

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
    ['a transaction', request(link(), { method: 'eth_sendTransaction' })],
    ['typed data', request(link(), { method: 'eth_signTypedData_v4' })],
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

  it('lets no signature out where the entry cannot be written', async () => {
    const p = phone();
    p.fake.relink.mockRejectedValue(new Error('the disk is full'));
    await answerSection(await passed(p), { result: '0xsig' }, p.section, p.keys);
    expect(p.said).toEqual([expect.objectContaining({ id: 7, code: -32603 })]);
    expect(JSON.stringify(p.said)).not.toContain('0xsig');
  });

  it('says a no as a no, and writes nothing', async () => {
    const p = phone();
    await answerSection(await passed(p), { error: 'user-rejected' }, p.section, p.keys);
    expect(p.said).toEqual([expect.objectContaining({ id: 7, code: 4001 })]);
    expect(p.fake.relink).not.toHaveBeenCalled();
  });
});
