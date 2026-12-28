import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { evmGatewayUrl } from './scripts/evm-hosts.mjs';
import chromium from './platforms/chromium-floor.json';

const rootDir = dirname(fileURLToPath(import.meta.url));

// Two build entries share one output: the popup (index.html) and the background
// service worker (src/background/index.ts), emitted as a stable `background.js`
// at the dist root so the MV3 manifest can point at it. `public/` carries the
// icons and the content/inpage scripts verbatim; the per-target manifest.json
// lives under `platforms/<target>/` and is copied in by `scripts/build.mjs`
// after this build, so `dist/<target>` becomes directly loadable via
// "Load unpacked". TARGET selects the output dir (default: chrome).
const target = process.env.TARGET || 'chrome';

// The native app targets (the iOS and Android apps): the same popup UI in a
// Capacitor shell (capacitor.config.ts, platforms/ios, platforms/android). They are NOT browser
// extensions, so they get no background worker entry and no manifest, and
// `__NATIVE__` is true in them and nowhere else. Every extension target builds
// exactly as before: `__NATIVE__` folds to false and Rollup drops what it guards.
const NATIVE_TARGETS = ['ios', 'android'];
const native = NATIVE_TARGETS.includes(target);
const pkgVersion = (JSON.parse(readFileSync(resolve(rootDir, 'package.json'), 'utf8')) as { version: string }).version;

// EVM build flag. The EVM engine (src/services/chain/evm/) is being built on
// `main` behind this flag (the EVM rollout plan, "Trunk with a build
// flag"). Off by default: a store submission is cut from `main` at any moment
// and AMO reviewers build from source, so a shipped package must carry no EVM
// module at all until the release that carries EVM (2.0.0). `scripts/build.mjs
// --evm` turns it on. `__EVM_ENABLED__` is replaced with a literal boolean, so
// Rollup drops every guarded branch and every module reachable only through it.
const evmEnabled = process.env.EVM_ENABLED === '1';
const EVM_DIR = '/src/services/chain/evm/';

// A provider API key for DEV EVM builds only (Alchemy: RPC + history + token
// balances on every chain with an `alchemyNetwork` in the registry). Read from
// the environment or from platforms/evm-secrets.local.json (gitignored); empty
// otherwise, and ALWAYS empty without --evm. Anything in an extension bundle
// is public, so this is a development convenience; the release path is the
// gateway on network.satorigo.app that keeps keys server-side (platforms/
// evm-gateway.json; with it set this key is not needed by the client at all).
function alchemyApiKey(): string {
  if (!evmEnabled) return '';
  // A gateway build carries NO key: the gateway adds it server-side, and the
  // direct-Alchemy path is unreachable anyway (its host is not permitted).
  if (evmGatewayUrl(rootDir)) return '';
  const fromEnv = process.env.ALCHEMY_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    const raw = readFileSync(resolve(rootDir, 'platforms', 'evm-secrets.local.json'), 'utf8');
    const parsed = JSON.parse(raw) as { alchemyApiKey?: unknown };
    return typeof parsed.alchemyApiKey === 'string' ? parsed.alchemyApiKey.trim() : '';
  } catch {
    return '';
  }
}

// The gateway client token, baked into gateway builds only (a non-gateway build
// talks to third-party hosts and must add no custom header). Read from
// EVM_CLIENT_TOKEN or platforms/evm-secrets.local.json (gitignored). It is a
// shared identifier, not a secret: the bundle is public.
//
// NOT gated on --evm (since 2026-08-21): prices go through the gateway in every
// build, store packages included, so every build needs the token. Only the
// ALCHEMY DEV KEY above stays EVM-only.
function evmClientToken(): string {
  if (!evmGatewayUrl(rootDir)) return '';
  const fromEnv = process.env.EVM_CLIENT_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  // Rotation override without a commit: platforms/evm-secrets.local.json.
  try {
    const raw = readFileSync(resolve(rootDir, 'platforms', 'evm-secrets.local.json'), 'utf8');
    const local = (JSON.parse(raw) as { clientToken?: unknown }).clientToken;
    if (typeof local === 'string' && local.trim()) return local.trim();
  } catch {
    /* no local secrets file */
  }
  // Committed default so a build from source (AMO reviewers) is reproducible;
  // the token is not a secret (the bundle is public). platforms/evm-gateway.json.
  try {
    const raw = readFileSync(resolve(rootDir, 'platforms', 'evm-gateway.json'), 'utf8');
    const committed = (JSON.parse(raw) as { clientToken?: unknown }).clientToken;
    return typeof committed === 'string' ? committed.trim() : '';
  } catch {
    return '';
  }
}

