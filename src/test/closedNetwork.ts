// The network as the app finds it in a test over two real relays (test/realRelays.ts): the names of the app's own
// relays, which are live ones, lead to the two given, each through a door of the test's own (test/relayDoors.ts), the
// network's list of relays is answered empty, and there is no way to anything else.
import { vi } from 'vitest';
import { BUILT_IN_RELAYS } from '../services/nostr/relays';
import { door, recordDials } from './relayDoors';

/** Where the app asks for the network's list of relays. */
const NETWORK_LIST = 'https://network.satorinet.io/api/v1/peer/relays';

export async function closeTheNetwork(relays: readonly string[]) {
  const record = recordDials();
  const [one, two] = await Promise.all([door(relays[0]), door(relays[1])]);
  /** What the app asked for that it was given no way to. */
  const strays: string[] = [];
  // The two themselves and their doors are there for the test, to ask or tell one alone.
  const ways = new Map([
    [BUILT_IN_RELAYS[0], one.url],
    [BUILT_IN_RELAYS[1], two.url],
    ...[one.url, two.url, ...relays].map((url) => [url, url] as const),
  ]);
  const Real = globalThis.WebSocket;
  vi.stubGlobal(
    'WebSocket',
    class extends Real {
      constructor(url: string) {
        const way = ways.get(url);
        if (!way) {
          strays.push(url);
          throw new Error(`no way to ${url} from here`);
        }
        super(way);
      }
    },
  );
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    if (String(input) === NETWORK_LIST) return new Response('[]');
    strays.push(String(input));
    throw new Error(`no way to ${String(input)} from here`);
  });
  const hostOf = (url: string) => new URL(url).host;
  return {
    /** The doors before the first relay and the second. */
    one,
    two,
    strays,
    /** Every place the process connected to, each once, and the four it may: the doors and the relays. */
    dialled: () => [...new Set(record.dials)].sort(),
    allowed: [one.url, two.url, ...relays].map(hostOf).sort(),
    async end() {
      await Promise.all([one.down(), two.down()]);
      record.stop();
      vi.unstubAllGlobals();
    },
  };
}
