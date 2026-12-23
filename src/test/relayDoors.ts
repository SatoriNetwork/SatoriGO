// The test's own way to the two real relays of test/realRelays.ts: a forwarder before each, closed to take that
// relay down for this test alone (others go on using it), and a record of every TCP connection the process makes.
import { connect, createServer, Socket, type AddressInfo } from 'node:net';

export interface Door {
  /** Where the relay is reached through this forwarder. */
  url: string;
  port: number;
  /** Connections are refused and those open are cut: a relay that is down. */
  down(): Promise<void>;
  /** Connections are taken and never answered: a relay that has hung, or whose machine is off the network. */
  hang(): Promise<void>;
  /** Whether something is connected and waits: at one that hangs, for an answer that never comes. */
  waits(): boolean;
  /** Those open are cut. One that hung answers at once, with no moment in which it refuses. */
  up(): Promise<void>;
}

export async function door(relay: string): Promise<Door> {
  const { hostname, port } = new URL(relay);
  const open = new Set<Socket>();
  const held = (socket: Socket) => {
    open.add(socket);
    socket.on('close', () => open.delete(socket));
    socket.on('error', () => socket.destroy());
  };
  let hung = false;
  const server = createServer((from) => {
    held(from);
    if (hung) return;
    const to = connect(Number(port), hostname);
    held(to);
    from.pipe(to).pipe(from);
    from.on('close', () => to.destroy());
    to.on('close', () => from.destroy());
  });
  const listen = (at: number) => new Promise<void>((resolve) => server.listen(at, '127.0.0.1', resolve));
  await listen(0);
  const at = (server.address() as AddressInfo).port;

  async function down() {
    const closed = server.listening ? new Promise((resolve) => server.close(resolve)) : null;
    open.forEach((socket) => socket.destroy());
    await closed;
  }
  async function up() {
    hung = false;
    if (!server.listening) return listen(at);
    open.forEach((socket) => socket.destroy());
  }
  return {
    url: `ws://127.0.0.1:${at}`,
    port: at,
    down,
    up,
    waits: () => open.size > 0,
    async hang() {
      await up();
      hung = true;
    },
  };
}

/** Each TCP connection this process starts from now on, as `host:port`: a WebSocket's, a fetch's, any other.
 *  `stop` ends the record. */
export function recordDials() {
  const dials: string[] = [];
  const real = Socket.prototype.connect;
  Socket.prototype.connect = function (this: Socket, ...args: unknown[]) {
    // net.connect hands over [options, callback] as one array; tls.connect the options.
    const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
    if (typeof first === 'object' && first) {
      const { host, port, path } = first as { host?: string; port?: number; path?: string };
      dials.push(path ?? `${host ?? 'localhost'}:${port}`);
    } else dials.push(`${typeof args[1] === 'string' ? args[1] : 'localhost'}:${String(first)}`);
    return (real as (...a: unknown[]) => Socket).apply(this, args);
  } as typeof real;
  return {
    dials,
    stop() {
      Socket.prototype.connect = real;
    },
  };
}
