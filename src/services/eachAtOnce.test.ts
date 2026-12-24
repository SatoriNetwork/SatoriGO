import { describe, expect, it } from 'vitest';
import { eachAtOnce, paced } from './eachAtOnce';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const ITEMS = [1, 2, 3, 4, 5, 6, 7];

describe('eachAtOnce', () => {
  it('starts each in its order, only so many out at once, and is done when all are', async () => {
    const started: number[] = [];
    const done: number[] = [];
    let out = 0;
    let most = 0;
    await eachAtOnce(ITEMS, 3, async (item) => {
      started.push(item);
      most = Math.max(most, ++out);
      // The later ones end sooner.
      await wait((8 - item) % 3);
      out--;
      done.push(item);
    });
    expect(started).toEqual(ITEMS);
    expect(most).toBe(3);
    expect([...done].sort()).toEqual(ITEMS);
  });

  it('fails with the first that fails, and starts no more', async () => {
    const started: number[] = [];
    const all = eachAtOnce(ITEMS, 3, async (item) => {
      started.push(item);
      if (item === 2) throw new Error('two');
      await wait(5);
    });
    await expect(all).rejects.toThrow('two');
    await wait(20);
    expect(started).toEqual([1, 2, 3]);
  });

  it('has nothing to do for none', async () => {
    await eachAtOnce([], 3, async () => {
      throw new Error('not called');
    });
  });
});

describe('paced', () => {
  it('lets the page answer once the work has gone on for a moment, and holds nothing up before', async () => {
    let answered = 0;
    const page = setInterval(() => (answered += 1), 0);
    const pause = paced();
    for (let i = 0; i < 1000; i++) await pause();
    expect(answered).toBe(0);
    for (let i = 0; i < 4; i++) {
      const from = performance.now();
      while (performance.now() - from < 35);
      await pause();
    }
    clearInterval(page);
    expect(answered).toBeGreaterThanOrEqual(3);
  });
});
