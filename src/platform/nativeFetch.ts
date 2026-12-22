// The Android app's way to the gateway (network.satorigo.app), through the phone's own HTTP stack.
//
// The gateway answers a browser only when the page's origin is on its list, and the list holds the
// iPhone app's `capacitor://localhost`. Android's web view runs at `https://localhost` (a secure
// context, which crypto.subtle needs), which is not on it: the gateway answers that preflight 403,
// and prices and every EVM read fail. A request made by the phone itself carries no Origin, and the
// gateway lets it in on the client token alone (X-Satori-Client), as it does an extension's GET.
//
// So `fetch` is wrapped: a request to the gateway's origin goes out by the phone (the shell's own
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
}

/** What the server answered, any status. No answer at all is a rejection. */
export interface PhoneAnswer {
  status: number;
  headers: Record<string, string>;
  /** The answer's bytes, in base64. */
  body: string;
}

export type PhoneHttp = (request: PhoneRequest) => Promise<PhoneAnswer>;

/** The phone gives up on a silent gateway after this, whatever the page's own deadline is. */
const NATIVE_TIMEOUT_MS = 30_000;

// A Response with one of these statuses may not carry a body.
const NO_BODY = new Set([204, 205, 304]);

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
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

/** Rejects as `fetch` does when the page's own deadline (an AbortSignal) passes first. The phone's
 *  request is not cancelled, only no longer waited for; its own timeout ends it. */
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
    const res = await until(http({ url, method: request.method, headers, body, timeoutMs: NATIVE_TIMEOUT_MS }), signal);
    return new Response(NO_BODY.has(res.status) ? null : fromBase64(res.body), { status: res.status, headers: res.headers });
  };
}
