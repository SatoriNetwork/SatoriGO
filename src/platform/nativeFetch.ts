// The Android app's way to the gateway (network.satorigo.app), through the phone's own HTTP stack.
//
// The gateway answers a browser only when the page's origin is on its list. The list holds the
// iPhone app's `capacitor://localhost` and the built Android app's `https://localhost` (a secure
// context, which crypto.subtle needs); a page served over plain http, a dev server's, is refused.
// The Android app asks by the phone all the same: a request made by the phone itself carries no
// Origin, and the gateway lets it in on the client token alone (X-Satori-Client), as it does an
// extension's GET.
//
// `fetch` is wrapped: a request to the gateway's origin goes out by the phone (the shell's own
// PhoneHttp plugin) and comes back as an ordinary Response; every other request is the page's own.
// A body crosses to the phone and back as base64, so it arrives as the bytes it was: text, JSON
// with a number past 2^53, a picture. No Capacitor import here: native.ts hands in the transport,
// so this is tested alone.

export interface PhoneRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  /** The body's bytes, in base64. Absent when the request has none. */
  body?: string;
  /** How long the phone waits on a silent server, to connect and for each part of the answer. */
  timeoutMs: number;
  /** The longest the answer may be, where that is more than the phone allows any answer (8 MB). */
  maxBytes?: number;
}

/** What the server answered, any status. No answer at all is a rejection. */
export interface PhoneAnswer {
  status: number;
  headers: Record<string, string>;
  /** The answer's bytes, in base64. */
  body: string;
}

/** One request by the phone. With a signal, the phone's own request ends when it aborts, wherever it has got to. */
export type PhoneHttp = (request: PhoneRequest, signal?: AbortSignal) => Promise<PhoneAnswer>;

/** The shell's plugin (PhoneHttpPlugin.kt): each request under a name the page gives it, by which it is ended. */
export interface PhonePlugin {
  request(options: PhoneRequest & { id: string }): Promise<PhoneAnswer>;
  cancel(options: { id: string }): Promise<void>;
}

/** The phone gives up on a silent gateway after this, whatever the page's own deadline is. */
export const NATIVE_TIMEOUT_MS = 30_000;

// A Response with one of these statuses may not carry a body.
const NO_BODY = new Set([204, 205, 304]);

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

// One count for the whole page, so that no two requests out share a name, whoever sent them.
let last = 0;

/** The phone's HTTP for this page. A request whose signal aborts is ended on the phone too, so
 *  megabytes nobody waits for are neither fetched nor kept; its promise then rejects as the phone says. */
export function phoneHttp(plugin: PhonePlugin): PhoneHttp {
  return (request, signal) => {
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    const id = String(++last);
    const work = plugin.request({ ...request, id });
    if (!signal) return work;
    // A phone that cannot end it changes nothing: the request runs to its own end.
    const end = () => void plugin.cancel({ id }).catch(() => undefined);
    signal.addEventListener('abort', end, { once: true });
    return work.finally(() => signal.removeEventListener('abort', end));
  };
}

/** Rejects as `fetch` does when the page's own deadline (an AbortSignal) passes first, without
 *  waiting for the phone to say that its request has ended. */
function until<T>(work: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

export function gatewayFetch(gatewayUrl: string, webFetch: typeof fetch, http: PhoneHttp): typeof fetch {
  const gatewayOrigin = originOf(gatewayUrl);
  return async (input, init) => {
    const given = input instanceof Request ? input : null;
    const url = given ? given.url : String(input);
    if (!gatewayOrigin || originOf(url) !== gatewayOrigin) return webFetch(input, init);
    const signal = init?.signal ?? given?.signal;
    // Read as fetch itself reads what it is given: the method in capitals, the headers a body of
    // its kind brings, and the body, whatever it is made of, as the bytes fetch would send.
    const request = new Request(input, init);
    const headers: Record<string, string> = {};
    request.headers.forEach((value, name) => {
      headers[name] = value;
    });
    const bytes = new Uint8Array(await request.arrayBuffer());
    // As fetch: a POST or PUT with nothing in it still sends a body, of no length; any other sends none.
    const body = bytes.length > 0 || request.method === 'POST' || request.method === 'PUT' ? toBase64(bytes) : undefined;
    if (signal?.aborted) throw abortReason(signal);
    const asked: PhoneRequest = { url, method: request.method, headers, body, timeoutMs: NATIVE_TIMEOUT_MS };
    const res = await until(signal ? http(asked, signal) : http(asked), signal);
    return new Response(NO_BODY.has(res.status) ? null : fromBase64(res.body), { status: res.status, headers: res.headers });
  };
}
