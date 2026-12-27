// The day's job's words to Kotlin (src/dailytask.js), on a stand-in for the app: the same ones the website's hidden page
// said (public/satori-page-daily.js), which the job's rules (daily/Daily.kt) read.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDailyTask } from './dailytask.js';
import { state } from './parts/state.js';

let status, ran, section, words, waits, task;

beforeEach(() => {
  status = { on: true, minute: 600, next: 1_800_000_000 };
  ran = { ran: true, at: 1, day: '2026-12-27', wallets: [{ address: '0xa' }, { address: '0xb' }], left: 0 };
  section = { runDaily: vi.fn(async () => ran), dailyStatus: vi.fn(async () => status) };
  words = [];
  waits = [];
  state.screen = 'loading';
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  task = createDailyTask({ app: () => section, say: async (text) => void words.push(JSON.parse(text)), sleep: async (ms) => void waits.push(ms) });
});

describe('a run', () => {
  it('says how it went, by count alone, and when the next starts', async () => {
    await task({ run: true });
    expect(words).toEqual([{ ran: true, wallets: 2, left: 0, next: 1_800_000_000 }]);
  });

  it('says why none was made', async () => {
    ran = { ran: false, why: 'not due' };
    await task({ run: true });
    expect(words).toEqual([{ ran: false, why: 'not due', next: 1_800_000_000 }]);
  });

  it('says there is no next start as null: the job is cancelled by it', async () => {
    status = { on: false, minute: 600, next: null };
    await task({ run: true });
    expect(words[0]).toHaveProperty('next', null);
  });

  it('that fails says so, and the task ends as any other', async () => {
    section.runDaily = async () => { throw new Error('the key store is locked'); };
    await expect(task({ run: true })).resolves.toBeUndefined();
    expect(words).toEqual([{ failed: true }]);
  });

  it('whose status cannot be read says it failed', async () => {
    section.dailyStatus = async () => { throw new Error('no'); };
    await task({ run: true });
    expect(words).toEqual([{ failed: true }]);
  });

  it('that fails before there is an app says so too', async () => {
    task = createDailyTask({ app: () => { throw new Error('no module'); }, say: async (text) => void words.push(JSON.parse(text)) });
    await task({ run: true });
    expect(words).toEqual([{ failed: true }]);
  });

  it('asked again while it goes is one run and one answer, and the next ask is a new one', async () => {
    let end;
    section.runDaily = vi.fn(() => new Promise((r) => { end = r; }));
    const both = [task({ run: true }), task({ run: true })];
    await vi.waitFor(() => expect(end).toBeDefined());
    end(ran);
    await Promise.all(both);
    expect(section.runDaily).toHaveBeenCalledTimes(1);
    expect(words).toHaveLength(1);
    const again = task({ run: true });
    end(ran);
    await again;
    expect(section.runDaily).toHaveBeenCalledTimes(2);
  });

  it('ends only once Kotlin has the answer', async () => {
    let taken;
    let done = false;
    task = createDailyTask({ app: () => section, say: () => new Promise((r) => { taken = r; }) });
    const going = task({ run: true }).then(() => { done = true; });
    await vi.waitFor(() => expect(taken).toBeDefined());
    expect(done).toBe(false);
    taken();
    await going;
    expect(done).toBe(true);
  });
});

describe('only when the next would start', () => {
  it('runs nothing and says that alone', async () => {
    await task({ run: false });
    expect(section.runDaily).not.toHaveBeenCalled();
    expect(words).toEqual([{ next: 1_800_000_000 }]);
  });

  it('that cannot be read says nothing: it is not "no next start"', async () => {
    section.dailyStatus = async () => { throw new Error('no'); };
    await task({ run: false });
    expect(words).toEqual([]);
  });

  it('waits for the first prediction of a section just opened, which saves the time of day', async () => {
    state.screen = 'home';
    const answers = [{ on: true, minute: null, next: null }, { on: true, minute: null, next: null }, { on: true, minute: 600, next: 5 }];
    section.dailyStatus = async () => answers.shift();
    await task({ run: false });
    expect(waits).toEqual([15_000, 15_000]);
    expect(words).toEqual([{ next: 5 }]);
  });

  it('waits five minutes at most', async () => {
    state.screen = 'home';
    status = { on: true, minute: null, next: null };
    await task({ run: false });
    expect(waits.reduce((a, b) => a + b, 0)).toBe(5 * 60_000);
    expect(words).toEqual([{ next: null }]);
  });

  it('does not wait with no section open, or the run off', async () => {
    status = { on: true, minute: null, next: null };
    await task({ run: false });
    state.screen = 'home';
    status = { on: false, minute: null, next: null };
    await task({ run: false });
    expect(waits).toEqual([]);
    expect(words).toEqual([{ next: null }, { next: null }]);
  });
});
