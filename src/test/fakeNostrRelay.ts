// A Nostr relay (NIP-01) of its own on this machine, for tests: real sockets, notes held in memory. It keeps
// the newest per kind, writer and `d`, takes notes back by `a` and `e` (NIP-09), checks ids and signatures, and
// sends 500 a filter at most. Its `manners` say how it misbehaves. It owes nothing to the code under test.

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { schnorr } from '@noble/curves/secp256k1';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
// @ts-expect-error ws is here through jsdom and has no types: what is used of it is typed below
import { WebSocketServer } from 'ws';
import type { Note } from '../services/nostr/note';
import type { Filter } from '../services/nostr/relay';

interface Peer {
  readyState: number;
  send(data: string | Uint8Array): void;
  close(): void;
  terminate(): void;
  on(event: 'message', heard: (data: { toString(): string }) => void): void;
}
interface Upgrader {
  handleUpgrade(request: unknown, socket: Duplex, head: unknown, done: (peer: Peer) => void): void;
}

export interface Manners {
  /** Takes the connection and never finishes the handshake. */
  noHandshake?: boolean;
  closesAtOnce?: boolean;
  /** Hears everything and says nothing. */
  silent?: boolean;
  /** Says everything this much later. */
  delayMs?: number;
  /** Messages sent as they are before every answer. */
  junk?: (string | Uint8Array)[];
  /** Events sent before the notes of every answer, whether they were asked for or not. */
  slips?: unknown[];
  /** In place of the EOSE that ends an answer. */
  ending?: 'closed' | 'hang-up' | 'nothing';
  /** An event sent after an answer's notes over and over, with no EOSE. */
  flood?: unknown;
  /** Every write is refused, in these words. */
  refuses?: string;
}

export type FakeRelay = Awaited<ReturnType<typeof fakeNostrRelay>>;

const addressOf = (note: Note) => `${note.kind}:${note.pubkey}:${note.tags.find((tag) => tag[0] === 'd')?.[1] ?? ''}`;

function signedRight(note: Note): boolean {
  const { id, pubkey, created_at, kind, tags, content, sig } = note;
  try {
    const hash = bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, pubkey, created_at, kind, tags, content]))));
    return hash === id && schnorr.verify(sig, id, pubkey);
  } catch {
    return false;
  }
}

function matches(filter: Filter, note: Note): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (key === 'since') return note.created_at >= (value as number);
    if (key === 'until') return note.created_at <= (value as number);
    const want = value as unknown[];
    if (key === 'ids') return want.includes(note.id);
    if (key === 'authors') return want.includes(note.pubkey);
    if (key === 'kinds') return want.includes(note.kind);
    return key[0] !== '#' || note.tags.some((tag) => tag[0] === key[1] && want.includes(tag[1]));
  });
}

/** Sends one message over and over while the caller stays, 20,000 times at most. */
function pour(peer: Peer, message: string, left = 20_000) {
  for (let i = 0; i < 100 && i < left && peer.readyState === 1; i++) peer.send(message);
  if (left > 100 && peer.readyState === 1) setImmediate(pour, peer, message, left - 100);
}

export async function fakeNostrRelay() {
  const manners: Manners = {};
  let held: Note[] = [];
  const sockets = new Set<Duplex>();
  let visits = 0;

  function write(note: Note): [boolean, string] {
    if (!signedRight(note)) return [false, 'invalid: bad id or signature'];
    if (held.some((other) => other.id === note.id)) return [true, 'duplicate: have this event'];
    if (note.kind >= 30_000 && note.kind < 40_000) {
      const old = held.find((other) => addressOf(other) === addressOf(note));
      if (old && (old.created_at > note.created_at || (old.created_at === note.created_at && old.id < note.id))) {
        return [false, 'replaced: have a newer event'];
      }
      held = held.filter((other) => other !== old);
    }
    if (note.kind === 5) {
      const named = (other: Note) =>
        note.tags.some(
          ([tag, value]) =>
            (tag === 'e' && value === other.id) || (tag === 'a' && value === addressOf(other) && other.created_at <= note.created_at),
        );
      held = held.filter((other) => other.pubkey !== note.pubkey || other.kind === 5 || !named(other));
    }
    held.push(note);
    return [true, ''];
  }

  function answer(filters: Filter[]): Note[] {
    const newest = [...held].sort((a, b) => b.created_at - a.created_at);
    const found = filters.flatMap((filter) =>
      newest.filter((note) => matches(filter, note)).slice(0, Math.min(filter.limit ?? 500, 500)),
    );
    return [...new Set(found)];
  }

  function serve(peer: Peer) {
    if (manners.closesAtOnce) return peer.terminate();
    const say = (message: unknown[]) => peer.send(JSON.stringify(message));

    function reply([type, first, ...rest]: unknown[]) {
      for (const message of manners.junk ?? []) peer.send(message);
      if (type === 'EVENT') {
        const note = first as Note;
        say(['OK', note.id, ...(manners.refuses === undefined ? write(note) : [false, manners.refuses])]);
      } else if (type === 'REQ') {
        for (const event of [...(manners.slips ?? []), ...answer(rest as Filter[])]) say(['EVENT', first, event]);
        if (manners.flood !== undefined) pour(peer, JSON.stringify(['EVENT', first, manners.flood]));
        else if (manners.ending === 'hang-up') peer.close();
        else if (manners.ending === 'closed') say(['CLOSED', first, 'error: shutting down']);
        else if (manners.ending !== 'nothing') say(['EOSE', first]);
      }
    }

    peer.on('message', (data) => {
      if (manners.silent) return;
      const message = JSON.parse(data.toString()) as unknown[];
      if (manners.delayMs) setTimeout(reply, manners.delayMs, message);
      else reply(message);
    });
  }

  const http = createServer();
  const upgrader = new (WebSocketServer as new (options: { noServer: true }) => Upgrader)({ noServer: true });
  http.on('connection', (socket) => {
    visits++;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  http.on('upgrade', (request, socket, head) => {
    if (!manners.noHandshake) return upgrader.handleUpgrade(request, socket, head, serve);
    // Read on, or the caller's hanging up is never seen.
    socket.on('error', () => socket.destroy());
    socket.on('end', () => socket.destroy());
    socket.resume();
  });
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));

  return {
    url: `ws://127.0.0.1:${(http.address() as AddressInfo).port}`,
    manners,
    /** What it holds. */
    held: (): Note[] => [...held],
    /** Holds these too, with no check at all. */
    put: (...notes: Note[]) => void held.push(...notes),
    /** Connections open now. */
    open: () => sockets.size,
    /** Connections there have been. */
    visits: () => visits,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        http.close(() => resolve());
      }),
  };
}