/** With the flag off, FAIL the build if any module under src/services/chain/evm/
 *  made it into any chunk. Tree-shaking is checked, not assumed. */
function evmGuard(): Plugin {
  return {
    name: 'satori-evm-guard',
    generateBundle(_opts, bundle) {
      if (evmEnabled) return;
      const leaked = new Set<string>();
      for (const out of Object.values(bundle)) {
        if (out.type !== 'chunk') continue;
        for (const id of Object.keys(out.modules)) {
          if (id.replace(/\\/g, '/').includes(EVM_DIR)) leaked.add(`${out.fileName} <- ${id}`);
        }
      }
      if (leaked.size > 0) {
        throw new Error(
          `EVM modules leaked into a build with EVM_ENABLED off:\n  ${[...leaked].join('\n  ')}\n` +
            'Every reference to src/services/chain/evm/ from shipped code must go through a ' +
            '`__EVM_ENABLED__`-guarded dynamic import (see src/services/chain/engine.ts).',
        );
      }
    },
  };
}

// Monero build flag (the Monero engine design notes §13), the same shape as
// the EVM one: `scripts/build.mjs --monero` sets MONERO_ENABLED=1, which flips
// `__MONERO_ENABLED__`, lets src/services/chain/monero/ (and monero-ts) into
// the bundle and aliases the Node builtins monero-ts's browser build still
// names. Without the flag no monero/ module and no monero-ts module may reach
// any chunk; moneroGuard() fails the build if one does, and scripts/build.mjs
// greps the output for MONERO_MARKERS as the independent second look.
const moneroEnabled = process.env.MONERO_ENABLED === '1';
const MONERO_DIR = '/src/services/chain/monero/';
const MONERO_TS_DIR = '/node_modules/monero-ts/';
const shim = (f: string) => resolve(rootDir, 'src/shims', f);

/** With the flag off, FAIL the build if any module under src/services/chain/
 *  monero/ or from the monero-ts package made it into any chunk. */
function moneroGuard(): Plugin {
  return {
    name: 'satori-monero-guard',
    generateBundle(_opts, bundle) {
      if (moneroEnabled) return;
      const leaked = new Set<string>();
      for (const out of Object.values(bundle)) {
        if (out.type !== 'chunk') continue;
        for (const id of Object.keys(out.modules)) {
          const norm = id.replace(/\\/g, '/');
          if (norm.includes(MONERO_DIR) || norm.includes(MONERO_TS_DIR)) leaked.add(`${out.fileName} <- ${id}`);
        }
      }
      if (leaked.size > 0) {
        throw new Error(
          `Monero modules leaked into a build with MONERO_ENABLED off:\n  ${[...leaked].join('\n  ')}\n` +
            'Every VALUE reference to src/services/chain/monero/ (or monero-ts) from shipped code must go ' +
            'through a `__MONERO_ENABLED__`-guarded dynamic import (see src/services/chain/engine.ts and ' +
            'the lazy Monero screens in src/screens/live/LiveApp.tsx).',
        );
      }
    },
  };
}

/** The modules that ARE the swap feature. The iPhone app's build gets each one's
 *  `.off` sibling instead (same exports, no behaviour), so it carries no swap
 *  screen, no router address and no swap encoder. Apple reads a token swap as an
 *  exchange service and allows no dormant features, so the iPhone app leaves it
 *  out of the binary. Every other build, the Android app included, carries it
 *  whole; scripts/build.mjs greps the output both ways.
 *  Done at resolve time so the shared code keeps its plain imports and the
 *  other builds are not touched at all. */
