import { ELECTRUM_CLOSED } from './electrumClient';
import type { ElectrumClient } from './electrumTypes';

/** The shared client for as long as `holds`: after that it connects and asks nothing. The client is pointed at
 *  another chain's servers on a change of chain, and what was begun on the old one must not be asked of them. */
export function clientWhile(client: ElectrumClient, holds: () => boolean): ElectrumClient {
  const over = <T>() => Promise.reject<T>(new Error(ELECTRUM_CLOSED));
  return {
    connect: () => (holds() ? client.connect() : over<void>()),
    request: <T>(...asked: [string, unknown[]?]) => (holds() ? client.request<T>(...asked) : over<T>()),
    isConnected: () => client.isConnected(),
    endpoint: () => client.endpoint(),
    close: () => client.close(),
  };
}
