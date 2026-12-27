import { act, render, renderHook } from '@testing-library/react-native';
import { Text } from 'react-native';
import { createFrame, DarkContext, FrameContext, ScrollContext, Section, ShownContext, useBack, useDark, useSecret } from './frame.js';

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

test('a section is scrolled to once each time go asks for it, and the page opened as asked', async () => {
  const frame = createFrame();
  const went = jest.fn();
  const scrolled = jest.fn();
  const a = frame.actions({ go: went, openStream: 'kept' });
  const Within = within(frame, { scroll: scrolled });
  const page = <Within><Section id="backup"><Text>Backup</Text></Section></Within>;
  const drawn = await render(page);
  expect(scrolled).not.toHaveBeenCalled();
  await act(() => a.go('settings', 'backup'));
  await act(() => a.go('settings', 'backup'));
  await act(() => a.go('settings', 'keys'));
  expect(scrolled).toHaveBeenCalledTimes(2);
  expect(went).toHaveBeenCalledWith('settings', 'backup');
  expect(a.openStream).toBe('kept');
  // Drawn again, the same asking does not move the page.
  await drawn.unmount();
  await render(page);
  expect(scrolled).toHaveBeenCalledTimes(2);
});

test('a section asked for before its page was first drawn is scrolled to then', async () => {
  const frame = createFrame();
  const scrolled = jest.fn();
  frame.actions({ go: () => {} }).go('service', 'streams');
  const Within = within(frame, { scroll: scrolled });
  await render(<Within><Section id="streams"><Text>Streams</Text></Section></Within>);
  expect(scrolled).toHaveBeenCalledTimes(1);
});
