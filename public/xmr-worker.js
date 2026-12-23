/* global importScripts */
// Satori GO: classic worker wrapper around monero-ts's stock monero.worker.js
// (the Monero engine design notes §6.4). Shipped only in a --monero build,
// copied next to monero.worker.js at the package root by scripts/build.mjs.
//
// monero-ts's C++ HTTP client keeps only scheme://host:port of the daemon URI
// (so `https://network.satorigo.app/xmr/main` becomes `https://network.satorigo.app`
// and requests go to `/json_rpc`, `/getblocks.bin` ...), and it has no API for
// custom headers. The Satori GO gateway serves monerod under `/xmr/<set>/` and
// authenticates by the `X-Satori-Client` header (Firefox's moz-extension origin
// is random per install, so Origin cannot be allowlisted). Both are fixed here
// by patching XMLHttpRequest inside this worker, where monero-ts's axios uses
// its xhr adapter, BEFORE the stock bundle loads. Proven in Chrome and Firefox
// by the research spike: every request carried the header, and no CORS
// preflight was sent because host_permissions bypass CORS.
//
// Inputs:
//   ?prefix=/xmr/<set>   in the worker URL (public routing, needed
//                        synchronously before monero.worker.js loads)
//   the client token     in the FIRST postMessage, {type, token}; never in a
//                        URL, so it cannot end up in a log line or screenshot.
//
// Nothing else is changed. No logging here: request bodies can carry signed
// transactions and response bodies carry chain data tied to this wallet.
//
// THE ANDROID APP ONLY: the gateway refuses the Android web view's origin, so a
// request that leaves from this worker is refused there. In that app the page
// puts a MessagePort in the token message, and each request is handed to the
// page by it; the page sends it by the phone's own HTTP
// (src/platform/workerHttp.ts) and what comes back is put on the
// XMLHttpRequest as if it had fetched it. With no port (the extension, the
// iPhone app) none of that code runs.
(function () {
  'use strict';

  var TOKEN_MESSAGE = 'satori:xmr-client-token';
  var PREFIX_RE = /^\/xmr\/[a-z0-9-]{1,32}$/;

  var prefix = '';
  try {
    var p = new URL(self.location.href).searchParams.get('prefix') || '';
    // Only the one shape the page ever builds; anything else is ignored rather
    // than trusted, so a crafted worker URL cannot point requests elsewhere
    // on the host.
    if (PREFIX_RE.test(p)) prefix = p;
  } catch {
    prefix = '';
  }

  var token = '';

  var XHR = self.XMLHttpRequest && self.XMLHttpRequest.prototype;

  // The Android app's way out (see the top). `port` stays null everywhere else.
  var port = null;
  var opened = new WeakMap(); // a request once opened: its method, its address, its headers
  var waiting = {}; // by a request's number: what takes its answer
  var last = 0;

  function usePort(given) {
    port = given;
    port.onmessage = function (e) {
      var d = e.data;
      // An answer nothing here waits for (timed out, aborted, never asked) is no one's.
      var take = d && waiting[d.id];
      if (take) take(d);
    };
    // What a request is to carry is known only to XMLHttpRequest: kept here as it is set.
    var setHeader = XHR.setRequestHeader;
    XHR.setRequestHeader = function (name, value) {
      setHeader.call(this, name, value); // its own refusals first
      var request = opened.get(this);
      if (!request) return;
      var key = String(name).toLowerCase();
      request.headers[key] = key in request.headers ? request.headers[key] + ', ' + value : String(value);
    };
  }

  // Hands one request to the page. False where it cannot be carried as it is (one that waits in
  // place, an address that is not http, a body that is neither text nor bytes): that one leaves
  // as it always did.
  function byThePage(xhr, body) {
    var request = opened.get(xhr);
    if (!request || !request.async || !/^https?:/i.test(request.url)) return false;
    var sent;
    if (typeof body === 'string') sent = new TextEncoder().encode(body).buffer;
    else if (Object.prototype.toString.call(body) === '[object ArrayBuffer]') sent = body;
    else if (ArrayBuffer.isView(body)) sent = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
    else if (body != null) return false;

    var id = ++last;
    var timer = 0;
    var over = false;
    function set(name, value) {
      Object.defineProperty(xhr, name, { value: value, configurable: true });
    }
    // The events XMLHttpRequest ends a request with, once: 'load', 'error', 'timeout' or 'abort'.
    function end(how) {
      if (over) return;
      over = true;
      clearTimeout(timer);
      delete waiting[id];
      set('readyState', 4);
      xhr.dispatchEvent(new ProgressEvent('readystatechange'));
      xhr.dispatchEvent(new ProgressEvent(how));
      xhr.dispatchEvent(new ProgressEvent('loadend'));
    }
    function giveUp(how) {
      if (over) return;
      port.postMessage({ id: id, cancel: true });
      end(how);
    }

    waiting[id] = function (answer) {
      // No answer: a refused or broken line, no network, an answer cut short.
      if (answer.error) return end('error');
      var headers = answer.headers;
      var kind = xhr.responseType;
      set('status', answer.status);
      set('statusText', ''); // as over HTTP/2, which is how the gateway answers a browser
      set('responseURL', request.url);
      xhr.getAllResponseHeaders = function () {
        return Object.keys(headers)
          .map(function (name) {
            return name + ': ' + headers[name] + '\r\n';
          })
          .join('');
      };
      xhr.getResponseHeader = function (name) {
        var key = String(name).toLowerCase();
        return Object.prototype.hasOwnProperty.call(headers, key) ? headers[key] : null;
      };
      if (kind === 'arraybuffer') set('response', answer.body);
      else if (kind === 'blob') set('response', new Blob([answer.body]));
      else {
        var text = new TextDecoder().decode(answer.body);
        var parsed = null;
        if (kind === 'json') {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = null;
          }
        } else if (kind === '' || kind === 'text') {
          parsed = text;
          set('responseText', text);
        }
        set('response', parsed);
      }
      end('load');
    };
    xhr.abort = function () {
      giveUp('abort');
    };
    // The engine's own time limit, kept here as XMLHttpRequest keeps it; the page is told it too.
    if (xhr.timeout > 0) {
      timer = setTimeout(function () {
        giveUp('timeout');
      }, xhr.timeout);
    }
    port.postMessage({ id: id, url: request.url, method: request.method, headers: request.headers, body: sent, timeoutMs: xhr.timeout });
    return true;
  }

  // Registered BEFORE importScripts, so it runs before monero-ts's own
  // `self.onmessage` for every message. The token message is consumed here and
  // stopped; monero-ts would otherwise try to dispatch it as a wallet call.
  self.addEventListener('message', function (e) {
    var d = e.data;
    if (d && typeof d === 'object' && !Array.isArray(d) && d.type === TOKEN_MESSAGE) {
      token = typeof d.token === 'string' ? d.token : '';
      if (d.port && XHR && !port) usePort(d.port);
      e.stopImmediatePropagation();
    }
  });

  function rewrite(url) {
    if (!prefix) return url;
    try {
      var u = new URL(url, self.location.href);
      // Only http(s) daemon traffic is rerouted, and only once.
      if (u.protocol !== 'https:' && u.protocol !== 'http:') return url;
      if (u.pathname === prefix || u.pathname.indexOf(prefix + '/') === 0) return u.toString();
      u.pathname = prefix + u.pathname;
      return u.toString();
    } catch {
      return url;
    }
  }

  if (XHR) {
    var open = XHR.open;
    var send = XHR.send;
    XHR.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      args[1] = rewrite(String(url));
      var result = open.apply(this, args);
      if (port) opened.set(this, { method: String(method).toUpperCase(), url: args[1], async: args.length < 3 || !!args[2], headers: {} });
      return result;
    };
    XHR.send = function (body) {
      if (token) {
        try {
          this.setRequestHeader('X-Satori-Client', token);
        } catch {
          /* not OPENED: let send() raise its own error */
        }
      }
      if (port && byThePage(this, body)) return undefined;
      return send.call(this, body);
    };
  }
})();

importScripts('monero.worker.js');
