// @vitest-environment jsdom
/**
 * scrypt holds the page for as long as it runs, so every password key waits for the page to draw first
 * (scryptDrawn.ts), and none waits where nothing will be drawn. Each file that derives one is asked here.
 * The frames are the test's own to give, and scrypt is counted instead of run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAppKeyRecord } from './appKey';
import { createBackup } from './backup';
import { createVault } from './vault';

const scrypt = vi.hoisted(() => ({ began: 0 }));
vi.mock('@noble/hashes/scrypt', () => ({
  scryptAsync: async () => {
    scrypt.began += 1;
    return new Uint8Array(32).fill(7);
  },
}));

/** The page's frames to come: each `frame()` draws one. */
let due: FrameRequestCallback[] = [];
const frame = () => due.splice(0).forEach((draw) => draw(0));
/** Lets what waits on nothing but a promise go on. No timer and no frame comes meanwhile. */
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await null;
};

let visibility: DocumentVisibilityState = 'visible';
const putAway = () => {
  visibility = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  scrypt.began = 0;
  due = [];
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => due.push(draw));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'visibilityState');
});

describe.each([
  ['a wallet vault', () => createVault('words', 'a password')],
  ['the app password', () => createAppKeyRecord('a password')],
  ['a backup file', () => createBackup({}, 'a password', new Date(0))],
])('the key of %s', (_, derive) => {
  it('is derived only once the page has drawn: not before the second frame', async () => {
    const done = derive();
    await settle();
    expect(scrypt.began).toBe(0);
    frame();
    await settle();
    expect(scrypt.began).toBe(0);
    frame();
    await settle();
    expect(scrypt.began).toBe(1);
    await done;
  });

  it('waits for no frame where the page is hidden: none would come', async () => {
    visibility = 'hidden';
    const done = derive();
    await settle();
    expect(scrypt.began).toBe(1);
    await done;
  });

  it('goes on at once where the page is put away during the wait', async () => {
    const done = derive();
    frame();
    await settle();
    expect(scrypt.began).toBe(0);
    putAway();
    await settle();
    expect(scrypt.began).toBe(1);
    await done;
  });

  it('waits for nothing where there is no page: the background worker, and node', async () => {
    vi.stubGlobal('document', undefined);
    const done = derive();
    await settle();
    expect(scrypt.began).toBe(1);
    await done;
  });

  // A page that says it is visible and gives no frame. It is also every test that stops the clock or
  // holds the frames itself: the wait's own limit runs on the real one.
  it('goes on by itself where no frame comes, the clock stopped too', async () => {
    vi.useFakeTimers();
    const from = process.hrtime.bigint();
    await derive();
    expect(scrypt.began).toBe(1);
    expect(Number(process.hrtime.bigint() - from) / 1e6).toBeLessThan(2000);
  });
});
