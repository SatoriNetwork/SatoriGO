// The Android app's way out for a worker that makes its own requests: the Monero engine's
// (public/xmr-worker.js). The gateway refuses the Android web view's origin (nativeFetch.ts), and a
// worker cannot reach the phone's own HTTP, so its wrapper hands each request to the page over a
// port of its own, and the page sends it by the phone as it sends its own.
//
// Nothing of a request or an answer is written anywhere: one can carry a signed transaction, the
// other is tied to the wallet.

import { fromBase64, NATIVE_TIMEOUT_MS, toBase64, type PhoneHttp } from './nativeFetch';

/** A node answers a scan with up to 20,000 transactions at a time, 9 to 11 MB of them (measured
 *  2026-12-23), which is over what the phone allows any other answer. */
const MAX_ANSWER_BYTES = 32 * 1024 * 1024;

/** What the wrapper posts: a request, or the end of one it no longer waits for. Keep in step with it. */
interface Asked {
  id: number;
  cancel?: undefined;
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: ArrayBuffer;
  /** The engine's own time limit; 0 where it set none. */
  timeoutMs: number;
}
interface GivenUp {
  id: number;
  cancel: true;
}

/** What is posted back: what the node answered, any status, or that there was no answer. */
type Answer = { id: number; status: number; headers: Record<string, string>; body: ArrayBuffer } | { id: number; error: true };

/**
 * Serves the requests one worker makes over `port`. Only an address under `base` (the gateway's
 * origin and that worker's own `/xmr/<set>` path) is sent; any other gets no answer. An answer
 * goes to the worker that asked, while it still waits, and to no one else.
 *
 * Returns what ends it, for when the worker is ended (a lock): every request still out is ended on
 * the phone too, and nothing more is posted.
 */
export function serveWorkerHttp(port: MessagePort, base: string, http: PhoneHttp): () => void {
  const node = new URL(base);
  const under = `${node.pathname.replace(/\/+$/, '')}/`;
  // The requests still out. A map of this worker's own: a later worker's numbers, which start
  // again, are looked up in another.
  const out = new Map<number, AbortController>();

  const ask = async (asked: Asked): Promise<Answer> => {
    const { id } = asked;
    try {
      // Read once, and sent as read: no second spelling of the address reaches the phone.
      const url = new URL(asked.url);
      if (url.origin !== node.origin || !url.pathname.startsWith(under)) throw new Error('not the node');
      const answer = await http(
        {
          url: url.href,
          method: asked.method,
          headers: asked.headers,
          body: asked.body && toBase64(new Uint8Array(asked.body)),
          timeoutMs: asked.timeoutMs > 0 ? asked.timeoutMs : NATIVE_TIMEOUT_MS,
          maxBytes: MAX_ANSWER_BYTES,
        },
        out.get(id)?.signal,
      );
      return { id, status: answer.status, headers: answer.headers, body: fromBase64(answer.body).buffer as ArrayBuffer };
    } catch {
      // Why is not said: to the engine it is a request that got no answer.
      return { id, error: true };
    }
  };

  port.onmessage = (event: MessageEvent<Asked | GivenUp>) => {
    const asked = event.data;
    if (asked.cancel) {
      out.get(asked.id)?.abort();
      out.delete(asked.id);
      return;
    }
    const waited = new AbortController();
    out.set(asked.id, waited);
    void ask(asked).then((answer) => {
      // Given up on, or its worker ended, while the phone was asking: the answer is no one's.
      if (out.get(asked.id) !== waited) return;
      out.delete(asked.id);
      port.postMessage(answer, 'body' in answer ? [answer.body] : []);
    });
  };

  return () => {
    for (const waited of out.values()) waited.abort();
    out.clear();
    port.onmessage = null;
    port.close();
  };
}
