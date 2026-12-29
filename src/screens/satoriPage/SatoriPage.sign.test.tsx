// @vitest-environment jsdom
// When the Sign screen is over the app for a request of the Satori section's (SatoriPageHost). The screen itself is
// stood in for (DappApprovalEvm's tests are its own), as are the phone and the section.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { linkMessage } from '../../../satori-native/src/keys/link.js';
import type { NativeSatoriKeys, NativeSatoriSection, SatoriSectionRequest } from '../../platform/types';
import { useLiveStore } from '../../store/liveStore';
import type { DappHostSession } from '../dapp/DappApproval';
import type { DappApprovalEvmProps } from '../dapp/DappApprovalEvm';
import SatoriPageHost from './SatoriPageHost';
import { useStandsInFront } from './tabFront';

const phone = vi.hoisted(() => ({ keys: null as NativeSatoriKeys | null }));
vi.mock('#platform-native', async (original) => ({
  ...(await original<typeof import('#platform-native')>()),
  get nativeSatoriKeys() {
    return phone.keys;
  },
}));
vi.mock('../../services/satoriKeys/turnOn', () => ({ useSatoriAsk: () => ({ covers: false, ask: null }) }));
vi.mock('../dapp/DappApprovalEvm', () => ({
  DappApprovalEvm: ({ pending, satoriTab, settle }: DappApprovalEvmProps) => (
    <div data-testid="sign" data-asker={pending.origin} data-first-second={String(!!satoriTab)}>
      <button onClick={() => void settle({ result: '0xsig' })}>Sign</button>
      <button onClick={() => void settle({ error: 'user-rejected' })}>Reject</button>
    </div>
  ),
}));

const ME = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const message = linkMessage({ alias: `0x${'aa'.repeat(20)}`, wallet: ME, issued: 1_800_000_000 });
const hex = `0x${Array.from(new TextEncoder().encode(message), (b) => b.toString(16).padStart(2, '0')).join('')}`;
const request = (id: number): SatoriSectionRequest => ({ id, account: ME, method: 'personal_sign', params: JSON.stringify([hex, ME]) });

let ask: (r: SatoriSectionRequest) => void;
let drop: (id: number) => void;
let covered: boolean;
let listed: () => Promise<string[]>;
/** How the shell takes the view off and puts it back: at once, unless a test holds it. */
let covering: (on: boolean) => Promise<void>;
const section = {
  cover: vi.fn((on: boolean) => covering(on)),
  onRequest: (listener: (r: SatoriSectionRequest) => void) => ((ask = listener), () => undefined),
  onRequestDropped: (listener: (id: number) => void) => ((drop = listener), () => undefined),
  answer: vi.fn(async () => undefined),
} as unknown as NativeSatoriSection;

const InFront = () => (useStandsInFront(), null);
const app = ({ unlocked = true, inFront = true } = {}) => (
  <>
    {inFront && <InFront />}
    <SatoriPageHost section={section} session={{ unlocked } as DappHostSession} />
  </>
);
const settle = () => act(async () => new Promise<void>((r) => void setImmediate(r)));
const asked = async (id = 1) => {
  await act(async () => ask(request(id)));
  await settle();
};
const sheet = () => screen.queryByTestId('sign');

beforeEach(() => {
  listed = async () => [ME.toLowerCase()];
  phone.keys = {
    list: () => listed(),
    link: async () => message,
    relink: vi.fn(async () => undefined),
  } as unknown as NativeSatoriKeys;
  useLiveStore.setState({ wallets: [{ id: 'w1', name: 'Savings', family: 'evm', address: ME }] as never });
  vi.mocked(section.answer).mockClear();
  covered = false;
  covering = async (on) => void (covered = on);
});
afterEach(cleanup);

describe('the Sign screen for the Satori section', () => {
  it('is drawn over the section, its view gone, naming Satori and with a first second', async () => {
    render(app());
    await settle();
    expect(sheet()).toBeNull();
    await asked();
    expect(covered).toBe(true);
    expect(sheet()?.dataset).toMatchObject({ asker: 'Satori', firstSecond: 'true' });
  });

  it('is not drawn over the lock: the request waits for the unlock', async () => {
    const view = render(app({ unlocked: false }));
    await asked();
    expect(sheet()).toBeNull();
    expect(section.answer).not.toHaveBeenCalled();
    view.rerender(app());
    expect(sheet()).not.toBeNull();
    view.rerender(app({ unlocked: false }));
    expect(sheet()).toBeNull();
  });

  it('is not drawn over the wallet\'s own pages: it waits for the section to be in front again', async () => {
    const view = render(app({ inFront: false }));
    await asked();
    expect(sheet()).toBeNull();
    view.rerender(app());
    await settle();
    expect(sheet()).not.toBeNull();
    view.rerender(app({ inFront: false }));
    await settle();
    expect(sheet()).toBeNull();
    expect(section.answer).not.toHaveBeenCalled();
  });

  it.each([
    ['Sign', { id: 1, result: '0xsig' }],
    ['Reject', expect.objectContaining({ id: 1, code: 4001 })],
  ])('answers the section on %s, and gives it back', async (button, answer) => {
    render(app());
    await asked();
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: button })));
    await settle();
    expect(section.answer).toHaveBeenCalledWith(answer);
    expect(sheet()).toBeNull();
    expect(covered).toBe(false);
  });

  it('an old answer that ends late clears nothing but its own request', async () => {
    render(app());
    await asked(1);
    let answered: () => void = () => undefined;
    vi.mocked(section.answer).mockImplementationOnce(() => new Promise<void>((r) => void (answered = r)));
    await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Sign' })));
    await act(async () => drop(1));
    await asked(2);
    await act(async () => answered());
    await settle();
    expect(sheet()).not.toBeNull();
    expect(covered).toBe(true);
  });

  it('draws nothing until the shell says the view is gone, and a word of a covering since ended counts for nothing', async () => {
    const words: (() => void)[] = [];
    covering = (on) => (on ? new Promise<void>((r) => void words.push(r)) : Promise.resolve());
    render(app());
    await asked(1);
    expect(sheet()).toBeNull();
    await act(async () => drop(1));
    await asked(2);
    await act(async () => words[0]());
    expect(sheet()).toBeNull();
    await act(async () => words[1]());
    expect(sheet()).not.toBeNull();
  });

  it('takes the answered request\'s screen away as the next is heard, before that one is checked', async () => {
    render(app());
    await asked(1);
    listed = () => new Promise(() => undefined);
    await act(async () => ask(request(2)));
    expect(sheet()).toBeNull();
  });

  it('keeps the screen when another number is let go', async () => {
    render(app());
    await asked(2);
    await act(async () => drop(1));
    expect(sheet()).not.toBeNull();
    expect(covered).toBe(true);
  });

  it('goes when the request is let go, and does not come for one let go while it was checked', async () => {
    render(app());
    await asked(1);
    await act(async () => drop(1));
    expect(sheet()).toBeNull();
    expect(covered).toBe(false);
    let answer: (on: string[]) => void = () => undefined;
    listed = () => new Promise((r) => void (answer = r));
    await act(async () => ask(request(2)));
    await act(async () => drop(2));
    await act(async () => answer([ME.toLowerCase()]));
    await settle();
    expect(sheet()).toBeNull();
  });
});
