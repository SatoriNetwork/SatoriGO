// The recorded day the smoke runs on a phone (test/day.js, scripts/hermes-smoke), run here in Node: whole, with every
// prediction sent, so a failure on the phone is the phone's.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { openNodeDb } from './db/driver-node.js';
import { openDb } from './db/index.js';
import { GAMES, STREAMS, recordedDay } from '../test/day.js';

let dir;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it('one day of one wallet runs whole on the recorded answers', async () => {
  dir = mkdtempSync(join(tmpdir(), 'satori-smoke-'));
  const day = recordedDay();
  vi.stubGlobal('fetch', day.fetch);
  vi.stubGlobal('WebSocket', day.WebSocket);
  const errors = [];
  vi.spyOn(console, 'error').mockImplementation((...a) => errors.push(a.map(String).join(' ')));
  for (const level of ['info', 'warn']) vi.spyOn(console, level).mockImplementation(() => {});
  const databases = { open: async (path) => openDb(openNodeDb(join(dir, path.replace('opfs://', '')))) };
  const kv = new Map();
  let list = null;
  const appPut = async (k, v) => void kv.set(k, structuredClone(v));
  const writeWallets = async (next) => void (list = next);
  const app = createApp({ db: databases,
    keys: { ...day.vault, record: (await import('./keys/index.js')).recordFromEntry, restKey: async () => day.vault },
    platform: { onWake: () => () => {}, reload() {}, copy() {}, share() {} },
    store: { appGet: async (k) => structuredClone(kv.get(k)), appPut, readWallets: async () => list, writeWallets } });
  await day.seed({ open: databases.open, appPut, writeWallets });

  const result = await app.runDaily();
  expect(day.problems(result), JSON.stringify(result)).toEqual([]);
  expect(errors).toEqual([]);
  expect(day.seen.sent).toBe(STREAMS);
  expect(day.chain.s.batches[0].requests).toHaveLength(GAMES);
  await app.stop();
}, 120_000);
