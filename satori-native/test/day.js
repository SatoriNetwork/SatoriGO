// One day of one wallet on recorded answers: the Satori Service, the Satori contract, a relay and the wallet's keys all
// stand in, so a day's run is made whole with nothing leaving the machine. The smoke on a phone runs it
// (scripts/hermes-smoke) and src/smokeday.test.js runs it in Node.
//
//   const day = recordedDay({ now })
//   day.fetch, day.WebSocket   // to stand where the network was, before the app is made
//   day.vault                  // { accounts(), read(address) }: the wallet's keys
//   await day.seed({ open, appPut, writeWallets })  // yesterday: the account's database, its streams' past; the run due
//   day.problems(result)       // what runDaily() answered and what reached the stand-ins → [] for a whole day
import { bytesToHex } from '@noble/hashes/utils';
import { DEFAULTS as CHAIN } from '../src/chain/config.js';
import { env } from '../src/platform/env.js';
import { BUILD_DEFAULTS, defaultsFrom } from '../src/config.js';
import { evmAddress, generateSecret, publicKey } from '../src/keys/keys.js';
import { linkMessage } from '../src/keys/index.js';
import { generateNostrSecret } from '../src/nostr/event.js';
import { E18, fakeSatori } from './fake-satori.js';

export const STREAMS = 100; // a Satori Service poll's most
export const ROWS = 300; // hours of each stream's past
export const GAMES = 10; // on the Satori contract
const WALLET = `0x${'1a'.repeat(20)}`;