const SWAP_MODULES = [
  'src/store/evmSwap.ts',
  'src/services/chain/evm/uniswapV3.ts',
  'src/screens/live/LiveSwap.tsx',
  'src/screens/live/SwapStatusBar.tsx',
].map((p) => fileURLToPath(new URL(p, import.meta.url)));

function swapOff(): Plugin {
  return {
    name: 'satori-swap-off',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (target !== 'ios' || !importer) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved || !SWAP_MODULES.includes(resolved.id)) return resolved;
      return resolved.id.replace(/\.(tsx?)$/, '.off.$1');
    },
  };
}

/** In every build that is NOT a native app, FAIL if the native platform layer
 *  or any Capacitor module made it into a chunk. Same idea as evmGuard(): the
 *  `#platform-native` alias is what keeps them out, and this checks that it did. */
function nativeGuard(): Plugin {
  return {
    name: 'satori-native-guard',
    generateBundle(_opts, bundle) {
      if (native) return;
      const leaked = new Set<string>();
      for (const out of Object.values(bundle)) {
        if (out.type !== 'chunk') continue;
        for (const id of Object.keys(out.modules)) {
          const norm = id.replace(/\\/g, '/');
          if (norm.includes('/node_modules/@capacitor/') || norm.endsWith('/src/platform/native.ts')) {
            leaked.add(`${out.fileName} <- ${id}`);
          }
        }
      }
      if (leaked.size > 0) {
        throw new Error(
          `Native app modules leaked into the ${target} build:\n  ${[...leaked].join('\n  ')}\n` +
            'Capacitor may only be imported from src/platform/native.ts, and that file only through the ' +
            '`#platform-native` alias.',
        );
      }
    },
  };
}

/** The Satori section's host and its keys' derivation are the Android app's alone: FAIL if any other build carries them. */
function satoriPageGuard(): Plugin {
  return {
    name: 'satori-page-guard',
    generateBundle(_opts, bundle) {
      if (target === 'android') return;
      const leaked = Object.values(bundle).flatMap((out) =>
        out.type === 'chunk'
          ? Object.keys(out.modules)
              .filter((id) => /\/(SatoriPageHost\.tsx|services\/satoriPage\/)/.test(id.replace(/\\/g, '/')))
              .map((id) => `${out.fileName} <- ${id}`)
          : [],
      );
      if (leaked.length > 0) {
        throw new Error(`The Android app's Satori section leaked into the ${target} build:\n  ${leaked.join('\n  ')}`);
      }
    },
  };
}

/** `npm run dev` only: a stand-in phone for Settings > Phone data (src/platform/native.dev.ts),
 *  chosen by the page's URL. `apply: 'serve'` keeps it out of every build. */
