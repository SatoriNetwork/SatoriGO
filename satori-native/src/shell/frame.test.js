import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { Fold } from '../parts/kit.js';
import { state } from '../parts/state.js';
import { createFrame, DarkContext, FrameContext, ScrollContext, Section, ShownContext, useBack, useDark, useFold, useSecret } from './frame.js';

beforeEach(() => void (state.section = ''));

const within = (frame, { shown = true, dark = false, scroll = () => {} } = {}) => function Within({ children }) {
  return (
    <FrameContext.Provider value={frame}>
      <DarkContext.Provider value={dark}>
        <ShownContext.Provider value={shown}>
          <ScrollContext.Provider value={scroll}>{children}</ScrollContext.Provider>
        </ShownContext.Provider>
      </DarkContext.Provider>
    </FrameContext.Provider>
  );
};

const home = { tab: 'home', menuOpen: false, modelOpen: '', streamOpen: '' };
/** Whether the frame takes a Back pressed at Home: only with something open on the page. */
const takes = (frame) => frame.back(home, {});

test('a page drawn alone has all it asks for', async () => {
  const { result } = await renderHook(() => {
    useBack(true, () => {});
    useSecret(true);
    return useDark();
  });
  expect(result.current).toBe(false);
});

test('dark is the frame\'s', async () => {
  const { result } = await renderHook(() => useDark(), { wrapper: within(createFrame(), { dark: true }) });
  expect(result.current).toBe(true);
});

test('Back closes what a page has open, with what it says now, and nothing once shut', async () => {
  const frame = createFrame();
  const closed = [];
  const { rerender } = await renderHook(({ open, name }) => useBack(open, () => closed.push(name)), {
    wrapper: within(frame),
    initialProps: { open: false, name: 'first' },
  });
  expect(takes(frame)).toBe(false);
  await rerender({ open: true, name: 'first' });
  await rerender({ open: true, name: 'second' });
  expect(takes(frame)).toBe(true);
  expect(closed).toEqual(['second']);
  await rerender({ open: false, name: 'second' });
  expect(takes(frame)).toBe(false);
});

test('a page not on the screen has no say in Back', async () => {
  const frame = createFrame();
  await renderHook(() => useBack(true, () => {}), { wrapper: within(frame, { shown: false }) });
  expect(takes(frame)).toBe(false);
});

test('a secret is on the screen while any part of the page says so', async () => {
  const told = [];
  const frame = createFrame({ onSecret: (on) => told.push(on) });
  const one = await renderHook(({ on }) => useSecret(on), { wrapper: within(frame), initialProps: { on: true } });
  const two = await renderHook(() => useSecret(true), { wrapper: within(frame) });
  expect(told).toEqual([true]);
  await one.rerender({ on: false });
  expect(told).toEqual([true]);
  await two.unmount();
  expect(told).toEqual([true, false]);
});

test('a page not on the screen shows no secret', async () => {
  const told = [];
  const frame = createFrame({ onSecret: (on) => told.push(on) });
  await renderHook(() => useSecret(true), { wrapper: within(frame, { shown: false }) });
  expect(told).toEqual([]);
});

// The app's `go`, as far as the frame sees it: the page, and the part of it asked for.
const go = (tab, section = '') => act(() => { Object.assign(state, { tab, section }); });

test('a section is scrolled to once each time the state asks for it, whoever wrote it', async () => {
  const scrolled = jest.fn();
  const Within = within(createFrame(), { scroll: scrolled });
  const page = <Within><Section id="backup"><Text>Backup</Text></Section></Within>;
  const drawn = await render(page);
  expect(scrolled).not.toHaveBeenCalled();
  await go('settings', 'backup');
  await go('settings', 'backup');
  await go('settings', 'keys');
  expect(scrolled).toHaveBeenCalledTimes(2);
  // Drawn again, what was answered does not move the page.
  await go('settings', 'backup');
  await drawn.unmount();
  await render(page);
  expect(scrolled).toHaveBeenCalledTimes(3);
});

test('a section asked for before its page was first drawn is scrolled to then', async () => {
  const scrolled = jest.fn();
  await go('service', 'streams');
  const Within = within(createFrame(), { scroll: scrolled });
  await render(<Within><Section id="streams"><Text>Streams</Text></Section></Within>);
  expect(scrolled).toHaveBeenCalledTimes(1);
});

function Advanced() {
  const fold = useFold('relays', 'base');
  return (
    <Fold {...fold} summary="Advanced">
      <Section id="base"><Text>Base RPC</Text></Section>
    </Fold>
  );
}

test('a shut fold opens for a section it holds, which is then scrolled to', async () => {
  const scrolled = jest.fn();
  const Within = within(createFrame(), { scroll: scrolled });
  await render(<Within><Advanced /></Within>);
  expect(screen.queryByText('Base RPC')).toBeNull();
  await go('settings', 'base');
  expect(screen.getByText('Base RPC')).toBeTruthy();
  expect(scrolled).toHaveBeenCalledTimes(1);
  // Shut by hand it stays shut, until asked for again.
  await fireEvent.press(screen.getByRole('button', { name: /Advanced/ }));
  expect(screen.queryByText('Base RPC')).toBeNull();
  await go('settings', 'base');
  expect(screen.getByText('Base RPC')).toBeTruthy();
  expect(scrolled).toHaveBeenCalledTimes(2);
});

test('a page not on the screen leaves what is asked for to the one that is', async () => {
  const scrolled = jest.fn();
  const Within = within(createFrame(), { shown: false, scroll: scrolled });
  await render(<Within><Section id="alias"><Text>Alias</Text></Section><Advanced /></Within>);
  await go('contract', 'alias');
  expect(scrolled).not.toHaveBeenCalled();
  expect(state.section).toBe('alias');
  await go('settings', 'base');
  expect(screen.queryByText('Base RPC')).toBeNull();
});