/** Each stream's hourly values, the same at every make: a slow wave and a little noise. */
function series(i, hours) {
  let seed = i + 1;
  const noise = () => (seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5;
  let drift = 0;
  return Array.from({ length: hours }, (_, t) => {
    drift += noise();
    return 100 + i + 3 * Math.sin((t + i) / 24) + drift / 4;
  });
}

export function recordedDay({ now = Date.now() / 1000 } = {}) {
  const service = (defaultsFrom(env, BUILD_DEFAULTS)).central;
  const at = Math.floor(now);
  const newest = at - 100; // the observation today's poll brings
  const streams = Array.from({ length: STREAMS }, (_, i) => {
    const values = series(i, ROWS + 1);
    return { uuid: `smoke-${i}`, name: `stream ${i}`,
      rows: values.map((value, t) => ({ observed_at: String(newest - (ROWS - t) * 3600), value: String(value) })) };
  });
  const row = (s, o) => ({ stream_uuid: s.uuid, stream: { uuid: s.uuid, name: s.name }, ...o });

  const alias = generateSecret();
  const entry = { v: 1, address: WALLET, name: 'Smoke', alias: bytesToHex(alias), nostr: generateNostrSecret(), created: at };
  const aliasAddress = evmAddress(publicKey(alias));
  entry.link = { message: linkMessage({ alias: aliasAddress, wallet: WALLET, issued: at }), signature: `0x${'ab'.repeat(65)}` };
  const vault = { accounts: async () => [{ address: WALLET, name: entry.name }],
    read: async (a) => (a.toLowerCase() === WALLET ? { ...entry } : null) };

  // the contract: the wallet staked with the alias, the alias with gas, a few games
  const round = Math.floor(at / 86400);
  const chain = fakeSatori({ round, hour: Math.floor((at % 86400) / 3600) });
  chain.rpc.setTime(at); // its blocks are stamped now: a batch is this day's
  for (let g = 2; g <= GAMES; g++) {
    chain.s.streams[g] = { game: g, named: false, cadence: 1440,
      history: [{ hour: (round - 1) * 24, value: BigInt(g) * E18 }, { hour: round * 24, value: BigInt(g + 1) * E18 }] };
    chain.s.weights[g] = E18;
  }
  chain.s.delegateOf[WALLET] = aliasAddress.toLowerCase();
  chain.s.balance[WALLET] = 100n * E18;
  chain.rpc.eth[aliasAddress.toLowerCase()] = 10n ** 17n;

  const seen = { sent: 0, events: 0, unanswered: [] };
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const rpc = async (one) => (one.method === 'eth_chainId' // the fake chain is the test network's
    ? { jsonrpc: '2.0', id: one.id, result: `0x${CHAIN.chainId.toString(16)}` } : chain.rpc.http(one));

  function serve(path, query, body) {
    if (path === '/api/v1/auth/challenge') return answer({ challenge: `smoke ${at}` });
    if (path === '/api/v1/auth/login') return answer({ access_token: 'smoke' });
    if (path === '/api/v1/peer/register') return answer({ peer_id: 1, message: 'ok', wallet_address: WALLET });
    if (path === '/api/v1/peer/relays') return answer([{ relay_url: 'wss://relay.smoke', nostr_pubkey: 'ab'.repeat(32) }]);
    if (path === '/api/v1/peer/relay-config') return answer({ max_streams: 100 });
    if (path === '/api/v1/observations/batch') return answer(streams.map((s) => row(s, s.rows.at(-1))));
    if (path === '/api/v1/observations/history') {
      const s = streams.find((x) => x.uuid === query.stream_uuid);
      return answer(s.rows.filter((o) => Number(o.observed_at) > Number(query.since ?? 0)).slice(-Number(query.limit)).map((o) => row(s, o)));
    }
    if (path === '/api/v1/predictions/batch') {
      const sent = JSON.parse(body);
      const n = (Array.isArray(sent) ? sent : sent.predictions).length;
      seen.sent += n;
      return answer({ total_submitted: n, successful: n, failed: 0 });
    }
    if (path === '/api/v1/base/config' || path.startsWith('/api/v1/merkle/proof/')) return answer({ detail: 'Not Found' }, 404);
    seen.unanswered.push(path);
    return answer({ detail: 'Not Found' }, 404);
  }

  async function fetch(url, init = {}) {
    const text = String(url?.url ?? url);
    if (text.startsWith(service)) {
      const [path, search = ''] = text.slice(service.length).split('?');
      const query = Object.fromEntries(search.split('&').filter(Boolean).map((p) => p.split('=').map(decodeURIComponent)));
      return serve(path, query, init.body);
    }
    if (String(init.body ?? '').includes('"jsonrpc"')) {
      const call = JSON.parse(init.body);
      return answer(Array.isArray(call) ? await Promise.all(call.map(rpc)) : await rpc(call));
    }
    seen.unanswered.push(text);
    throw new TypeError('no network in the recorded day');
  }

  /** A relay that opens at once, takes every event and holds nothing. */
  class Relay {
    constructor() {
      this.readyState = 0;
      setTimeout(() => {
        if (this.readyState) return;
        this.readyState = 1;
        this.onopen?.();
      }, 0);
    }
    send(text) {
      const [type, a] = JSON.parse(text);
      if (type === 'EVENT') seen.events++;
      const reply = type === 'EVENT' ? ['OK', a.id, true, ''] : type === 'REQ' ? ['EOSE', a] : null;
      if (reply) setTimeout(() => this.onmessage?.({ data: JSON.stringify(reply) }), 0);
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      setTimeout(() => this.onclose?.({ code: 1000 }), 0);
    }
  }

  /** `open`: the database at a path; `appPut`, `writeWallets`: the app's small store (wallets.js's). */
  async function seed({ open, appPut, writeWallets }) {
    // the account's file, as the stored list names it: the app takes it from there
    const file = 'satori-smoke.db';
    await writeWallets({ v: 1, active: 1, wallets: [{ id: 1, file, address: WALLET }] });
    const db = await open(`opfs://${file}`);
    const normal = (s, o) => ({ stream_uuid: s.uuid, name: s.name, meta: null, ts: Number(o.observed_at), value: Number(o.value) });
    await db.addObservations(streams.map((s) => normal(s, s.rows.at(-2))));
    await db.addHistories(streams.map((s) => ({ uuid: s.uuid, rows: s.rows.slice(0, -2).map((o) => normal(s, o)) })), at - 3600);
    await db.close();
    const d = new Date((at - 120) * 1000); // the day's time of day, just passed
    await appPut('daily', { on: true, minute: d.getHours() * 60 + d.getMinutes(), day: '' });
  }

  function problems(result) {
    const w = result?.wallets?.[0];
    const wrong = [];
    const want = (what, is, should) => { if (is !== should) wrong.push(`${what} ${is}, not ${should}`); };
    want('ran', result?.ran, true);
    want('left', result?.left, 0);
    const said = (part) => [part?.state, part?.why].filter(Boolean).join(': ');
    want('offchain', said(w?.offchain), 'sent');
    want('predictions sent', seen.sent, STREAMS);
    want('game', said(w?.game), 'sent');
    want('games predicted', chain.s.batches[0]?.requests.length, GAMES);
    if (!seen.events) wrong.push('nothing reached a relay');
    if (seen.unanswered.length) wrong.push(`unanswered: ${[...new Set(seen.unanswered)].join(' ')}`);
    return wrong;
  }

  return { fetch, WebSocket: Relay, vault, address: WALLET, seed, problems, seen, chain };
}
