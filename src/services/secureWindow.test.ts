/**
 * @vitest-environment jsdom
 *
 * Who holds the window secure (secureWindow.ts): asked once for any number of screens, let go by the
 * last one, and only once the page has drawn a frame without what that one showed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';

const shell = vi.hoisted(() => ({ set: null as null | ((on: boolean) => Promise<void>) }));
vi.mock('#platform-native', () => ({
  get nativeSecureWindow() {
    return shell.set;
  },
}));

import { useSecureWindow } from './secureWindow';

let told: boolean[] = [];
let answer: () => void = () => undefined;
/** The page's frames to come: each `frame()` draws one. */
let due: FrameRequestCallback[] = [];
const frame = () => act(() => due.splice(0).forEach((draw) => draw(0)));
const settle = () => act(async () => undefined);

beforeEach(() => {
  told = [];
  due = [];
  shell.set = (on) => {
    told.push(on);
    return new Promise<void>((resolve) => (answer = resolve));
  };
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => due.push(draw));
});

afterEach(() => {
  cleanup();
  frame();
  frame();
  vi.unstubAllGlobals();
});

const screen = (active = true) => renderHook((on: boolean) => useSecureWindow(on), { initialProps: active });

describe('useSecureWindow', () => {
  it('is true only once the shell says the window is secure', async () => {
    const hook = screen();
    expect(told).toEqual([true]);
    await settle();
    expect(hook.result.current).toBe(false);
    answer();
    await settle();
    expect(hook.result.current).toBe(true);
  });

  it('waits for the answer again when the same screen holds a secret a second time', async () => {
    const hook = screen();
    answer();
    await settle();
    hook.rerender(false);
    frame();
    frame();
    hook.rerender(true);
    expect(told).toEqual([true, false, true]);
    await settle();
    expect(hook.result.current).toBe(false);
    answer();
    await settle();
    expect(hook.result.current).toBe(true);
  });

  it('becomes true where the shell cannot answer: a backup is never blocked', async () => {
    shell.set = () => Promise.reject(new Error('no such plugin'));
    const hook = screen();
    await settle();
    expect(hook.result.current).toBe(true);
  });

  it('is true at once, and asks for no frame, where there is nothing to ask', () => {
    shell.set = null;
    const hook = screen();
    expect(hook.result.current).toBe(true);
    hook.unmount();
    expect(due).toEqual([]);
  });

  it('asks nothing while the screen holds no secret, and lets go when it stops holding one', () => {
    const hook = screen(false);
    expect(told).toEqual([]);
    hook.rerender(true);
    expect(told).toEqual([true]);
    hook.rerender(false);
    frame();
    frame();
    expect(told).toEqual([true, false]);
  });

  it('stays secure until the page has drawn a frame without the screen', () => {
    screen().unmount();
    expect(told).toEqual([true]);
    frame(); // the frame without it is being made
    expect(told).toEqual([true]);
    frame();
    expect(told).toEqual([true, false]);
  });

  it('is let go by the last of two screens', () => {
    const first = screen();
    const second = screen();
    expect(told).toEqual([true]);
    first.unmount();
    frame();
    frame();
    expect(told).toEqual([true]);
    second.unmount();
    frame();
    frame();
    expect(told).toEqual([true, false]);
  });

  it('is never let go between one screen and the next', async () => {
    screen().unmount();
    const next = screen();
    answer();
    await settle();
    frame();
    frame();
    expect(told).toEqual([true]);
    expect(next.result.current).toBe(true);
  });

  it('is asked for again after it was let go', () => {
    screen().unmount();
    frame();
    frame();
    screen();
    expect(told).toEqual([true, false, true]);
  });
});
