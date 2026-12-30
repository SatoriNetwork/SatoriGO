// The day's job's words to Kotlin (src/dailytask.js), on a stand-in for the app: the ones the job's rules
// (daily/Daily.kt) read.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDailyTask } from './dailytask.js';

let status, ran, section, words, task;

beforeEach(() => {
  status = { on: true, minute: 600, next: 1_800_000_000 };
  ran = { ran: true, at: 1, day: '2026-12-27', wallets: [{ address: '0xa' }, { address: '0xb' }], left: 0 };
  section = { runDaily: vi.fn(async () => ran), dailyStatus: vi.fn(async () => status) };
  words = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  task = createDailyTask({ app: () => section, say: async (text) => void words.push(JSON.parse(text)) });
});

describe('a run', () => {
  it('says how it went, by count alone, and when the next starts', async () => {
    await task();
    expect(words).toEqual([{ ran: true, wallets: 2, left: 0, next: 1_800_000_000 }]);
  });

  it('says why none was made', async () => {
    ran = { ran: false, why: 'not due' };
    await task();
    expect(words).toEqual([{ ran: false, why: 'not due', next: 1_800_000_000 }]);
  });

  it('says there is no next start as null: the job is cancelled by it', async () => {
    status = { on: false, minute: 600, next: null };
    await task();
    expect(words[0]).toHaveProperty('next', null);
  });

  it('that fails says so, and the task ends as any other', async () => {
    section.runDaily = async () => { throw new Error('the key store is locked'); };
    await expect(task()).resolves.toBeUndefined();
    expect(words).toEqual([{ failed: true }]);
  });

  it('whose status cannot be read says it failed', async () => {
    section.dailyStatus = async () => { throw new Error('no'); };
    await task();
    expect(words).toEqual([{ failed: true }]);
  });

  it('that fails before there is an app says so too', async () => {
    task = createDailyTask({ app: () => { throw new Error('no module'); }, say: async (text) => void words.push(JSON.parse(text)) });
    await task();
    expect(words).toEqual([{ failed: true }]);
  });

  it('asked again while it goes is one run and one answer, and the next ask is a new one', async () => {
    let end;
    section.runDaily = vi.fn(() => new Promise((r) => { end = r; }));
    const both = [task(), task()];
    await vi.waitFor(() => expect(end).toBeDefined());
    end(ran);
    await Promise.all(both);
    expect(section.runDaily).toHaveBeenCalledTimes(1);
    expect(words).toHaveLength(1);
    const again = task();
    end(ran);
    await again;
    expect(section.runDaily).toHaveBeenCalledTimes(2);
  });

  it('ends only once Kotlin has the answer', async () => {
    let taken;
    let done = false;
    task = createDailyTask({ app: () => section, say: () => new Promise((r) => { taken = r; }) });
    const going = task().then(() => { done = true; });
    await vi.waitFor(() => expect(taken).toBeDefined());
    expect(done).toBe(false);
    taken();
    await going;
    expect(done).toBe(true);
  });
});