function fakePhone(): Plugin {
  return {
    name: 'satori-fake-phone',
    apply: 'serve',
    config: () => ({
      resolve: {
        alias: [
          { find: /^#platform-native$/, replacement: resolve(rootDir, 'src/platform/native.dev.ts') },
          // The stand-in phone has the Satori page, which asks for its two keys.
          { find: /^#derived-keys$/, replacement: resolve(rootDir, 'src/services/satoriPage/derivedKeys.ts') },
        ],
      },
    }),
  };
}

/** The native app's page. An extension gets its Content Security Policy from
 *  its manifest and its popup size from the browser; a native app has neither,
 *  so its index.html says both itself:
 *
 *   - the viewport: `viewport-fit=cover` lets the page reach under the status
 *     bar and the home indicator (global.css keeps the content clear of them
 *     with env(safe-area-inset-*)), and `maximum-scale=1` stops iOS zooming the
 *     page in whenever a field with small text takes focus;
 *   - the CSP: the extension's own policy (platforms/chrome/manifest.json plus
 *     the two Monero directives scripts/build.mjs adds), as a meta tag. Scripts
 *     only from the app bundle, no inline script, connections only over TLS.
 *
 *  index.html itself is untouched, so every extension build's page is byte for
 *  byte what it was. */
const NATIVE_VIEWPORT = 'width=device-width, initial-scale=1.0, maximum-scale=1.0, viewport-fit=cover';
const NATIVE_CSP = [
  "default-src 'none'",
  `script-src 'self'${moneroEnabled ? " 'wasm-unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://network.satorigo.app",
  "font-src 'self'",
  "connect-src 'self' https: wss:",
  ...(moneroEnabled ? ["worker-src 'self'"] : []),
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');
function nativeIndexHtml(): Plugin {
  return {
    name: 'satori-native-index-html',
    transformIndexHtml(html) {
      if (!native) return html;
      const viewport = /<meta name="viewport" content="[^"]*" \/>/;
      if (!viewport.test(html)) throw new Error('index.html has no viewport meta tag for the native build to replace');
      return html.replace(
        viewport,
        `<meta name="viewport" content="${NATIVE_VIEWPORT}" />\n    <meta http-equiv="Content-Security-Policy" content="${NATIVE_CSP}" />`,
      );
    },
  };
}

/** PostCSS, native builds only: every `:hover` rule moves inside
 *  `@media (hover: hover)`. A touch screen has no hover, but iOS applies :hover
 *  on a tap and leaves it on until something else is tapped, so every button
 *  would stay lit after being pressed. Selectors without :hover in the same rule
 *  stay where they are. The extension's CSS never goes through this. */
const hoverOnlyWhereItExists = {
  postcssPlugin: 'satori-native-hover',
  Rule(rule: { selectors: string[]; selector: string; parent?: { type: string; name?: string; params?: string }; clone(o?: object): unknown; remove(): void; before(n: unknown): void }, helpers: { AtRule: new (o: object) => { append(n: unknown): void } }) {
    const parent = rule.parent;
    if (parent && parent.type === 'atrule' && parent.name === 'media' && /hover:\s*hover/.test(parent.params ?? '')) return;
    if (parent && parent.type === 'atrule' && /keyframes$/.test(parent.name ?? '')) return;
    const hover = rule.selectors.filter((sel) => sel.includes(':hover'));
    if (hover.length === 0) return;
    const rest = rule.selectors.filter((sel) => !sel.includes(':hover'));
    const media = new helpers.AtRule({ name: 'media', params: '(hover: hover)' });
    media.append(rule.clone({ selectors: hover }));
    rule.before(media);
    if (rest.length === 0) rule.remove();
    else rule.selectors = rest;
  },
};

export default defineConfig({
  base: './',
  plugins: [fakePhone(), swapOff(), react(), evmGuard(), moneroGuard(), nativeGuard(), satoriPageGuard(), nativeIndexHtml()],
  ...(native ? { css: { postcss: { plugins: [hoverOnlyWhereItExists as never] } } } : {}),
  resolve: {
    // Only with the flag: monero-ts's browser build still imports these Node
    // builtins by name (it calls `new http.Agent()` before axios, and reads
    // `assert`), so each is pointed at a small shim under src/shims/ (§6.1).
    // '#monero-ts/monero.js' is the in-page WASM glue (2.6 MB base64): the
    // page never runs WASM, every wallet call goes to the worker, so the page
    // bundle gets a stub instead (proven live: 536 KB instead of
    // 2.96 MB, and nothing ever reaches the stub). A flagless build has no
    // alias for monero at all, so its module graph is byte for byte what it was.
    alias: [
      // The background worker's EVM engine, imported statically because an MV3
      // service worker cannot import(). Without --evm it is a stub that loads
      // nothing, so evmGuard() still finds no EVM module (src/background/workerEvm.ts).
      {
        find: /^#worker-evm$/,
        replacement: resolve(rootDir, evmEnabled ? 'src/background/workerEvm.ts' : 'src/background/workerEvm.off.ts'),
      },
      // The native platform layer (src/platform/native.ts, the only module that
      // imports Capacitor). Every build that is not a native app gets the stub,
      // so no Capacitor code reaches an extension package; nativeGuard() checks.
      {
        find: /^#platform-native$/,
        replacement: resolve(rootDir, native ? 'src/platform/native.ts' : 'src/platform/native.off.ts'),
      },
      // The two Satori keys the wallet makes of an account. The section is the Android app's alone and
      // satoriPageGuard() refuses its folder anywhere else, so every other build gets a stub.
      {
        find: /^#derived-keys$/,
        replacement: resolve(rootDir, target === 'android' ? 'src/services/satoriPage/derivedKeys.ts' : 'src/services/chain/derivedKeys.off.ts'),
      },
      ...(moneroEnabled
        ? [
            { find: /^assert$/, replacement: shim('assert.js') },
            { find: /^https?$/, replacement: shim('http.js') },
            { find: /^(fs|path|child_process|web-worker|socks-proxy-agent|net|tls)$/, replacement: shim('empty.js') },
            { find: /^#monero-ts\/monero\.js$/, replacement: shim('monero-wasm-stub.js') },
          ]
        : []),
    ],
  },
  define: {
    __EVM_ENABLED__: JSON.stringify(evmEnabled),
    __MONERO_ENABLED__: JSON.stringify(moneroEnabled),
    __NATIVE__: JSON.stringify(native),
    __IOS__: JSON.stringify(target === 'ios'),
    // The version a native build shows (an extension reads its manifest instead,
    // see getAppVersion in src/services/constants.ts).
    __APP_VERSION__: JSON.stringify(pkgVersion),
    // monero-ts branches on NODE_ENV at module scope; a literal keeps the
    // dead branches out. Set only with the flag so a flagless build's defines
    // are exactly what they were.
    ...(moneroEnabled ? { 'process.env.NODE_ENV': '"production"' } : {}),
    __ALCHEMY_API_KEY__: JSON.stringify(alchemyApiKey()),
    // The Satori GO gateway base URL ('' = none): platforms/evm-gateway.json,
    // env EVM_GATEWAY_URL overrides. See scripts/evm-hosts.mjs.
    //
    // Injected into EVERY build since 2026-08-21, not only --evm ones: the
    // wallet reads all its PRICES through this host (src/services/gateway.ts,
    // src/services/prices.ts), and prices ship in the store packages too. The
    // EVM-only part is the Alchemy dev key above, which stays blank without
    // --evm. The name keeps its __EVM_ prefix so the build plumbing and
    // platforms/evm-gateway.json need no rename.
    __EVM_GATEWAY_URL__: JSON.stringify(evmGatewayUrl(rootDir)),
    __EVM_CLIENT_TOKEN__: JSON.stringify(evmClientToken()),
  },
  build: {
    // OUT_DIR lets scripts/build.mjs send a STORE build somewhere other than
    // dist/<target>. It does: a store build (no EVM engine) goes to
    // dist/store/<target>, so it can never overwrite the dist/chrome that is
    // loaded unpacked. See the comment above STORE_DIR in build.mjs.
    outDir: process.env.OUT_DIR || `dist/${target}`,
    emptyOutDir: true,
    // iOS 16's Safari, or Android's system web view: the page uses :has(),
    // structuredClone and crypto.randomUUID, so the Chromium in platforms/chromium-floor.json
    // is the floor there (an Android phone whose web view is older shows a page saying so:
    // capacitor.config.ts).
    target: target === 'ios' ? 'safari16' : `chrome${chromium.version}`,
    assetsInlineLimit: 0,
    // The Monero page chunk (monero-ts's index plus its polyfills) is over the
    // default 500 kB advisory. It is a known, measured size (§6.1), not a
    // regression to warn about on every build.
    chunkSizeWarningLimit: moneroEnabled ? 4000 : 500,
    rollupOptions: {
      input: {
        main: resolve(rootDir, 'index.html'),
        // A native app has no extension background worker (see NATIVE_TARGETS).
        ...(native ? {} : { background: resolve(rootDir, 'src/background/index.ts') }),
        // The Android app's check for money received, a page of its own drawn nowhere (alerts.html).
        ...(target === 'android' ? { alerts: resolve(rootDir, 'alerts.html') } : {}),
      },
      output: {
        // The worker must sit at a stable root path; everything else keeps the
        // default hashed assets layout. A module worker may import emitted
        // chunks (shared with the popup), which MV3 allows.
        entryFileNames: (chunk) => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
});
