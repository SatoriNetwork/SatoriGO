// The Android app's way to the gateway (network.satorigo.app), through the phone's own HTTP stack.
//
// The gateway answers a browser only when the page's origin is on its list, and the list holds the
// iPhone app's `capacitor://localhost`. Android's web view runs at `https://localhost` (a secure
// context, which crypto.subtle needs), which is not on it: the gateway answers that preflight 403,
// and prices and every EVM read fail. A request made by the phone itself carries no Origin, and the
// gateway lets it in on the client token alone (X-Satori-Client), as it does an extension's GET.
//
// So `fetch` is wrapped: a request to the gateway's origin goes out natively and comes back as an
// ordinary Response; every other request is the page's own. Text only, which is all the gateway
// speaks. No Capacitor import here: native.ts hands in the transport, so this is tested alone.

export interface NativeHttpRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  data?: string;
  connectTimeout: number;
  readTimeout: number;
}

/** What the phone answered. JSON arrives already parsed (Capacitor's HTTP plugin does it), and is put back. */
export interface NativeHttpResponse {
  status: number;
  headers: Record<string, string>;
  data: unknown;
}

export type NativeHttp = (request: NativeHttpRequest) => Promise<NativeHttpResponse>;

/** The phone gives up on a silent gateway after this, whatever the page's own deadline is. */
const NATIVE_TIMEOUT_MS = 30_000;

// A Response with one of these statuses may not carry a body.
const NO_BODY = new Set([204, 205, 304]);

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

export function gatewayFetch(gatewayUrl: string, webFetch: typeof fetch, http: NativeHttp): typeof fetch {
  const gatewayOrigin = originOf(gatewayUrl);
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = request ? request.url : String(input);
    const body = init?.body;
    // Anything but a string body (a form, bytes) is not what the gateway is sent: leave it to the page.
    if (!gatewayOrigin || originOf(url) !== gatewayOrigin || (body != null && typeof body !== 'string')) {
      return webFetch(input, init);
    }
    const signal = init?.signal ?? request?.signal;
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {};
    new Headers(init?.headers ?? request?.headers).forEach((value, name) => {
      headers[name] = value;
    });
    const data = body ?? (request?.body ? await request.clone().text() : undefined);
    if (signal?.aborted) throw abortReason(signal);
    const res = await until(
      http({ url, method, headers, data, connectTimeout: NATIVE_TIMEOUT_MS, readTimeout: NATIVE_TIMEOUT_MS }),
      signal,
    );
    const text = typeof res.data === 'string' ? res.data : res.data == null ? '' : JSON.stringify(res.data);
    return new Response(NO_BODY.has(res.status) ? null : text, { status: res.status, headers: res.headers });
  };
}
